import { describe, expect, it, vi } from 'vitest';
import {
  ToolRegistryHost,
  toAgentToolDefinition,
  type ToolRegistryHostDependencies,
} from '../../electron/core/adapters/tool-registry-host';
import type { ToolHostCall, ToolHostContext, ToolRiskMetadata } from '@oria/agent-core';
import { createAuthorizedExecutionAuthority } from '../../electron/modules/execution-policy';
import { buildRunCommandTool } from '../../electron/modules/tool-registry/core-tools/run-command';

const call: ToolHostCall = {
  toolCallId: 'call-1',
  toolName: 'filesystem.read',
  input: { path: 'README.md' },
};

function risk(
  value: ToolRiskMetadata['risk'],
  category: ToolRiskMetadata['category'],
  reason: string
): ToolRiskMetadata {
  return { risk: value, category, reason };
}

function createRegistry(overrides: Partial<ToolRegistryHostDependencies> = {}) {
  const authority = createAuthorizedExecutionAuthority();
  const registry = {
    classifyRisk: vi.fn(() => risk('safe', 'read', 'Read-only operation.')),
    getActiveSessionId: vi.fn(() => 'active-session'),
    requestApprovalDetailed: vi.fn(async () => ({ approved: true, reason: 'user' as const })),
    consumeAuthorizedExecution: vi.fn((authorization, claims) =>
      authority.verifier.consume(authorization, claims)
    ),
    consumeVerifiedExecution: vi.fn((receipt, claims) =>
      authority.verifier.consumeReceipt(receipt, claims)
    ),
    executeToolCall: vi.fn(async () => 'tool output'),
    ...overrides,
  } satisfies ToolRegistryHostDependencies;
  const requestApproval = registry.requestApprovalDetailed;
  registry.requestApprovalDetailed = vi.fn(async (...args) => {
    const approval = await requestApproval(...args);
    if (!approval.approved || approval.authorizedExecution) return approval;
    const authorizationClaims = {
      requestId: `test:${args[0]}:${args[1]}`,
      toolCallId: 'test-tool-call',
      runId: args[0],
      normalizedRuleKey: 'test-rule',
      policyFingerprint: 'test-policy',
      requestFingerprint: 'test-request',
    };
    return {
      ...approval,
      authorizationClaims,
      authorizedExecution: authority.issuer.issue(authorizationClaims),
    };
  });
  return registry;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe('ToolRegistryHost tool conversion', () => {
  it('preserves an existing tool definition in the owned core contract', () => {
    const inputSchema = {
      type: 'object',
      properties: { path: { type: 'string' } },
      required: ['path'],
    };

    expect(
      toAgentToolDefinition({
        name: 'read_files',
        description: 'Read one or more files.',
        inputSchema,
      })
    ).toEqual({
      name: 'read_files',
      description: 'Read one or more files.',
      inputSchema,
    });
  });
});

describe('ToolRegistryHost execution', () => {
  it('consumes an approval token exactly once before any tool effect', async () => {
    const authority = createAuthorizedExecutionAuthority();
    const authorizationClaims = {
      requestId: 'request-replay',
      toolCallId: 'call-replay',
      runId: 'run-replay',
      normalizedRuleKey: 'risk.safe-read',
      policyFingerprint: 'policy-replay',
      requestFingerprint: 'request-replay',
    };
    const authorizedExecution = authority.issuer.issue(authorizationClaims);
    const executeToolCall = vi.fn(async () => 'executed once');
    const registry = {
      classifyRisk: vi.fn(() => risk('safe', 'read', 'Read-only operation.')),
      getActiveSessionId: vi.fn(() => 'replay-session'),
      requestApprovalDetailed: vi.fn(async () => ({
        approved: true,
        reason: 'auto' as const,
        authorizedExecution,
        authorizationClaims,
      })),
      consumeAuthorizedExecution: (
        token: typeof authorizedExecution,
        claims: typeof authorizationClaims
      ) => authority.verifier.consume(token, claims),
      consumeVerifiedExecution: () => false,
      executeToolCall,
    } satisfies ToolRegistryHostDependencies;
    const host = new ToolRegistryHost({ dependencies: registry });

    await expect(host.execute(call)).resolves.toMatchObject({ isError: false });
    await expect(host.execute(call)).resolves.toMatchObject({
      isError: true,
      metadata: { failure: { code: 'contract_violation' } },
    });
    expect(executeToolCall).toHaveBeenCalledTimes(1);
  });

  it('creates evidence receipts from raw structured run-local tool output before formatting', async () => {
    const registry = createRegistry({
      listTools: vi.fn(async () => [
        {
          name: 'fetch_web_content',
          description: 'Fetch a page',
          inputSchema: {},
          execute: vi.fn(async (_input: Record<string, unknown>) => ({
            success: true,
            url: 'https://example.com/codex',
            status: 200,
            content: 'Structured source content',
            truncated: false,
          })),
        },
      ]),
    });
    const host = new ToolRegistryHost({
      dependencies: registry,
      request: { message: '研究一下本地的 Codex', mode: 'auto' },
    });
    await host.listTools({ sessionId: 'raw-receipt-session' });

    const fetched = await host.execute({
      toolCallId: 'raw-fetch-1',
      toolName: 'fetch_web_content',
      input: { url: 'https://example.com/codex' },
    });

    expect(JSON.parse(fetched.output)).toMatchObject({
      success: true,
      evidenceReceipts: [
        expect.objectContaining({
          finalURL: 'https://example.com/codex',
          discoveryOnly: false,
        }),
      ],
    });
  });

  it('keeps structured evidence content bounded after attaching receipts', async () => {
    const registry = createRegistry({
      listTools: vi.fn(async () => [
        {
          name: 'fetch_web_content',
          description: 'Fetch a large page',
          inputSchema: {},
          execute: vi.fn(async () => ({
            success: true,
            url: 'https://example.com/large',
            status: 200,
            content: 'x'.repeat(50_000),
            truncated: false,
          })),
        },
      ]),
    });
    const host = new ToolRegistryHost({
      dependencies: registry,
      request: { message: '研究这个项目', mode: 'chat' },
    });
    await host.listTools({ sessionId: 'bounded-receipt-session' });

    const fetched = await host.execute({
      toolCallId: 'large-fetch',
      toolName: 'fetch_web_content',
      input: { url: 'https://example.com/large' },
    });

    expect(fetched.output.length).toBeLessThan(20_000);
    expect(JSON.parse(fetched.output)).toMatchObject({
      evidenceReceipts: [expect.objectContaining({ finalURL: 'https://example.com/large' })],
    });
  });

  it('rematerializes cache-hit research provenance for the current tool call', async () => {
    const execute = vi.fn(async () => ({
      success: true,
      url: 'https://example.com/reused',
      status: 200,
      content: 'Reusable source content',
      truncated: false,
    }));
    const registry = createRegistry({
      listTools: vi.fn(async () => [
        {
          name: 'fetch_web_content',
          description: 'Fetch a page',
          inputSchema: {},
          execute,
        },
        {
          name: 'validate_research_evidence',
          description: 'Validate evidence',
          inputSchema: {},
          execute: vi.fn(async () => ({ ready: false })),
        },
      ]),
    });
    const host = new ToolRegistryHost({
      dependencies: registry,
      request: { message: '研究这个项目', mode: 'chat' },
    });
    await host.listTools({ sessionId: 'dedupe-session' });

    const first = await host.execute({
      toolCallId: 'fetch-first',
      toolName: 'fetch_web_content',
      input: { url: 'https://example.com/reused' },
    });
    const second = await host.execute({
      toolCallId: 'fetch-second',
      toolName: 'fetch_web_content',
      input: { url: 'https://example.com/reused' },
    });

    const firstOutput = JSON.parse(first.output) as {
      evidenceReceipts: Array<{
        sourceId: string;
        toolCallId: string;
        fetchedAt: string;
        contentHash: string;
        cacheHit: boolean;
        sourceCallId?: string;
      }>;
    };
    const secondOutput = JSON.parse(second.output) as typeof firstOutput;
    const firstReceipt = firstOutput.evidenceReceipts[0]!;
    const secondReceipt = secondOutput.evidenceReceipts[0]!;

    expect(execute).toHaveBeenCalledTimes(1);
    expect(first.metadata).toMatchObject({ cacheHit: false, attempts: 1 });
    expect(second.metadata).toMatchObject({
      cacheHit: true,
      sourceCallId: 'fetch-first',
      attempts: 0,
    });
    expect(firstReceipt).toMatchObject({
      toolCallId: 'fetch-first',
      cacheHit: false,
    });
    expect(secondReceipt).toMatchObject({
      toolCallId: 'fetch-second',
      cacheHit: true,
      sourceCallId: 'fetch-first',
      fetchedAt: firstReceipt.fetchedAt,
      contentHash: firstReceipt.contentHash,
    });
    expect(secondReceipt.sourceId).not.toBe(firstReceipt.sourceId);
    expect(registry.requestApprovalDetailed).toHaveBeenCalledTimes(2);
    expect(registry.consumeAuthorizedExecution).toHaveBeenCalledTimes(2);
    expect(registry.consumeVerifiedExecution).toHaveBeenCalledTimes(2);

    const validation = await host.execute({
      toolCallId: 'validate-cache-hit',
      toolName: 'validate_research_evidence',
      input: {
        taskType: 'lookup',
        claims: [
          {
            claim: 'The cached source still supports this claim.',
            sources: [{ sourceId: secondReceipt.sourceId, sourceType: 'primary' }],
          },
        ],
      },
    });

    expect(JSON.parse(validation.output)).toMatchObject({ ready: true, sourceCount: 1 });
    expect(registry.requestApprovalDetailed).toHaveBeenCalledTimes(3);
    expect(registry.consumeAuthorizedExecution).toHaveBeenCalledTimes(3);
    expect(registry.consumeVerifiedExecution).toHaveBeenCalledTimes(2);
  });

  it('issues host-owned receipts and rejects model-supplied URLs that were never fetched', async () => {
    const registry = createRegistry({
      executeToolCall: vi.fn(async (toolName, input) => {
        if (toolName === 'search_web') {
          return JSON.stringify({
            success: true,
            query: input.query,
            results: [
              { title: 'Untrusted lead', url: 'https://example.com/lead', snippet: 'snippet' },
            ],
          });
        }
        return JSON.stringify({ ready: true });
      }),
    });
    const host = new ToolRegistryHost({ dependencies: registry });

    const search = await host.execute({
      toolCallId: 'search-1',
      toolName: 'search_web',
      input: { query: 'Hermes Agent review' },
    });
    const searchOutput = JSON.parse(search.output) as {
      evidenceReceipts: Array<{ sourceId: string; discoveryOnly: boolean }>;
    };
    expect(searchOutput.evidenceReceipts).toEqual([
      expect.objectContaining({ sourceId: expect.any(String), discoveryOnly: true }),
    ]);

    const validation = await host.execute({
      toolCallId: 'validate-1',
      toolName: 'validate_research_evidence',
      input: {
        taskType: 'overview',
        claims: [
          {
            claim: 'A claim backed only by a fabricated URL',
            kind: 'observed',
            sources: [{ url: 'https://fabricated.invalid/source', sourceType: 'primary' }],
          },
        ],
      },
    });
    const validationOutput = JSON.parse(validation.output) as {
      ready: boolean;
      receiptProvenance: string;
      issues: string[];
    };
    expect(validationOutput.ready).toBe(false);
    expect(validationOutput.receiptProvenance).toBe('host');
    expect(validationOutput.issues.join(' ')).toContain('sourceId');
    expect(registry.executeToolCall).toHaveBeenCalledTimes(1);
  });

  it('validates evaluation claims only against successful original-source fetch receipts', async () => {
    const registry = createRegistry({
      executeToolCall: vi.fn(async (toolName, input) => {
        if (toolName !== 'fetch_web_content') return JSON.stringify({ ready: true });
        return JSON.stringify({
          success: true,
          url: input.url,
          status: 200,
          content: `Original evidence from ${String(input.url)}`,
          truncated: false,
        });
      }),
    });
    const host = new ToolRegistryHost({ dependencies: registry });
    const sourceIds: string[] = [];
    for (const [index, url] of [
      'https://project.example/docs',
      'https://reviewer.example/article',
      'https://community.example/thread',
    ].entries()) {
      const fetched = await host.execute({
        toolCallId: `fetch-${index}`,
        toolName: 'fetch_web_content',
        input: { url },
      });
      const output = JSON.parse(fetched.output) as {
        evidenceReceipts: Array<{ sourceId: string; discoveryOnly: boolean }>;
      };
      expect(output.evidenceReceipts[0]).toMatchObject({ discoveryOnly: false });
      sourceIds.push(output.evidenceReceipts[0]!.sourceId);
    }

    const validation = await host.execute({
      toolCallId: 'validate-2',
      toolName: 'validate_research_evidence',
      input: {
        taskType: 'evaluation',
        claims: [
          {
            claim: 'The sources offer materially different assessments.',
            kind: 'source_claim',
            sources: [
              { sourceId: sourceIds[0], sourceType: 'interested_party' },
              { sourceId: sourceIds[1], sourceType: 'independent' },
              { sourceId: sourceIds[2], sourceType: 'community' },
            ],
          },
        ],
      },
    });
    expect(JSON.parse(validation.output)).toMatchObject({
      ready: true,
      receiptProvenance: 'host',
      sourceCount: 3,
      independentSourceGroups: 2,
    });
    expect(registry.executeToolCall).toHaveBeenCalledTimes(3);
  });

  it('does not count sibling subdomains as independent publisher groups', async () => {
    const registry = createRegistry({
      executeToolCall: vi.fn(async (_toolName, input) =>
        JSON.stringify({
          success: true,
          url: input.url,
          status: 200,
          content: `Original evidence from ${String(input.url)}`,
          truncated: false,
        })
      ),
    });
    const host = new ToolRegistryHost({ dependencies: registry });
    const sourceIds: string[] = [];
    for (const [index, url] of [
      'https://project.example/docs',
      'https://report.example.com/article',
      'https://blog.example.com/thread',
    ].entries()) {
      const fetched = await host.execute({
        toolCallId: `subdomain-fetch-${index}`,
        toolName: 'fetch_web_content',
        input: { url },
      });
      sourceIds.push(JSON.parse(fetched.output).evidenceReceipts[0].sourceId as string);
    }

    const validation = await host.execute({
      toolCallId: 'validate-subdomains',
      toolName: 'validate_research_evidence',
      input: {
        taskType: 'evaluation',
        claims: [
          {
            claim: 'The project has a serious security problem.',
            kind: 'source_claim',
            sources: [
              { sourceId: sourceIds[0], sourceType: 'interested_party' },
              { sourceId: sourceIds[1], sourceType: 'independent' },
              { sourceId: sourceIds[2], sourceType: 'community' },
            ],
          },
        ],
      },
    });

    expect(JSON.parse(validation.output)).toMatchObject({
      ready: false,
      receiptProvenance: 'host',
      sourceCount: 3,
      independentSourceGroups: 1,
    });
  });

  it('preserves image parts returned by a run-local tool', async () => {
    const registry = createRegistry({
      listTools: vi.fn(async () => [
        {
          name: 'browser_screenshot',
          description: 'Capture the page',
          inputSchema: {},
          execute: vi.fn(async () => ({
            output: 'Screenshot captured.',
            images: [{ image: 'iVBORw0KGgo=', mediaType: 'image/png' }],
          })),
        },
      ]),
    });
    const host = new ToolRegistryHost({
      dependencies: registry,
      request: { message: 'Take a browser screenshot of the current page.' },
    });
    await host.listTools({ sessionId: 'vision-session' });

    const result = await host.execute({
      toolCallId: 'shot-1',
      toolName: 'browser_screenshot',
      input: {},
    });

    expect(result).toMatchObject({
      output: 'Screenshot captured.',
      isError: false,
      images: [{ image: 'iVBORw0KGgo=', mediaType: 'image/png' }],
    });
  });

  it('rejects direct execution outside an explicit delegated capability allowlist', async () => {
    const registry = createRegistry();
    const result = await new ToolRegistryHost({
      dependencies: registry,
      allowedTools: ['filesystem.read'],
    }).execute({
      toolCallId: 'call-write',
      toolName: 'filesystem.write',
      input: { path: 'x', content: 'x' },
    });

    expect(result).toMatchObject({ isError: true });
    expect(result.output).toContain('not available in this delegated context');
    expect(registry.executeToolCall).not.toHaveBeenCalled();
  });

  it('routes safe reads through the permission policy and records its automatic decision', async () => {
    const registry = createRegistry();
    const result = await new ToolRegistryHost({ dependencies: registry }).execute(call);

    expect(result).toMatchObject({
      output: 'tool output',
      isError: false,
      metadata: {
        risk: risk('safe', 'read', 'Read-only operation.'),
        approval: { approved: true, reason: 'user' },
      },
    });
    expect(registry.requestApprovalDetailed).toHaveBeenCalledWith(
      'active-session',
      call.toolName,
      call.input
    );
    expect(registry.executeToolCall).toHaveBeenCalledWith(
      call.toolName,
      call.input,
      expect.any(Object),
      expect.objectContaining({ runId: 'active-session' })
    );
  });

  it('uses the explicit context session and propagates approval metadata', async () => {
    const registry = createRegistry({
      classifyRisk: vi.fn(() => risk('dangerous', 'write', 'Writes a workspace file.')),
      requestApprovalDetailed: vi.fn(async () => ({ approved: true, reason: 'user' as const })),
    });
    const context: ToolHostContext = { sessionId: 'context-session' };

    const result = await new ToolRegistryHost({ dependencies: registry }).execute(call, context);

    expect(registry.requestApprovalDetailed).toHaveBeenCalledWith(
      'context-session',
      call.toolName,
      call.input
    );
    expect(result.metadata).toEqual({
      risk: risk('dangerous', 'write', 'Writes a workspace file.'),
      approval: { approved: true, reason: 'user' },
    });
    expect(registry.executeToolCall).toHaveBeenCalledWith(
      call.toolName,
      call.input,
      expect.any(Object),
      expect.objectContaining({ runId: 'context-session' })
    );
  });

  it('routes cautious workspace writes through the permission policy approval flow', async () => {
    const registry = createRegistry({
      classifyRisk: vi.fn(() => risk('cautious', 'write', 'Writes a workspace file.')),
      requestApprovalDetailed: vi.fn(async () => ({ approved: true, reason: 'user' as const })),
    });
    const writeCall: ToolHostCall = {
      toolCallId: 'call-write',
      toolName: 'apply_patch',
      input: { input: '*** Begin Patch\n*** End Patch' },
    };

    const result = await new ToolRegistryHost({ dependencies: registry }).execute(writeCall, {
      sessionId: 'write-session',
    });

    expect(registry.requestApprovalDetailed).toHaveBeenCalledWith(
      'write-session',
      writeCall.toolName,
      writeCall.input
    );
    expect(result.metadata).toEqual({
      risk: risk('cautious', 'write', 'Writes a workspace file.'),
      approval: { approved: true, reason: 'user' },
    });
    expect(registry.executeToolCall).toHaveBeenCalledWith(
      writeCall.toolName,
      writeCall.input,
      expect.any(Object),
      expect.objectContaining({ runId: 'write-session' })
    );
  });

  it('falls back to the active session and then default for approvals', async () => {
    const activeRegistry = createRegistry({
      classifyRisk: vi.fn(() => risk('dangerous', 'shell', 'Runs a command.')),
    });
    const defaultRegistry = createRegistry({
      classifyRisk: vi.fn(() => risk('dangerous', 'shell', 'Runs a command.')),
      getActiveSessionId: vi.fn(() => null),
    });

    await new ToolRegistryHost({ dependencies: activeRegistry }).execute(call);
    await new ToolRegistryHost({ dependencies: defaultRegistry }).execute(call);

    expect(activeRegistry.requestApprovalDetailed).toHaveBeenCalledWith(
      'active-session',
      call.toolName,
      call.input
    );
    expect(defaultRegistry.requestApprovalDetailed).toHaveBeenCalledWith(
      'default',
      call.toolName,
      call.input
    );
  });

  it('returns risk and rejection metadata without executing a rejected dangerous call', async () => {
    const registry = createRegistry({
      classifyRisk: vi.fn(() => risk('dangerous', 'destructive', 'Deletes files.')),
      requestApprovalDetailed: vi.fn(async () => ({
        approved: false,
        reason: 'rejected' as const,
      })),
    });

    const result = await new ToolRegistryHost({ dependencies: registry }).execute(call);

    expect(result).toMatchObject({
      output: 'Tool "filesystem.read" was not approved (rejected). It was not executed.',
      isError: true,
      metadata: {
        risk: risk('dangerous', 'destructive', 'Deletes files.'),
        approval: { approved: false, reason: 'rejected' },
      },
    });
    expect(registry.executeToolCall).not.toHaveBeenCalled();
  });

  it('surfaces a command-policy rejection reason instead of presenting it as a user denial', async () => {
    const registry = createRegistry({
      classifyRisk: vi.fn(() => risk('dangerous', 'shell', 'Runs a command.')),
      requestApprovalDetailed: vi.fn(async () => ({
        approved: false,
        reason: 'rejected' as const,
        detail: 'Command "curl" is not in the allowed list',
      })),
    });

    const result = await new ToolRegistryHost({ dependencies: registry }).execute({
      toolCallId: 'blocked-command',
      toolName: 'run_commands',
      input: { commands: ['curl https://example.com'] },
    });

    expect(result).toMatchObject({
      isError: true,
      output:
        'Tool "run_commands" was blocked by command policy: Command "curl" is not in the allowed list. It was not executed.',
      metadata: {
        failure: {
          code: 'policy_denied',
          disposition: 'blocked',
          retryable: false,
        },
      },
    });
    expect(registry.executeToolCall).not.toHaveBeenCalled();
  });

  it('surfaces unavailable capability detail with an actionable recovery hint', async () => {
    const registry = createRegistry({
      requestApprovalDetailed: vi.fn(async () => ({
        approved: false,
        reason: 'rejected' as const,
        outcome: 'unavailable' as const,
        detail: 'The MCP service is not connected.',
        decision: {
          decision: 'unavailable' as const,
          ruleId: 'capability.mcp-connection',
          risk: 'safe' as const,
          reason: 'The MCP service is not connected.',
          decisionSource: 'capability' as const,
          recoverable: true,
          recoveryAction: 'connect-service' as const,
        },
      })),
    });

    const result = await new ToolRegistryHost({ dependencies: registry }).execute({
      toolCallId: 'disconnected-service',
      toolName: 'mcp_calendar_create',
      input: { title: 'Review' },
    });

    expect(result).toMatchObject({
      isError: true,
      output:
        'Tool "mcp_calendar_create" is unavailable: The MCP service is not connected. Connect the required service in Settings, then retry.',
      metadata: {
        failure: {
          code: 'tool_unavailable',
          disposition: 'model_correctable',
          retryable: false,
          message: 'The MCP service is not connected.',
        },
      },
    });
    expect(result.output).not.toContain('blocked by command policy');
    expect(registry.executeToolCall).not.toHaveBeenCalled();
  });

  it('returns a soft cancellation with injected risk metadata before approval or execution', async () => {
    const registry = createRegistry();
    const controller = new AbortController();
    controller.abort();

    const result = await new ToolRegistryHost({ dependencies: registry }).execute(
      { toolCallId: 'call-cancelled', toolName: 'filesystem.write', input: {} },
      { signal: controller.signal }
    );

    expect(result).toMatchObject({
      isError: true,
      metadata: {
        risk: risk('safe', 'read', 'Read-only operation.'),
        failure: {
          code: 'cancelled',
          disposition: 'cancelled',
          retryable: false,
        },
      },
    });
    expect(registry.classifyRisk).toHaveBeenCalledWith('filesystem.write', {});
    expect(registry.requestApprovalDetailed).not.toHaveBeenCalled();
    expect(registry.executeToolCall).not.toHaveBeenCalled();
  });

  it('does not execute when an approved dangerous call is cancelled during approval', async () => {
    const approval = deferred<{ approved: true; reason: 'user' }>();
    const registry = createRegistry({
      classifyRisk: vi.fn(() => risk('dangerous', 'shell', 'Runs a command.')),
      requestApprovalDetailed: vi.fn(() => approval.promise),
    });
    const controller = new AbortController();
    const execution = new ToolRegistryHost({ dependencies: registry }).execute(call, {
      signal: controller.signal,
    });

    expect(registry.requestApprovalDetailed).toHaveBeenCalledOnce();
    controller.abort();
    approval.resolve({ approved: true, reason: 'user' });

    await expect(execution).resolves.toMatchObject({
      output: 'Tool "filesystem.read" was cancelled before execution.',
      isError: true,
      metadata: {
        risk: risk('dangerous', 'shell', 'Runs a command.'),
      },
    });
    expect(registry.executeToolCall).not.toHaveBeenCalled();
  });

  it('returns promptly when aborting a pending approval and never executes its side effect', async () => {
    const approval = deferred<{ approved: true; reason: 'user' }>();
    const registry = createRegistry({
      classifyRisk: vi.fn(() => risk('dangerous', 'write', 'Writes a file.')),
      requestApprovalDetailed: vi.fn(() => approval.promise),
    });
    const controller = new AbortController();
    const execution = new ToolRegistryHost({ dependencies: registry }).execute(call, {
      sessionId: 'cancel-session',
      signal: controller.signal,
    });

    controller.abort();
    await expect(execution).resolves.toMatchObject({ isError: true });
    expect(registry.executeToolCall).not.toHaveBeenCalled();
  });

  it('fails closed with a structured contract error when approval infrastructure fails', async () => {
    const registry = createRegistry({
      requestApprovalDetailed: vi.fn(async () => {
        throw new Error('approval manager unavailable');
      }),
    });

    const result = await new ToolRegistryHost({ dependencies: registry }).execute(call);

    expect(result).toMatchObject({
      isError: true,
      output: expect.stringContaining('approval failed'),
      metadata: {
        failure: {
          code: 'contract_violation',
          disposition: 'fatal',
          retryable: false,
        },
      },
    });
    expect(registry.executeToolCall).not.toHaveBeenCalled();
  });

  it('keeps concurrent run tool closures and approval sessions isolated', async () => {
    const approvals: string[] = [];
    const makeRun = (workspace: string, sessionId: string) => {
      const execute = vi.fn(async () => workspace);
      const registry = createRegistry({
        listTools: vi.fn(async () => [
          {
            name: 'filesystem.write',
            description: workspace,
            inputSchema: {},
            execute,
          },
        ]),
        classifyRisk: vi.fn(() => risk('dangerous', 'write', 'Writes a file.')),
        requestApprovalDetailed: vi.fn(async (seenSession) => {
          approvals.push(seenSession);
          return { approved: true, reason: 'user' as const };
        }),
      });
      return { host: new ToolRegistryHost({ dependencies: registry }), execute, sessionId };
    };
    const runA = makeRun('/workspace/a', 'session-a');
    const runB = makeRun('/workspace/b', 'session-b');
    await Promise.all([
      runA.host.listTools({ cwd: '/workspace/a', sessionId: runA.sessionId }),
      runB.host.listTools({ cwd: '/workspace/b', sessionId: runB.sessionId }),
    ]);

    const [a, b] = await Promise.all([
      runA.host.execute(
        { toolCallId: 'a', toolName: 'filesystem.write', input: {} },
        { cwd: '/workspace/a', sessionId: runA.sessionId }
      ),
      runB.host.execute(
        { toolCallId: 'b', toolName: 'filesystem.write', input: {} },
        { cwd: '/workspace/b', sessionId: runB.sessionId }
      ),
    ]);

    expect(a.output).toBe('/workspace/a');
    expect(b.output).toBe('/workspace/b');
    expect(runA.execute).toHaveBeenCalledOnce();
    expect(runB.execute).toHaveBeenCalledOnce();
    expect(approvals.sort()).toEqual(['session-a', 'session-b']);
  });

  it('does not fall through to a global closure after run-local discovery', async () => {
    const registry = createRegistry({
      listTools: vi.fn(async () => [
        {
          name: 'workspace-a-only',
          description: 'A',
          inputSchema: {},
          execute: vi.fn(async () => 'A'),
        },
      ]),
      executeToolCall: vi.fn(async () => 'GLOBAL-B'),
    });
    const host = new ToolRegistryHost({ dependencies: registry });
    await host.listTools({ sessionId: 'session-a', cwd: '/workspace/a' });

    const result = await host.execute({
      toolCallId: 'cross-run',
      toolName: 'workspace-b-only',
      input: {},
    });

    expect(result).toMatchObject({ isError: true });
    expect(result.output).toContain('not registered for this run');
    expect(registry.executeToolCall).not.toHaveBeenCalled();
  });

  it('normalizes structured success:false results and retries only transient idempotent tools', async () => {
    const execute = vi
      .fn()
      .mockResolvedValueOnce({ success: false, error: 'Network request timed out.' })
      .mockResolvedValueOnce({ success: true, content: 'recovered' });
    const registry = createRegistry({
      sleep: vi.fn(async () => undefined),
      listTools: vi.fn(async () => [
        {
          name: 'fetch_web_content',
          description: 'Fetch a page',
          inputSchema: {},
          timeoutMs: 5_000,
          retryable: true,
          maxRetries: 1,
          execute,
        },
      ]),
    });
    const host = new ToolRegistryHost({ dependencies: registry });
    await host.listTools();

    const result = await host.execute({
      toolCallId: 'recover-network',
      toolName: 'fetch_web_content',
      input: { url: 'https://example.com' },
    });

    expect(result).toMatchObject({
      isError: false,
      metadata: { attempts: 2 },
    });
    expect(result.output).toContain('recovered');
    expect(execute).toHaveBeenCalledTimes(2);
    expect(registry.requestApprovalDetailed).toHaveBeenCalledOnce();
    expect(registry.sleep).toHaveBeenCalledOnce();
  });

  it.each([
    ['HTTP 403', 'authorization', false, 403],
    ['HTTP 408', 'timeout', true, 408],
    ['HTTP 503', 'upstream_unavailable', true, 503],
  ] as const)(
    'uses the canonical failure classification for %s tool results',
    async (error, code, retryable, httpStatus) => {
      const registry = createRegistry({
        listTools: vi.fn(async () => [
          {
            name: 'read_files',
            description: 'Read files',
            inputSchema: {},
            retryable: false,
            execute: vi.fn(async () => ({ success: false, error })),
          },
        ]),
      });
      const host = new ToolRegistryHost({ dependencies: registry });
      await host.listTools();

      const result = await host.execute({
        toolCallId: `failure-${httpStatus}`,
        toolName: 'read_files',
        input: {},
      });

      expect(result).toMatchObject({
        isError: true,
        metadata: {
          failure: {
            code,
            retryable,
            httpStatus,
            origin: 'tool_runtime',
          },
        },
      });
    }
  );

  it('keeps structured failure metadata authoritative over legacy output text', async () => {
    const registry = createRegistry({
      listTools: vi.fn(async () => [
        {
          name: 'read_files',
          description: 'Read files',
          inputSchema: {},
          execute: vi.fn(async () => ({
            output: 'HTTP 408 timed out',
            isError: true,
            metadata: {
              failure: {
                code: 'authorization' as const,
                disposition: 'fatal' as const,
                retryable: false,
                message: 'Access is forbidden for this resource.',
                origin: 'tool_upstream' as const,
                httpStatus: 403,
              },
            },
          })),
        },
      ]),
    });
    const host = new ToolRegistryHost({ dependencies: registry });
    await host.listTools();

    const result = await host.execute({
      toolCallId: 'structured-failure',
      toolName: 'read_files',
      input: {},
    });

    expect(result.metadata?.failure).toMatchObject({
      code: 'authorization',
      retryable: false,
      origin: 'tool_upstream',
      httpStatus: 403,
    });
  });

  it('does not retry effectful command failures and never treats a nonzero exit as success', async () => {
    const execute = vi.fn(async () => [
      {
        command: 'git push',
        status: 'failed',
        exitCode: 1,
        stdout: '',
        stderr: 'remote rejected',
      },
    ]);
    const registry = createRegistry({
      sleep: vi.fn(async () => undefined),
      listTools: vi.fn(async () => [
        {
          name: 'run_commands',
          description: 'Run commands',
          inputSchema: {},
          retryable: false,
          maxRetries: 0,
          execute,
        },
      ]),
    });
    const host = new ToolRegistryHost({ dependencies: registry });
    await host.listTools();

    const result = await host.execute({
      toolCallId: 'failed-command',
      toolName: 'run_commands',
      input: { commands: ['git push'] },
    });

    expect(result).toMatchObject({
      isError: true,
      metadata: {
        attempts: 1,
        failure: {
          code: 'execution_failed',
          disposition: 'model_correctable',
          retryable: false,
        },
      },
    });
    expect(execute).toHaveBeenCalledOnce();
    expect(registry.sleep).not.toHaveBeenCalled();
  });

  it('preserves an unconfirmed command termination as indeterminate and never retries it', async () => {
    const execute = vi.fn(async () => [
      {
        command: 'sleep 10',
        status: 'cancelled',
        exitCode: null,
        stdout: '',
        stderr: 'Command cancelled.',
        executionState: 'termination_unconfirmed',
      },
    ]);
    const registry = createRegistry({
      sleep: vi.fn(async () => undefined),
      listTools: vi.fn(async () => [
        {
          name: 'run_commands',
          description: 'Run commands',
          inputSchema: {},
          retryable: false,
          maxRetries: 0,
          execute,
        },
      ]),
    });
    const host = new ToolRegistryHost({ dependencies: registry });
    await host.listTools();

    const result = await host.execute({
      toolCallId: 'unconfirmed-command-stop',
      toolName: 'run_commands',
      input: { commands: ['sleep 10'] },
    });

    expect(result).toMatchObject({
      isError: true,
      metadata: {
        attempts: 1,
        failure: {
          disposition: 'indeterminate',
          retryable: false,
          executionState: 'termination_unconfirmed',
        },
      },
    });
    expect(execute).toHaveBeenCalledOnce();
    expect(registry.sleep).not.toHaveBeenCalled();
  });

  it('waits for run_commands to report its bounded termination state after parent cancellation', async () => {
    const cancelCommand = vi.fn(() => true);
    const executeCommand = vi.fn(
      async (
        _command: string,
        _cwd: string,
        _env: Record<string, string> | undefined,
        callbacks: { onStart?: (event: { executionId: string }) => void }
      ) => {
        callbacks.onStart?.({ executionId: 'parent-abort-command' });
        return await new Promise<never>(() => undefined);
      }
    );
    const runCommand = buildRunCommandTool('/workspace', {
      commandExecutor: {
        executeCommand,
        cancelCommand,
        deriveCommandReceipts: (parentReceipt) => (parentReceipt ? [parentReceipt] : undefined),
      },
      timeoutMs: 5_000,
      terminationGraceMs: 10,
    });
    const registry = createRegistry({
      listTools: vi.fn(async () => [runCommand]),
    });
    const host = new ToolRegistryHost({ dependencies: registry });
    const controller = new AbortController();
    await host.listTools();

    const pending = host.execute(
      {
        toolCallId: 'parent-abort-run-command',
        toolName: 'run_commands',
        input: { commands: ['sleep 10'] },
      },
      { signal: controller.signal }
    );
    await vi.waitFor(() => expect(executeCommand).toHaveBeenCalledOnce());
    controller.abort();

    await expect(pending).resolves.toMatchObject({
      isError: true,
      metadata: {
        attempts: 1,
        failure: {
          disposition: 'indeterminate',
          retryable: false,
          executionState: 'termination_unconfirmed',
        },
      },
    });
    expect(cancelCommand).toHaveBeenCalledOnce();
  });

  it('marks parent cancellation unconfirmed when a tool ignores AbortSignal past the grace period', async () => {
    vi.useFakeTimers();
    const execute = vi.fn(async () => await new Promise<never>(() => undefined));
    const registry = createRegistry({
      sleep: vi.fn(async () => undefined),
      listTools: vi.fn(async () => [
        {
          name: 'run_commands',
          description: 'Run commands',
          inputSchema: {},
          retryable: false,
          maxRetries: 0,
          execute,
        },
      ]),
    });
    const host = new ToolRegistryHost({ dependencies: registry });
    const controller = new AbortController();
    await host.listTools();

    try {
      const pending = host.execute(
        {
          toolCallId: 'ignored-parent-abort',
          toolName: 'run_commands',
          input: { commands: ['sleep 10'] },
        },
        { signal: controller.signal }
      );
      await vi.waitFor(() => expect(execute).toHaveBeenCalledOnce());
      controller.abort();
      await vi.advanceTimersByTimeAsync(4_001);

      await expect(pending).resolves.toMatchObject({
        isError: true,
        metadata: {
          attempts: 1,
          failure: {
            disposition: 'indeterminate',
            retryable: false,
            executionState: 'termination_unconfirmed',
          },
        },
      });
      expect(execute).toHaveBeenCalledOnce();
      expect(registry.sleep).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('enforces tool timeouts and does not cache failed retrievals', async () => {
    vi.useFakeTimers();
    const execute = vi
      .fn()
      .mockImplementationOnce(() => new Promise(() => undefined))
      .mockResolvedValueOnce({ success: true, content: 'fresh' });
    const registry = createRegistry({
      sleep: vi.fn(async () => undefined),
      listTools: vi.fn(async () => [
        {
          name: 'fetch_web_content',
          description: 'Fetch a page',
          inputSchema: {},
          timeoutMs: 10,
          retryable: false,
          maxRetries: 0,
          execute,
        },
      ]),
    });
    const host = new ToolRegistryHost({ dependencies: registry });
    await host.listTools();
    const firstPromise = host.execute({
      toolCallId: 'timed-out-fetch',
      toolName: 'fetch_web_content',
      input: { url: 'https://example.com/timeout' },
    });
    await vi.advanceTimersByTimeAsync(11);
    const first = await firstPromise;
    const second = await host.execute({
      toolCallId: 'retry-after-timeout',
      toolName: 'fetch_web_content',
      input: { url: 'https://example.com/timeout' },
    });
    vi.useRealTimers();

    expect(first).toMatchObject({
      isError: true,
      metadata: {
        failure: {
          code: 'timeout',
          disposition: 'indeterminate',
          retryable: false,
          origin: 'host_deadline',
          executionState: 'termination_unconfirmed',
        },
      },
    });
    expect(second).toMatchObject({ isError: false });
    expect(execute).toHaveBeenCalledTimes(2);
  });

  it('does not overlap a retry when a timed-out tool ignores AbortSignal', async () => {
    vi.useFakeTimers();
    let finishLateAttempt!: (value: unknown) => void;
    const execute = vi.fn(
      async () =>
        new Promise((resolve) => {
          finishLateAttempt = resolve;
        })
    );
    const registry = createRegistry({
      sleep: vi.fn(async () => undefined),
      listTools: vi.fn(async () => [
        {
          name: 'read_files',
          description: 'Read files',
          inputSchema: {},
          timeoutMs: 10,
          retryable: true,
          maxRetries: 1,
          execute,
        },
      ]),
    });
    const host = new ToolRegistryHost({ dependencies: registry });
    await host.listTools();

    try {
      const pending = host.execute({
        toolCallId: 'ignored-abort',
        toolName: 'read_files',
        input: {},
      });
      await vi.advanceTimersByTimeAsync(25);

      await expect(pending).resolves.toMatchObject({
        isError: true,
        metadata: {
          attempts: 1,
          failure: {
            code: 'timeout',
            disposition: 'indeterminate',
            retryable: false,
            origin: 'host_deadline',
            executionState: 'termination_unconfirmed',
          },
        },
      });
      expect(execute).toHaveBeenCalledOnce();
      expect(registry.sleep).not.toHaveBeenCalled();

      finishLateAttempt({ success: true, content: 'late' });
      await Promise.resolve();
      expect(execute).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });
});
