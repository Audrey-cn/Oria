import { describe, expect, it, vi } from 'vitest';
import type { DelegationHost, DelegationRequest, DelegationResult } from '../ports/delegation';
import {
  BoundedDelegationCoordinator,
  CapabilityScopedDelegationHost,
  createBoundedDelegationTool,
  createDelegationCapabilitySnapshot,
  type DelegationBatchRequest,
} from './batch-coordinator';

const parentCapabilities = {
  workspaceRoot: '/workspace',
  readablePaths: ['/workspace'],
  writablePaths: ['/workspace'],
  blockedPaths: ['/workspace/.env'],
  allowedTools: ['filesystem.read', 'filesystem.write', 'shell.run', 'browser_open'],
} as const;

function batch(
  requests: DelegationBatchRequest['requests'],
  maxConcurrency = 2
): DelegationBatchRequest {
  return {
    ownerId: 'owner-1',
    parentId: 'parent-1',
    parentCapabilities,
    capabilities: {
      workspaceRoot: '/workspace',
      readablePaths: ['/workspace'],
      writablePaths: [],
      blockedPaths: ['/workspace/.env'],
      allowedTools: ['filesystem.read'],
    },
    maxConcurrency,
    requests,
  };
}

function request(id: string): DelegationBatchRequest['requests'][number] {
  return { id, agentId: 'native', description: id, prompt: `focused:${id}` };
}

describe('BoundedDelegationCoordinator', () => {
  it('runs four requests with peak concurrency exactly two', async () => {
    let active = 0;
    let peak = 0;
    const releases: Array<() => void> = [];
    const host: DelegationHost = {
      async listAgents() {
        return [];
      },
      run: vi.fn(async () => {
        active += 1;
        peak = Math.max(peak, active);
        await new Promise<void>((resolve) => releases.push(resolve));
        active -= 1;
        return { status: 'completed', text: 'ok' };
      }),
    };
    const running = new BoundedDelegationCoordinator(host).runBatch(
      batch(['a', 'b', 'c', 'd'].map(request))
    );

    await vi.waitFor(() => expect(releases).toHaveLength(2));
    releases.shift()?.();
    releases.shift()?.();
    await vi.waitFor(() => expect(releases).toHaveLength(2));
    releases.shift()?.();
    releases.shift()?.();

    await running;
    expect(peak).toBe(2);
  });

  it('records coordinator-owned child execution windows for overlap evidence', async () => {
    const releases: Array<() => void> = [];
    const times = [100, 110, 300, 320];
    const host: DelegationHost = {
      async listAgents() {
        return [];
      },
      async run() {
        await new Promise<void>((resolve) => releases.push(resolve));
        return { status: 'completed', text: 'ok' };
      },
    };
    const running = new BoundedDelegationCoordinator(host, {
      now: () => times.shift() ?? 999,
    }).runBatch(batch([request('a'), request('b')]));
    await vi.waitFor(() => expect(releases).toHaveLength(2));
    releases.shift()?.();
    await vi.waitFor(() => expect(times).toHaveLength(1));
    releases.shift()?.();

    const result = await running;
    expect(
      result.results.map(({ startedAtMs, endedAtMs }) => ({ startedAtMs, endedAtMs }))
    ).toEqual([
      { startedAtMs: 100, endedAtMs: 300 },
      { startedAtMs: 110, endedAtMs: 320 },
    ]);
  });

  it('returns request order when completion order differs', async () => {
    const resolvers = new Map<string, (result: DelegationResult) => void>();
    const host: DelegationHost = {
      async listAgents() {
        return [];
      },
      run: vi.fn(
        (child) =>
          new Promise((resolve) => {
            resolvers.set(child.description, resolve);
          })
      ),
    };
    const running = new BoundedDelegationCoordinator(host).runBatch(
      batch(['a', 'b', 'c'].map(request), 3)
    );
    await vi.waitFor(() => expect(resolvers.size).toBe(3));
    resolvers.get('c')?.({ status: 'completed', text: 'C' });
    resolvers.get('a')?.({ status: 'completed', text: 'A' });
    resolvers.get('b')?.({ status: 'completed', text: 'B' });

    const result = await running;
    expect(result.results.map((item) => item.requestId)).toEqual(['a', 'b', 'c']);
    expect(result.results.map((item) => item.text)).toEqual(['A', 'B', 'C']);
  });

  it('returns partial for one failed child without cancelling successful siblings', async () => {
    const host: DelegationHost = {
      async listAgents() {
        return [];
      },
      async run(child) {
        return child.description === 'b'
          ? { status: 'failed', text: '', error: 'boom' }
          : { status: 'completed', text: child.description.toUpperCase() };
      },
    };

    const result = await new BoundedDelegationCoordinator(host).runBatch(
      batch(['a', 'b', 'c'].map(request), 2)
    );
    expect(result.status).toBe('partial');
    expect(result.results.map((item) => item.status)).toEqual(['completed', 'failed', 'completed']);
  });

  it('uses distinct child identities and sends no parent transcript', async () => {
    const seen: DelegationRequest[] = [];
    const host: DelegationHost = {
      async listAgents() {
        return [];
      },
      async run(child) {
        seen.push(child);
        return { status: 'completed', text: 'ok' };
      },
    };
    await new BoundedDelegationCoordinator(host, {
      createId: (() => {
        let id = 0;
        return () => `child-${++id}`;
      })(),
    }).runBatch(batch([request('a'), request('b')]));

    expect(seen.map((item) => item.sessionId)).toEqual(['child-1', 'child-2']);
    expect(seen.map((item) => item.contextId)).toEqual(['child-1', 'child-2']);
    expect(seen.map((item) => item.prompt)).toEqual(['focused:a', 'focused:b']);
    expect(seen.every((item) => !('messages' in item) && !('transcript' in item))).toBe(true);
    expect(seen.every((item) => Object.isFrozen(item.capabilities))).toBe(true);
  });

  it('denies omitted write, shell, and browser tools at discovery and execution', async () => {
    const executed: string[] = [];
    const host = new CapabilityScopedDelegationHost(
      {
        async listAgents() {
          return [];
        },
        async run() {
          executed.push('run');
          return { status: 'completed', text: 'ok' };
        },
      },
      {
        async listTools() {
          return ['filesystem.read', 'filesystem.write', 'shell.run', 'browser_open'];
        },
        async executeTool(toolName) {
          executed.push(toolName);
          return toolName;
        },
      }
    );
    const snapshot = batch([request('a')]).capabilities;

    await expect(host.listTools(snapshot)).resolves.toEqual(['filesystem.read']);
    await expect(host.executeTool('filesystem.write', {}, snapshot)).rejects.toThrow(/not allowed/);
    await expect(host.executeTool('shell.run', {}, snapshot)).rejects.toThrow(/not allowed/);
    await expect(host.executeTool('browser_open', {}, snapshot)).rejects.toThrow(/not allowed/);
    expect(executed).toEqual([]);
  });

  it('parent cancellation aborts running work, prevents queued starts, and ignores late success', async () => {
    const started: string[] = [];
    const aborted: string[] = [];
    const late: Array<(value: DelegationResult) => void> = [];
    const host: DelegationHost = {
      async listAgents() {
        return [];
      },
      run: vi.fn(
        (child, options) =>
          new Promise((resolve) => {
            started.push(child.description);
            late.push(resolve);
            options?.signal?.addEventListener('abort', () => aborted.push(child.description), {
              once: true,
            });
          })
      ),
    };
    const controller = new AbortController();
    const running = new BoundedDelegationCoordinator(host).runBatch(
      batch(['a', 'b', 'c', 'd'].map(request), 2),
      { signal: controller.signal }
    );
    await vi.waitFor(() => expect(started).toEqual(['a', 'b']));
    controller.abort();

    const result = await running;
    late.forEach((resolve) => resolve({ status: 'completed', text: 'too late' }));
    await Promise.resolve();

    expect(aborted).toEqual(['a', 'b']);
    expect(started).toEqual(['a', 'b']);
    expect(result.status).toBe('cancelled');
    expect(result.results.every((item) => item.status === 'cancelled')).toBe(true);
    expect(result.results.every((item) => item.text === '')).toBe(true);
  });

  it('model-visible batch action uses the owned coordinator and returns terminal results only', async () => {
    const seen: DelegationRequest[] = [];
    const host: DelegationHost = {
      async listAgents() {
        return [{ id: 'native', displayName: 'Native' }];
      },
      async run(child) {
        seen.push(child);
        return {
          status: 'completed',
          text: `done:${child.prompt}`,
          usage: { inputTokens: 4, outputTokens: 2 },
        };
      },
    };
    const tool = createBoundedDelegationTool({
      host,
      parentCapabilities,
      defaultAgentId: 'native',
    });

    const raw = await tool.execute(
      {
        requests: [
          { id: 'one', description: 'one', prompt: 'focused one' },
          { id: 'two', description: 'two', prompt: 'focused two' },
        ],
        allowedTools: ['filesystem.read'],
        maxConcurrency: 2,
      },
      {
        agentId: 'parent-agent',
        sessionId: 'parent-session',
        iteration: 1,
      }
    );
    const result = JSON.parse(String(raw)) as Record<string, unknown>;

    expect(tool.name).toBe('delegate_batch');
    expect(seen).toHaveLength(2);
    expect(result).toEqual({
      status: 'completed',
      results: [
        {
          requestId: 'one',
          status: 'completed',
          text: 'done:focused one',
          usage: { inputTokens: 4, outputTokens: 2 },
          executionWindow: {
            startedAtMs: expect.any(Number),
            endedAtMs: expect.any(Number),
          },
        },
        {
          requestId: 'two',
          status: 'completed',
          text: 'done:focused two',
          usage: { inputTokens: 4, outputTokens: 2 },
          executionWindow: {
            startedAtMs: expect.any(Number),
            endedAtMs: expect.any(Number),
          },
        },
      ],
    });
    expect(JSON.stringify(result)).not.toContain('event');
    expect(JSON.stringify(result)).not.toContain('sessionId');
  });

  it('allows normalized child path containment and rejects traversal escapes', () => {
    const parent = {
      workspaceRoot: '/workspace',
      readablePaths: ['/workspace'],
      writablePaths: ['/workspace'],
      blockedPaths: ['/workspace/.git', '/workspace/.env'],
      allowedTools: ['filesystem.read'],
    };

    expect(
      createDelegationCapabilitySnapshot(parent, {
        workspaceRoot: '/workspace/src/../src',
        readablePaths: ['/workspace/src'],
        writablePaths: ['/workspace/src/generated'],
        blockedPaths: ['/workspace'],
        allowedTools: ['filesystem.read'],
      })
    ).toMatchObject({ workspaceRoot: '/workspace/src' });
    expect(() =>
      createDelegationCapabilitySnapshot(parent, {
        workspaceRoot: '/workspace/src',
        readablePaths: ['/workspace/src/../../outside'],
        writablePaths: [],
        blockedPaths: parent.blockedPaths,
        allowedTools: ['filesystem.read'],
      })
    ).toThrow(/readable path/);
  });

  it('applies the same containment rules to Windows workspace paths', () => {
    const parent = {
      workspaceRoot: 'C:\\workspace',
      readablePaths: ['C:\\workspace'],
      writablePaths: ['C:\\workspace'],
      blockedPaths: ['C:\\workspace\\.git'],
      allowedTools: ['filesystem.read'],
    };
    expect(
      createDelegationCapabilitySnapshot(parent, {
        workspaceRoot: 'C:\\workspace\\src',
        readablePaths: ['C:\\workspace\\src'],
        writablePaths: [],
        blockedPaths: parent.blockedPaths,
        allowedTools: ['filesystem.read'],
      }).workspaceRoot
    ).toBe('C:\\workspace\\src');
    expect(() =>
      createDelegationCapabilitySnapshot(parent, {
        workspaceRoot: 'C:\\workspace-escape',
        readablePaths: ['C:\\workspace-escape'],
        writablePaths: [],
        blockedPaths: parent.blockedPaths,
        allowedTools: ['filesystem.read'],
      })
    ).toThrow(/workspace root/);
  });

  it('keeps a child permission boundary inside the exact active root run', () => {
    const parent = {
      ...parentCapabilities,
      permissionBoundary: {
        rootSessionId: 'root-session',
        rootRunId: 'root-run',
        active: true,
        allowedSurfaces: ['file', 'network'],
      },
    } as const;

    expect(
      createDelegationCapabilitySnapshot(parent, {
        ...parentCapabilities,
        allowedTools: ['filesystem.read'],
        permissionBoundary: {
          ...parent.permissionBoundary,
          allowedSurfaces: ['file'],
        },
      })
    ).toMatchObject({
      permissionBoundary: {
        rootSessionId: 'root-session',
        rootRunId: 'root-run',
        active: true,
        allowedSurfaces: ['file'],
      },
    });
    expect(() =>
      createDelegationCapabilitySnapshot(parent, {
        ...parentCapabilities,
        allowedTools: ['filesystem.read'],
        permissionBoundary: {
          ...parent.permissionBoundary,
          rootRunId: 'other-run',
          allowedSurfaces: ['desktop'],
        },
      })
    ).toThrow(/root run|surface/i);
  });

  it('rejects delegation wildcard capabilities including delegate_* and delegate.*', async () => {
    const host: DelegationHost = {
      async listAgents() {
        return [];
      },
      async run() {
        return { status: 'completed', text: '' };
      },
    };
    const tool = createBoundedDelegationTool({
      host,
      parentCapabilities: {
        ...parentCapabilities,
        allowedTools: [...parentCapabilities.allowedTools, 'delegate_*', 'delegate.*'],
      },
      defaultAgentId: 'native',
    });
    const context = { agentId: 'parent', sessionId: 'session', iteration: 1 };
    const input = { requests: [request('a')], maxConcurrency: 1 };

    await expect(tool.execute({ ...input, allowedTools: ['delegate_*'] }, context)).rejects.toThrow(
      /cannot inherit/
    );
    await expect(tool.execute({ ...input, allowedTools: ['delegate.*'] }, context)).rejects.toThrow(
      /cannot inherit/
    );
  });
});
