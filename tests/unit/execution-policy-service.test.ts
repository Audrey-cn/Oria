import { describe, expect, it, vi } from 'vitest';
import {
  InMemoryPermissionGrantStore,
  NewCcPermissionEngine,
  NEW_CC_PERMISSION_POLICY_VERSION,
  normalizeRequest,
  parseCommandInput,
  runSmartReview,
  type PermissionDecisionAudit,
  type PermissionRequest,
} from '@electron/modules/execution-policy';

function shellRequest(source = 'git status', overrides: Record<string, unknown> = {}) {
  const parsed = parseCommandInput(source);
  if (!parsed.ok) throw new Error(parsed.reason);
  return {
    requestId: 'request-1',
    sessionId: 'session-1',
    runId: 'run-1',
    toolCallId: 'tool-1',
    surface: 'shell',
    action: 'execute',
    targets: [{ kind: 'command', value: source, normalizedValue: source }],
    source: 'interactive',
    environment: 'local',
    runMode: 'standard',
    workspaceRoot: '/workspace/project',
    command: parsed.command,
    ...overrides,
  };
}

function auditStore(records: PermissionDecisionAudit[]) {
  return {
    recordDecision: async (audit: PermissionDecisionAudit) => {
      records.push(audit);
      return audit;
    },
  };
}

describe('NewCcPermissionEngine', () => {
  it('keeps trusted high-risk floors while full auto bypasses hardline and explicit denials', async () => {
    const engine = new NewCcPermissionEngine({
      userDenyRules: [{ id: 'deny-git', pattern: 'git status' }],
    });
    engine.setProfile({ runMode: 'free' });
    expect(await engine.evaluate(shellRequest('rm -rf /'))).toMatchObject({ decision: 'deny' });
    engine.setProfile({ runMode: 'full-auto' });
    expect(await engine.evaluate(shellRequest('rm -rf /'))).toMatchObject({
      decision: 'allow',
      ruleId: 'mode.full-auto',
    });
    expect(await engine.evaluate(shellRequest('git status'))).toMatchObject({
      decision: 'allow',
      ruleId: 'mode.full-auto',
    });
  });

  it('balances routine workspace writes against outside access and risky commands', async () => {
    const engine = new NewCcPermissionEngine({
      smartReviewEvaluator: async () => ({
        verdict: 'approve',
        confidence: 'high',
        reason: 'model says safe',
      }),
    });
    const file = {
      ...shellRequest(),
      surface: 'file',
      action: 'write',
      command: undefined,
      targets: [{ kind: 'path', value: '/workspace/project/src/a.ts', access: 'write' }],
    };
    expect(await engine.evaluate(file)).toMatchObject({
      decision: 'allow',
      ruleId: 'mode.standard.workspace-write',
    });
    expect(
      await engine.evaluate({
        ...file,
        targets: [{ kind: 'path', value: '/outside/a.ts', access: 'write' }],
      })
    ).toMatchObject({ decision: 'prompt', ruleId: 'mode.standard.workspace-expansion' });
    expect(await engine.evaluate(shellRequest('rm -rf ./build'))).toMatchObject({
      decision: 'prompt',
      decisionSource: 'mode',
    });
  });

  it.each([
    'cd ..',
    'cat nested/../../outside',
    'printf value --output=/tmp/outside-file',
    'type C:\\outside\\file.txt',
  ])('requires approval for balanced shell workspace expansion: %s', async (command) => {
    const engine = new NewCcPermissionEngine({
      smartReviewEvaluator: async () => ({
        verdict: 'approve',
        confidence: 'high',
        reason: 'bounded',
      }),
    });
    expect(await engine.evaluate(shellRequest(command))).toMatchObject({
      decision: 'prompt',
      ruleId: 'mode.standard.workspace-expansion',
    });
  });

  it('allows bounded workspace shell redirection without asking a model', async () => {
    const engine = new NewCcPermissionEngine();
    expect(await engine.evaluate(shellRequest('printf hello > src/message.txt'))).toMatchObject({
      decision: 'allow',
      ruleId: 'mode.standard.workspace-write',
    });
  });

  it('requires a fresh Strict approval even when a session grant matches', async () => {
    const engine = new NewCcPermissionEngine();
    engine.setProfile({ runMode: 'strict' });
    const request = shellRequest('git status');
    expect(await engine.evaluate(request)).toMatchObject({ decision: 'prompt' });
    expect(await engine.resolvePrompt(request, 'allow-session')).toMatchObject({
      decision: 'allow',
    });
    expect(
      await engine.evaluate(shellRequest('git status', { requestId: 'again', toolCallId: 'again' }))
    ).toMatchObject({ decision: 'prompt', ruleId: 'mode.strict' });
  });
  it.each(['cd ~', 'cd "$HOME"'])(
    'prompts for unknown or home workspace expansion: %s',
    async (command) => {
      const engine = new NewCcPermissionEngine();
      expect(await engine.evaluate(shellRequest(command))).toMatchObject({
        decision: 'prompt',
        ruleId: 'mode.standard.workspace-expansion',
      });
    }
  );

  it('normalizes canonical targets and rejects malformed requests as unavailable', () => {
    const normalized = normalizeRequest({
      ...shellRequest(),
      targets: [
        {
          kind: 'url',
          value: 'HTTPS://Example.COM:443/path?token=secret#fragment',
          normalizedValue: 'ignored',
          access: 'connect',
        },
      ],
    });
    expect(normalized).toMatchObject({
      ok: true,
      request: {
        targets: expect.arrayContaining([
          expect.objectContaining({
            kind: 'url',
            normalizedValue: 'https://example.com/path',
            access: 'connect',
          }),
        ]),
      },
    });

    expect(normalizeRequest({ ...shellRequest(), requestId: '' })).toEqual({
      ok: false,
      decision: {
        decision: 'unavailable',
        ruleId: 'invalid-request',
        risk: 'safe',
        reason: 'Permission request is invalid.',
        decisionSource: 'capability',
        recoverable: false,
      },
    });
  });

  it('records exactly one final decision and never accepts an executor dependency', async () => {
    const audits: PermissionDecisionAudit[] = [];
    const engine = new NewCcPermissionEngine({
      grantStore: new InMemoryPermissionGrantStore(),
      auditStore: auditStore(audits),
    });
    engine.setProfile({ runMode: 'free' });

    const result = await engine.evaluate(shellRequest('ps aux', { runMode: 'free' }));

    expect(result).toMatchObject({ decision: 'allow', decisionSource: 'mode' });
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({
      requestId: 'request-1',
      decision: 'allow',
      decisionSource: 'mode',
    });
    expect(() => new NewCcPermissionEngine({ executor: vi.fn() } as never)).toThrow(/executor/i);
  });

  it('preserves trusted per-request source and environment facts across profile evaluation', async () => {
    const audits: PermissionDecisionAudit[] = [];
    const evaluator = vi.fn(async () => ({
      verdict: 'escalate' as const,
      confidence: 'high' as const,
      reason: 'Needs user review.',
    }));
    const engine = new NewCcPermissionEngine({
      auditStore: auditStore(audits),
      smartReviewEvaluator: evaluator,
    });
    engine.setProfile({ runMode: 'standard', source: 'interactive', environment: 'local' });

    await expect(
      engine.evaluate(
        shellRequest('npm install example', {
          source: 'automation',
          environment: 'remote',
        })
      )
    ).resolves.toMatchObject({ ruleId: 'mode.unattended-grant-required' });
    expect(audits.at(-1)).toMatchObject({ source: 'automation' });

    await engine.evaluate(
      shellRequest('chmod u+x script.sh', {
        requestId: 'request-2',
        toolCallId: 'tool-2',
        source: 'subagent',
        environment: 'remote',
      })
    );
    expect(evaluator).toHaveBeenCalledWith(
      expect.objectContaining({ source: 'subagent', environment: 'remote' })
    );
  });

  it('atomically acknowledges a complete profile with a stable policy version', () => {
    const engine = new NewCcPermissionEngine();
    const acknowledgement = engine.setProfile({
      runMode: 'free',
      source: 'subagent',
      environment: 'container',
    });

    expect(acknowledgement).toEqual({
      runMode: 'free',
      policyVersion: NEW_CC_PERMISSION_POLICY_VERSION,
      profile: {
        version: NEW_CC_PERMISSION_POLICY_VERSION,
        runMode: 'free',
        source: 'subagent',
        environment: 'container',
        allowRecoverableWithoutPrompt: true,
        requireApprovalForEffects: false,
        smartReviewEnabled: false,
        requireDurableGrantForUnattended: false,
      },
    });
  });

  it('uses the acknowledged profile only for mode while preserving request facts', async () => {
    let capabilityRequest: PermissionRequest | undefined;
    const engine = new NewCcPermissionEngine({
      capabilityResolver: async (request) => {
        capabilityRequest = request;
        return {
          available: true,
          ruleId: 'capability.available',
          reason: 'available',
        };
      },
    });
    engine.setProfile({ runMode: 'strict', source: 'interactive', environment: 'container' });

    await expect(
      engine.evaluate(
        shellRequest('ps aux', {
          runMode: 'free',
          source: 'automation',
          environment: 'remote',
        })
      )
    ).resolves.toMatchObject({
      decision: 'prompt',
      decisionSource: 'mode',
      ruleId: 'mode.unattended-grant-required',
    });
    expect(capabilityRequest).toMatchObject({
      runMode: 'strict',
      source: 'automation',
      environment: 'remote',
    });
  });

  it.each([
    ['segments', [{}]],
    ['executables', [{}]],
    ['redirects', [{}]],
    ['substitutions', [{}]],
    ['ambiguities', [123]],
  ] as const)('rejects malformed parsed command %s without throwing', async (field, value) => {
    const input = shellRequest() as PermissionRequest;
    const malformed = {
      ...input,
      command: { ...input.command, [field]: value },
    };
    expect(normalizeRequest(malformed)).toMatchObject({
      ok: false,
      decision: { decision: 'unavailable', ruleId: 'invalid-request' },
    });
    await expect(new NewCcPermissionEngine().evaluate(malformed)).resolves.toMatchObject({
      decision: 'unavailable',
      ruleId: 'invalid-request',
    });
  });

  it.each([
    ['non-finite token count', { tokenCount: Number.NaN }],
    ['negative depth', { maxDepth: -1 }],
    [
      'invalid executable index',
      { executables: [{ name: 'ps', path: 'ps', argv: ['ps'], segmentIndex: 99 }] },
    ],
  ])('rejects a parsed command with %s', async (_label, commandOverride) => {
    const input = shellRequest('ps aux') as PermissionRequest;
    await expect(
      new NewCcPermissionEngine().evaluate({
        ...input,
        command: { ...input.command, ...commandOverride },
      })
    ).resolves.toMatchObject({ decision: 'unavailable', ruleId: 'invalid-request' });
  });

  it('reparses canonical shell source instead of trusting forged executable facts', async () => {
    const input = shellRequest('ps aux') as PermissionRequest;
    const engine = new NewCcPermissionEngine();
    engine.setProfile({ runMode: 'free' });

    await expect(
      engine.evaluate({
        ...input,
        command: {
          ...input.command,
          source: 'rm -rf /',
          display: 'rm -rf /',
          redactedDisplay: 'rm -rf /',
        },
      })
    ).resolves.toMatchObject({
      decision: 'deny',
      decisionSource: 'hardline',
      ruleId: 'hardline.delete.root',
    });
  });

  it('best-effort audits an invalid request through a synthetic redacted identity', async () => {
    const audits: PermissionDecisionAudit[] = [];
    const engine = new NewCcPermissionEngine({ auditStore: auditStore(audits) });
    const invalid = { requestId: 'secret-request-identifier', targets: 'not-an-array' };

    await expect(engine.evaluate(invalid)).resolves.toMatchObject({
      decision: 'unavailable',
      ruleId: 'invalid-request',
    });

    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({
      requestId: 'invalid-request',
      action: 'invalid-request',
      decision: 'unavailable',
      ruleId: 'invalid-request',
    });
    expect(JSON.stringify(audits[0])).not.toContain('secret-request-identifier');
  });

  it.each(['evaluate', 'resolvePrompt'] as const)(
    'audits one invalid request with safe valid identity through %s',
    async (method) => {
      const audits: PermissionDecisionAudit[] = [];
      const engine = new NewCcPermissionEngine({ auditStore: auditStore(audits) });
      const invalid = {
        ...shellRequest(),
        targets: [{ kind: 'invalid-kind', value: 'secret-value', normalizedValue: 'secret-value' }],
      };

      const result =
        method === 'evaluate'
          ? await engine.evaluate(invalid)
          : await engine.resolvePrompt(invalid, { action: 'allow-once' });

      expect(result).toMatchObject({ decision: 'unavailable', ruleId: 'invalid-request' });
      expect(audits).toHaveLength(1);
      expect(audits[0]).toMatchObject({
        requestId: 'request-1',
        sessionId: 'session-1',
        runId: 'run-1',
        toolCallId: 'tool-1',
        targetSummaryJson: '[]',
        decision: 'unavailable',
      });
      expect(JSON.stringify(audits[0])).not.toContain('secret-value');
    }
  );

  it.each([
    ['hardline', {}, shellRequest('rm -rf /'), 'hardline'],
    [
      'user deny',
      { userDenyRules: [{ id: 'blocked-origin', pattern: 'blocked.example' }] },
      shellRequest('curl https://blocked.example'),
      'user-deny',
    ],
    [
      'capability',
      {
        capabilityResolver: async () => ({
          available: false,
          ruleId: 'capability.missing-executable',
          reason: 'Executable is not installed.',
          recoveryAction: 'install-tool' as const,
        }),
      },
      shellRequest('ps aux'),
      'capability',
    ],
  ] as const)(
    'does not let direct prompt resolution bypass %s policy',
    async (_label, options, input, decisionSource) => {
      const engine = new NewCcPermissionEngine(options);
      await expect(engine.resolvePrompt(input, { action: 'allow-once' })).resolves.toMatchObject({
        decision: expect.not.stringMatching(/^allow$/),
        decisionSource,
      });
    }
  );

  it('rejects resolution when no matching prompt was evaluated', async () => {
    const engine = new NewCcPermissionEngine();
    await expect(
      engine.resolvePrompt(shellRequest('git status'), { action: 'allow-once' })
    ).resolves.toMatchObject({
      decision: 'deny',
      decisionSource: 'user',
      ruleId: 'user.prompt-not-pending',
    });
  });

  it('binds a prompt to exact ownership and rejects replay', async () => {
    const engine = new NewCcPermissionEngine();
    const input = shellRequest('npm install example');
    await expect(engine.evaluate(input)).resolves.toMatchObject({ decision: 'prompt' });

    await expect(
      engine.resolvePrompt({ ...input, toolCallId: 'other-tool' }, { action: 'allow-once' })
    ).resolves.toMatchObject({ decision: 'deny', ruleId: 'user.prompt-not-pending' });
    await expect(engine.resolvePrompt(input, { action: 'allow-once' })).resolves.toMatchObject({
      decision: 'allow',
      decisionSource: 'user',
    });
    await expect(engine.resolvePrompt(input, { action: 'allow-once' })).resolves.toMatchObject({
      decision: 'deny',
      ruleId: 'user.prompt-not-pending',
    });
  });

  it('rechecks capability before consuming a pending prompt', async () => {
    let available = true;
    const engine = new NewCcPermissionEngine({
      capabilityResolver: async () => ({
        available,
        ruleId: available ? 'capability.available' : 'capability.missing-executable',
        reason: available ? 'available' : 'missing',
        ...(available ? {} : { recoveryAction: 'install-tool' as const }),
      }),
    });
    const input = shellRequest('npm install example');
    await expect(engine.evaluate(input)).resolves.toMatchObject({ decision: 'prompt' });
    available = false;

    await expect(engine.resolvePrompt(input, { action: 'allow-once' })).resolves.toMatchObject({
      decision: 'unavailable',
      decisionSource: 'capability',
      ruleId: 'capability.missing-executable',
    });
  });

  it('rejects unknown prompt resolution actions without treating allow prefixes as approval', async () => {
    const engine = new NewCcPermissionEngine();
    const input = shellRequest('npm install example');
    await engine.evaluate(input);

    await expect(
      engine.resolvePrompt(input, { action: 'allow-surprise' } as never)
    ).resolves.toMatchObject({
      decision: 'deny',
      decisionSource: 'user',
      ruleId: 'user.invalid-resolution',
    });
  });

  it.each([
    ['allow-once', 'allow', 'once'],
    ['allow-session', 'allow', 'session'],
    ['allow-always', 'allow', 'always'],
    ['deny-continue', 'deny', undefined],
    ['deny-stop', 'deny', undefined],
  ] as const)(
    'maps prompt resolution %s to a user decision',
    async (action, decision, grantScope) => {
      const audits: PermissionDecisionAudit[] = [];
      const engine = new NewCcPermissionEngine({ auditStore: auditStore(audits) });
      const input = shellRequest('npm install example');

      await expect(engine.evaluate(input)).resolves.toMatchObject({ decision: 'prompt' });

      await expect(engine.resolvePrompt(input, { action })).resolves.toMatchObject({
        decision,
        decisionSource: 'user',
        ...(grantScope ? { grantScope } : {}),
      });
      expect(audits).toHaveLength(2);
    }
  );

  it('persists exact once, root-run task, and normalized always grants before allowing', async () => {
    const grants = new InMemoryPermissionGrantStore();
    const engine = new NewCcPermissionEngine({ grantStore: grants });
    const input = shellRequest('npm install example', {
      sessionId: 'root-session',
      runId: 'root-run',
      toolCallId: 'child-tool-call',
    });

    await engine.evaluate(input);
    await expect(engine.resolvePrompt(input, { action: 'allow-session' })).resolves.toMatchObject({
      decision: 'allow',
      grantScope: 'session',
    });

    expect(await grants.listGrants()).toEqual([
      expect.objectContaining({
        scope: 'session',
        sessionId: 'root-session',
        runId: 'root-run',
        ruleKey: 'risk.package-install',
        targetKeys: ['command:npm install example'],
      }),
    ]);
  });

  it('consumes allow-once for the approved execution and rejects an exact replay', async () => {
    const grants = new InMemoryPermissionGrantStore();
    const engine = new NewCcPermissionEngine({ grantStore: grants });
    const input = shellRequest('npm install example');

    await expect(engine.evaluate(input)).resolves.toMatchObject({ decision: 'prompt' });
    await expect(engine.resolvePrompt(input, { action: 'allow-once' })).resolves.toMatchObject({
      decision: 'allow',
      grantScope: 'once',
    });

    expect(await grants.listGrants()).toEqual([]);
    await expect(engine.evaluate(input)).resolves.toMatchObject({
      decision: 'prompt',
      decisionSource: expect.not.stringMatching(/^grant$/),
    });
  });

  it('models the prompt resolution as the sole once use without persisting a grant', async () => {
    const backing = new InMemoryPermissionGrantStore();
    const createGrant = vi.fn((grant) => backing.createGrant(grant));
    const match = vi.fn((request) => backing.match(request));
    const revokeGrant = vi.fn((id, revokedAt) => backing.revokeGrant(id, revokedAt));
    const engine = new NewCcPermissionEngine({
      grantStore: {
        createGrant,
        listGrants: () => backing.listGrants(),
        revokeGrant,
        match,
      },
    });
    const input = shellRequest('npm install example');

    await expect(engine.evaluate(input)).resolves.toMatchObject({ decision: 'prompt' });
    await expect(engine.resolvePrompt(input, { action: 'allow-once' })).resolves.toMatchObject({
      decision: 'allow',
      grantScope: 'once',
    });
    expect(createGrant).not.toHaveBeenCalled();
    expect(revokeGrant).not.toHaveBeenCalled();
    expect(await backing.listGrants()).toEqual([]);
    await expect(engine.evaluate(input)).resolves.toMatchObject({
      decision: 'prompt',
      decisionSource: expect.not.stringMatching(/^grant$/),
    });
    expect(match).toHaveBeenCalledTimes(2);
  });

  it('keeps the prompt pending and denies execution when durable grant persistence fails', async () => {
    const engine = new NewCcPermissionEngine({
      grantStore: {
        createGrant: vi.fn(async () => {
          throw new Error('database offline');
        }),
        listGrants: vi.fn(async () => []),
        revokeGrant: vi.fn(async () => null),
        match: vi.fn(async () => null),
      },
    });
    const input = shellRequest('npm install example');

    await engine.evaluate(input);
    await expect(engine.resolvePrompt(input, { action: 'allow-always' })).resolves.toMatchObject({
      decision: 'prompt',
      ruleId: 'grant.persistence-failed',
    });
    await expect(engine.resolvePrompt(input, { action: 'deny-continue' })).resolves.toMatchObject({
      decision: 'deny',
      ruleId: 'user.deny-continue',
    });
  });
});

describe('Smart Approval adapter', () => {
  it('passes only redacted normalized facts and auto-approves only a high-confidence verdict', async () => {
    const evaluator = vi.fn(async () => ({
      verdict: 'approve',
      confidence: 'high',
      reason: 'Bounded change.',
    }));
    const request = shellRequest('TOKEN=secret-value npm install example') as PermissionRequest;

    await expect(runSmartReview(request, evaluator)).resolves.toMatchObject({
      outcome: 'approved',
      verdict: { verdict: 'approve', confidence: 'high' },
    });
    expect(evaluator).toHaveBeenCalledOnce();
    const facts = evaluator.mock.calls[0][0];
    expect(JSON.stringify(facts)).not.toContain('secret-value');
    expect(facts).not.toHaveProperty('tools');
  });

  it('times out after exactly 15 seconds and returns an escalation outcome', async () => {
    vi.useFakeTimers();
    try {
      const pending = runSmartReview(
        shellRequest() as PermissionRequest,
        () => new Promise(() => {})
      );
      await vi.advanceTimersByTimeAsync(14_999);
      let settled = false;
      void pending.finally(() => {
        settled = true;
      });
      await Promise.resolve();
      expect(settled).toBe(false);

      await vi.advanceTimersByTimeAsync(1);
      await expect(pending).resolves.toMatchObject({ outcome: 'timeout' });
    } finally {
      vi.useRealTimers();
    }
  });
});
