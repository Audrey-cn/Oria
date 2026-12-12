import { describe, expect, it, vi } from 'vitest';

describe('configured-provider live verification cases', () => {
  it('defines text, attachment, continuation, and bounded tool cases', async () => {
    const { configuredProviderCases } = await import('../../tools/llm-e2e-cases.mjs');

    expect(configuredProviderCases.map((item) => item.kind)).toEqual([
      'exact-text',
      'normal-text',
      'attachment',
      'continuation',
      'workspace-tool',
    ]);
  });

  it('emits no credentials or raw model text', async () => {
    const { redactConfiguredProviderReport } = await import('../../tools/llm-e2e-cases.mjs');
    const report = redactConfiguredProviderReport({
      apiKey: 'secret-key',
      authorization: 'Bearer secret-key',
      contentPreview: 'private output',
      ok: true,
    });

    expect(JSON.stringify(report)).not.toMatch(/secret-key|private output|authorization/i);
  });

  it('rejects fallback results even when case assertions pass', async () => {
    const { finalizeConfiguredProviderCase } = await import('../../tools/llm-e2e-cases.mjs');

    expect(
      finalizeConfiguredProviderCase({
        name: 'short-ok',
        kind: 'exact-text',
        assertionsOk: true,
        source: 'fallback',
        contentLength: 2,
        modelCallEvidence: [
          { phase: 'start', modelCallId: 'call-1' },
          { phase: 'complete', modelCallId: 'call-1', outcome: 'success' },
        ],
        toolEvidence: [],
        cleanup: { sessionDeleted: true },
        durationMs: 10,
      })
    ).toMatchObject({ ok: false, source: 'fallback', errorCategory: 'source' });
  });

  it('counts stable provider request attempts rather than provider usage chunks', async () => {
    const { finalizeConfiguredProviderCase } = await import('../../tools/llm-e2e-cases.mjs');
    const base = {
      name: 'normal-sentence',
      kind: 'normal-text',
      assertionsOk: true,
      source: 'newcc-native',
      contentLength: 20,
      toolEvidence: [],
      cleanup: { sessionDeleted: true },
      durationMs: 10,
    };

    expect(finalizeConfiguredProviderCase({ ...base, modelCallEvidence: [] }).modelCalls).toBe(0);
    expect(
      finalizeConfiguredProviderCase({
        ...base,
        modelCallEvidence: [
          { phase: 'start', modelCallId: 'call-1' },
          { phase: 'complete', modelCallId: 'call-1', outcome: 'success' },
          { phase: 'usage', modelCallId: 'call-1' },
          { phase: 'usage', modelCallId: 'call-1' },
        ],
      }).modelCalls
    ).toBe(1);
  });

  it('fails a case when any cleanup acknowledgement fails', async () => {
    const { finalizeConfiguredProviderCase } = await import('../../tools/llm-e2e-cases.mjs');

    expect(
      finalizeConfiguredProviderCase({
        name: 'workspace-edit-verify',
        kind: 'workspace-tool',
        assertionsOk: true,
        source: 'newcc-native',
        contentLength: 12,
        modelCallEvidence: [
          { phase: 'start', modelCallId: 'call-1' },
          { phase: 'complete', modelCallId: 'call-1', outcome: 'success' },
        ],
        toolEvidence: [
          { id: 'patch', toolName: 'apply_patch' },
          { id: 'command', toolName: 'run_commands', commandExitedZero: true },
        ],
        cleanup: {
          sessionDeleted: true,
          projectDeleted: false,
          runModeRestored: true,
        },
        durationMs: 10,
      })
    ).toMatchObject({ ok: false, modelCalls: 1, toolCalls: 2, errorCategory: 'cleanup' });
  });

  it('canonicalizes a newly created temporary root before deriving any child paths', async () => {
    const { canonicalizeTemporaryDirectory } = await import('../../tools/llm-e2e-cases.mjs');

    await expect(
      canonicalizeTemporaryDirectory('/var/folders/e2e-run', async (value) => {
        expect(value).toBe('/var/folders/e2e-run');
        return '/private/var/folders/e2e-run';
      })
    ).resolves.toBe('/private/var/folders/e2e-run');
  });

  it('approves only the exact bounded workspace tool sequence', async () => {
    const { buildWorkspaceToolContract, evaluateWorkspaceToolApproval } =
      await import('../../tools/llm-e2e-cases.mjs');
    const workspaceRoot = '/private/var/folders/e2e-run/workspace';
    const patch = [
      '*** Begin Patch',
      '*** Update File: configured-provider-marker.txt',
      '@@',
      '-before',
      '+MARKER',
      '*** End Patch',
    ].join('\n');
    const contract = buildWorkspaceToolContract({
      sessionId: 'session-1',
      workspaceRoot,
      patch,
    });

    expect(
      evaluateWorkspaceToolApproval(
        {
          sessionId: 'session-1',
          workspaceRoot,
          toolCallId: 'patch-1',
          toolName: 'apply_patch',
          action: 'write',
          input: { input: patch },
          targets: [
            { kind: 'tool', normalizedValue: 'apply_patch', access: 'write' },
            {
              kind: 'path',
              normalizedValue: `${workspaceRoot}/configured-provider-marker.txt`,
              access: 'write',
            },
          ],
        },
        contract,
        []
      )
    ).toMatchObject({ allowed: true, action: 'allow-once' });

    expect(
      evaluateWorkspaceToolApproval(
        {
          sessionId: 'session-1',
          workspaceRoot,
          toolCallId: 'command-1',
          toolName: 'run_commands',
          action: 'execute',
          input: { commands: ['node verify.mjs'] },
          targets: [
            { kind: 'tool', normalizedValue: 'run_commands', access: 'execute' },
            { kind: 'command', normalizedValue: 'node verify.mjs', access: 'execute' },
          ],
        },
        contract,
        ['patch-1']
      )
    ).toMatchObject({ allowed: true, action: 'allow-once' });
  });

  it.each([
    ['extra approval', { toolName: 'run_commands' }, ['patch-1', 'command-1']],
    ['foreign session', { sessionId: 'session-foreign' }, []],
    ['network tool', { toolName: 'fetch_web_content' }, []],
    ['MCP tool', { toolName: 'mcp_database_query' }, []],
    ['plugin tool', { toolName: 'plugin.run' }, []],
    ['computer use', { toolName: 'computer_use_click' }, []],
    [
      'extra command',
      { toolName: 'run_commands', input: { commands: ['node verify.mjs', 'node extra.mjs'] } },
      ['patch-1'],
    ],
  ])('rejects %s outside the workspace approval contract', async (_name, override, priorIds) => {
    const { buildWorkspaceToolContract, evaluateWorkspaceToolApproval } =
      await import('../../tools/llm-e2e-cases.mjs');
    const workspaceRoot = '/private/var/folders/e2e-run/workspace';
    const contract = buildWorkspaceToolContract({
      sessionId: 'session-1',
      workspaceRoot,
      patch: 'exact patch',
    });
    const request = {
      sessionId: 'session-1',
      workspaceRoot,
      toolCallId: 'unexpected',
      toolName: 'apply_patch',
      action: 'write',
      input: { input: 'exact patch' },
      targets: [
        { kind: 'tool', normalizedValue: 'apply_patch', access: 'write' },
        {
          kind: 'path',
          normalizedValue: `${workspaceRoot}/configured-provider-marker.txt`,
          access: 'write',
        },
      ],
      ...override,
    };

    expect(evaluateWorkspaceToolApproval(request, contract, priorIds)).toMatchObject({
      allowed: false,
      action: 'deny-stop',
      caseViolation: true,
    });
  });

  it('fails on any extra completed tool, including tools that did not request approval', async () => {
    const { validateWorkspaceToolExecution } = await import('../../tools/llm-e2e-cases.mjs');

    expect(
      validateWorkspaceToolExecution({
        approved: [
          { toolCallId: 'patch-1', toolName: 'apply_patch' },
          { toolCallId: 'command-1', toolName: 'run_commands' },
        ],
        completed: [
          { id: 'patch-1', toolName: 'apply_patch' },
          { id: 'command-1', toolName: 'run_commands', commandExitedZero: true },
          { id: 'read-1', toolName: 'read_files' },
        ],
      })
    ).toBe(false);
  });

  it('requires two distinct successful continuation terminals and two truthful calls', async () => {
    const { validateNativeRunEvidence } = await import('../../tools/llm-e2e-cases.mjs');
    const good = [
      { kind: 'model-call', status: 'running', input: { modelCallId: 'call-1', phase: 'start' } },
      {
        kind: 'model-call',
        status: 'complete',
        input: { modelCallId: 'call-1', phase: 'complete', outcome: 'success' },
      },
      {
        eventType: 'run:complete',
        kind: 'done',
        status: 'complete',
        runId: 'run-1',
        input: { stopReason: 'stop' },
      },
      { kind: 'model-call', status: 'running', input: { modelCallId: 'call-2', phase: 'start' } },
      {
        kind: 'model-call',
        status: 'complete',
        input: { modelCallId: 'call-2', phase: 'complete', outcome: 'success' },
      },
      {
        eventType: 'run:complete',
        kind: 'done',
        status: 'complete',
        runId: 'run-2',
        input: { stopReason: 'stop' },
      },
    ];

    expect(
      validateNativeRunEvidence(good, { expectedCalls: 2, expectedTerminals: 2 })
    ).toMatchObject({ ok: true, modelCalls: 2 });
    expect(
      validateNativeRunEvidence(good.slice(0, 3), { expectedCalls: 2, expectedTerminals: 2 }).ok
    ).toBe(false);
    expect(
      validateNativeRunEvidence(
        good.map((event, index) =>
          index === 5 ? { ...event, status: 'error', input: { stopReason: 'error' } } : event
        ),
        { expectedCalls: 2, expectedTerminals: 2 }
      ).ok
    ).toBe(false);
  });

  it('projects DB-shaped final events by event type before native evidence validation', async () => {
    const { projectNativeRunEvidenceEvent, validateNativeRunEvidence } =
      await import('../../tools/llm-e2e-cases.mjs');
    const modelCallEvents = [
      {
        eventType: 'run:step:start',
        kind: 'model-call',
        status: 'running',
        input: { modelCallId: 'call-1', phase: 'start' },
      },
      {
        eventType: 'run:step:complete',
        kind: 'model-call',
        status: 'complete',
        input: { modelCallId: 'call-1', phase: 'complete', outcome: 'success' },
      },
    ];
    const project = (events: unknown[]) => events.flatMap(projectNativeRunEvidenceEvent);
    const success = project([
      ...modelCallEvents,
      {
        eventType: 'run:complete',
        kind: 'done',
        status: 'complete',
        runId: 'run-1',
        input: { stopReason: 'stop' },
      },
    ]);

    expect(success.at(-1)).toEqual({
      eventType: 'run:complete',
      kind: 'done',
      status: 'complete',
      runId: 'run-1',
      input: { stopReason: 'stop' },
    });
    expect(validateNativeRunEvidence(success, { expectedCalls: 1 })).toMatchObject({ ok: true });

    const error = project([
      ...modelCallEvents,
      {
        eventType: 'run:complete',
        kind: 'done',
        status: 'error',
        runId: 'run-1',
        input: { stopReason: 'error' },
      },
    ]);
    expect(validateNativeRunEvidence(error, { expectedCalls: 1 }).ok).toBe(false);
    expect(
      project([
        {
          eventType: 'run:step:complete',
          kind: 'done',
          status: 'complete',
          runId: 'run-1',
          input: { stopReason: 'stop' },
        },
      ])
    ).toEqual([]);
  });

  it('rejects response-shaped error strings even if they are non-empty', async () => {
    const { isSuccessfulProviderText } = await import('../../tools/llm-e2e-cases.mjs');

    expect(isSuccessfulProviderText('Agent execution failed: provider error')).toBe(false);
    expect(isSuccessfulProviderText('No assistant text was returned by the provider.')).toBe(false);
    expect(isSuccessfulProviderText('OK')).toBe(true);
  });

  it('acknowledges isolated-store cleanup only after the owned root is absent', async () => {
    const { removeOwnedDirectoryAndAcknowledge } = await import('../../tools/llm-e2e-cases.mjs');
    const remove = vi.fn(async () => undefined);
    const missing = Object.assign(new Error('missing'), { code: 'ENOENT' });

    await expect(
      removeOwnedDirectoryAndAcknowledge('/private/var/owned/attachments', {
        remove,
        access: vi.fn(async () => {
          throw missing;
        }),
      })
    ).resolves.toBe(true);
    expect(remove).toHaveBeenCalledWith('/private/var/owned/attachments', { recursive: true });
    expect(remove.mock.calls[0]?.[1]).not.toHaveProperty('force');

    await expect(
      removeOwnedDirectoryAndAcknowledge('/private/var/owned/attachments', {
        remove,
        access: vi.fn(async () => undefined),
      })
    ).resolves.toBe(false);
  });

  it('fails owned wire cleanup when close or removal acknowledgement fails', async () => {
    const { cleanupOwnedRunResources } = await import('../../tools/llm-e2e-cases.mjs');
    const missing = Object.assign(new Error('missing'), { code: 'ENOENT' });
    const successfulAccess = vi.fn(async () => {
      throw missing;
    });

    await expect(
      cleanupOwnedRunResources('/private/var/owned/wire', {
        close: vi.fn(async () => {
          throw new Error('close failed');
        }),
        remove: vi.fn(async () => undefined),
        access: successfulAccess,
      })
    ).resolves.toBe(false);
    await expect(
      cleanupOwnedRunResources('/private/var/owned/wire', {
        close: vi.fn(async () => undefined),
        remove: vi.fn(async () => {
          throw new Error('remove failed');
        }),
        access: successfulAccess,
      })
    ).resolves.toBe(false);
  });

  it('reports exact missing readiness capabilities instead of relying on a fixed sleep', async () => {
    const { configuredProviderVerifierReadiness } = await import('../../tools/llm-e2e-cases.mjs');

    expect(
      configuredProviderVerifierReadiness({
        modelSettingsGet: true,
        settingsReadable: false,
        agentConfigure: true,
        agentSendMessage: true,
        databaseSessions: true,
        databaseProjects: true,
        toolApprovals: true,
        filesystemAttachments: true,
      })
    ).toEqual({ ready: false, missing: ['settingsReadable'] });
  });

  it('executes the verifier approval handler for a foreign session without approving it', async () => {
    const { buildWorkspaceToolContract, handleWorkspaceToolApprovalRequest } =
      await import('../../tools/llm-e2e-cases.mjs');
    const contract = buildWorkspaceToolContract({
      sessionId: 'session-1',
      workspaceRoot: '/private/var/folders/e2e-run/workspace',
      patch: 'exact patch',
    });

    await expect(
      handleWorkspaceToolApprovalRequest(
        {
          sessionId: 'session-foreign',
          workspaceRoot: contract.workspaceRoot,
          toolCallId: 'foreign-call',
          toolName: 'apply_patch',
          action: 'write',
          input: { input: 'exact patch' },
          targets: contract.approvals[0].targets,
        },
        contract,
        []
      )
    ).resolves.toEqual({
      allowed: false,
      action: 'deny-stop',
      caseViolation: true,
      errorCategory: 'approval-contract',
    });
  });
});
