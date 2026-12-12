import { describe, it, expect, vi } from 'vitest';
import { KernelDelegationHost } from '../../electron/core/adapters/kernel-delegation-host';
import { subagentPermissionBoundaryAuthority } from '../../electron/modules/execution-policy';
import type {
  AgentKernelAdapter,
  AgentKernelRunHandle,
  AgentKernelResult,
  AgentKernelEvent,
} from '../../electron/modules/agent-bridge/kernel/types';

/** Minimal fake kernel adapter: result-only, controllable result + cancel spy. */
function fakeAdapter(opts: {
  id: string;
  result?: Promise<AgentKernelResult>;
  onCancel?: () => void;
  events?: AgentKernelEvent[];
  onStart?: (request: Parameters<AgentKernelAdapter['start']>[0]) => void;
}): AgentKernelAdapter {
  const emptyEvents = (async function* () {
    for (const event of opts.events ?? []) {
      yield event;
    }
  })();
  return {
    id: opts.id,
    displayName: `Fake ${opts.id}`,
    description: 'fake',
    async listCapabilities() {
      return {} as never;
    },
    async start(request): Promise<AgentKernelRunHandle> {
      opts.onStart?.(request);
      return {
        runId: 'r',
        events: emptyEvents,
        result: opts.result ?? Promise.resolve({ status: 'complete', text: 'RESULT' }),
      };
    },
    async sendInput() {},
    async cancel() {
      opts.onCancel?.();
    },
    async dispose() {},
  };
}

describe('KernelDelegationHost (result-only delegation)', () => {
  it('runs an external agent and returns its final text', async () => {
    const host = new KernelDelegationHost(new Map([['cline', fakeAdapter({ id: 'cline' })]]));
    const result = await host.run({ agentId: 'cline', description: 'task', prompt: 'do it' });
    expect(result.status).toBe('completed');
    expect(result.text).toBe('RESULT');
  });

  it('lists configured agents', async () => {
    const host = new KernelDelegationHost(
      new Map([
        ['cline', fakeAdapter({ id: 'cline' })],
        ['oriaCore', fakeAdapter({ id: 'oriaCore' })],
      ])
    );
    const agents = await host.listAgents();
    expect(agents.map((a) => a.id).sort()).toEqual(['cline', 'oriaCore']);
  });

  it('accumulates token usage from the drained event stream', async () => {
    const host = new KernelDelegationHost(
      new Map([
        [
          'cline',
          fakeAdapter({
            id: 'cline',
            events: [
              { type: 'usage', inputTokens: 100, outputTokens: 20 },
              { type: 'usage', inputTokens: 50, outputTokens: 10 },
            ],
          }),
        ],
      ])
    );
    const result = await host.run({ agentId: 'cline', description: 'task', prompt: 'do it' });
    expect(result.status).toBe('completed');
    expect(result.usage).toEqual({ inputTokens: 150, outputTokens: 30 });
  });

  it('omits usage when the sub-agent reported none', async () => {
    const host = new KernelDelegationHost(new Map([['cline', fakeAdapter({ id: 'cline' })]]));
    const result = await host.run({ agentId: 'cline', description: 'task', prompt: 'do it' });
    expect(result.usage).toBeUndefined();
  });

  it('fails clearly for an unknown agent', async () => {
    const host = new KernelDelegationHost(new Map());
    const result = await host.run({ agentId: 'nope', description: '', prompt: '' });
    expect(result.status).toBe('failed');
    expect(result.error).toContain('Unknown delegation agent');
  });

  it('times out and cancels a hung sub-agent', async () => {
    let cancelled = false;
    const host = new KernelDelegationHost(
      new Map([
        [
          'slow',
          fakeAdapter({
            id: 'slow',
            result: new Promise<AgentKernelResult>(() => {}), // never resolves
            onCancel: () => {
              cancelled = true;
            },
          }),
        ],
      ])
    );
    const result = await host.run(
      { agentId: 'slow', description: '', prompt: '' },
      { timeoutMs: 30 }
    );
    expect(result.status).toBe('timeout');
    expect(cancelled).toBe(true);
  });

  it('passes the child identity and least-privilege contract without parent history', async () => {
    subagentPermissionBoundaryAuthority.activateRoot('root-session', 'root-run');
    let started: Parameters<AgentKernelAdapter['start']>[0] | undefined;
    const host = new KernelDelegationHost(
      new Map([
        [
          'native',
          fakeAdapter({
            id: 'native',
            onStart: (request) => {
              started = request;
            },
          }),
        ],
      ])
    );
    const capabilities = Object.freeze({
      workspaceRoot: '/workspace',
      readablePaths: Object.freeze(['/workspace']),
      writablePaths: Object.freeze([]),
      blockedPaths: Object.freeze(['/workspace/.env']),
      allowedTools: Object.freeze(['filesystem.read']),
      permissionBoundary: Object.freeze({
        rootSessionId: 'root-session',
        rootRunId: 'root-run',
        active: true,
        allowedSurfaces: Object.freeze(['file']),
      }),
    });

    await host.run({
      agentId: 'native',
      description: 'focused',
      prompt: 'only this prompt',
      sessionId: 'child-session',
      contextId: 'child-context',
      ownerId: 'owner',
      parentId: 'parent',
      capabilities,
    });

    expect(started?.sessionId).toBe('child-session');
    expect(started?.message).toBe('only this prompt');
    expect(started?.availableTools).toEqual(['filesystem.read']);
    expect(started?.workspaceContract).toMatchObject({
      projectRoot: '/workspace',
      writablePaths: [],
      allowedTools: ['filesystem.read'],
    });
    expect(started?.metadata).toEqual({
      contextId: 'child-context',
      ownerId: 'owner',
      parentId: 'parent',
      permissionBoundary: {
        rootSessionId: 'root-session',
        rootRunId: 'root-run',
        childSessionId: 'child-session',
        childRunId: expect.stringMatching(/^delegate-native-/),
        active: true,
        allowedSurfaces: ['file'],
      },
    });
    expect(started?.renderedContext).toBeUndefined();
    subagentPermissionBoundaryAuthority.revokeRoot('root-session', 'root-run');
  });

  it('removes its parent abort listener after a terminal result', async () => {
    const controller = new AbortController();
    const remove = vi.spyOn(controller.signal, 'removeEventListener');
    const host = new KernelDelegationHost(new Map([['native', fakeAdapter({ id: 'native' })]]));

    await host.run(
      { agentId: 'native', description: 'done', prompt: 'done' },
      { signal: controller.signal }
    );

    expect(remove).toHaveBeenCalledWith('abort', expect.any(Function));
  });
});
