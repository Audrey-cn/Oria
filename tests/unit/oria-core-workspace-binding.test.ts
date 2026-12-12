import { describe, expect, it, vi } from 'vitest';

interface BindingQueue {
  schedule(sessionId: string, cwd: string | null): Promise<void>;
}

type BindingQueueConstructor = new (ports: {
  activateWorkspace(sessionId: string): Promise<{ ok: true; cwd: string }>;
  activeSessionId(): string | null;
  activeCwd(): string | null;
  setBoundSessionId(sessionId: string | null): void;
  setBindingError(sessionId: string, message: string | null): void;
}) => BindingQueue;

async function bindingQueueConstructor() {
  const module =
    (await import('../../src/modules/oria-shell/hooks/useOriaCoreDesktopSurface')) as unknown as {
      OriaCoreWorkspaceBindingQueue: BindingQueueConstructor;
    };
  return module.OriaCoreWorkspaceBindingQueue;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (cause: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

describe('Hermes workspace binding authority', () => {
  it('provides a serialized single-owner workspace binding queue', async () => {
    const module =
      (await import('../../src/modules/oria-shell/hooks/useOriaCoreDesktopSurface')) as
        Record<string, unknown> | undefined;

    expect(module?.OriaCoreWorkspaceBindingQueue).toBeTypeOf('function');
  });

  it('clears a prior binding immediately and serializes A then B without rebinding stale A', async () => {
    const Queue = await bindingQueueConstructor();
    const slowA = deferred<{ ok: true; cwd: string }>();
    let activeSessionId: string | null = 'A';
    let activeCwd: string | null = '/workspace-a';
    const calls: string[] = [];
    const bound: Array<string | null> = [];
    const queue = new Queue({
      activateWorkspace: vi.fn(async (sessionId) => {
        calls.push(sessionId);
        if (sessionId === 'A') return slowA.promise;
        return { ok: true, cwd: '/workspace-b' };
      }),
      activeSessionId: () => activeSessionId,
      activeCwd: () => activeCwd,
      setBoundSessionId: (sessionId) => bound.push(sessionId),
      setBindingError: vi.fn(),
    });

    const activationA = queue.schedule('A', '/workspace-a');
    await vi.waitFor(() => expect(calls).toEqual(['A']));
    activeSessionId = 'B';
    activeCwd = '/workspace-b';
    const activationB = queue.schedule('B', '/workspace-b');

    expect(bound.at(-1)).toBeNull();
    expect(calls).toEqual(['A']);
    slowA.resolve({ ok: true, cwd: '/workspace-a' });
    await Promise.all([activationA, activationB]);

    expect(calls).toEqual(['A', 'B']);
    expect(bound.filter(Boolean)).toEqual(['B']);
  });

  it('recovers its serialized chain after a failed binding and binds the next owner', async () => {
    const Queue = await bindingQueueConstructor();
    let activeSessionId: string | null = 'A';
    let activeCwd: string | null = '/workspace-a';
    const bound: Array<string | null> = [];
    const errors: Array<[string, string | null]> = [];
    const queue = new Queue({
      activateWorkspace: vi.fn(async (sessionId) => {
        if (sessionId === 'A') throw new Error('owner mismatch');
        return { ok: true, cwd: '/workspace-c' };
      }),
      activeSessionId: () => activeSessionId,
      activeCwd: () => activeCwd,
      setBoundSessionId: (sessionId) => bound.push(sessionId),
      setBindingError: (sessionId, message) => errors.push([sessionId, message]),
    });

    await expect(queue.schedule('A', '/workspace-a')).resolves.toBeUndefined();
    activeSessionId = 'C';
    activeCwd = '/workspace-c';
    await expect(queue.schedule('C', '/workspace-c')).resolves.toBeUndefined();

    expect(errors).toContainEqual(['A', 'owner mismatch']);
    expect(errors.at(-1)).toEqual(['C', null]);
    expect(bound.at(-1)).toBe('C');
  });

  it('keeps a projectless session intentionally unbound without activating a workspace', async () => {
    const Queue = await bindingQueueConstructor();
    const activateWorkspace = vi.fn(async () => ({ ok: true as const, cwd: process.cwd() }));
    const bound: Array<string | null> = [];
    const errors: Array<[string, string | null]> = [];
    const queue = new Queue({
      activateWorkspace,
      activeSessionId: () => 'projectless',
      activeCwd: () => null,
      setBoundSessionId: (sessionId) => bound.push(sessionId),
      setBindingError: (sessionId, message) => errors.push([sessionId, message]),
    });

    await queue.schedule('projectless', null);

    expect(activateWorkspace).not.toHaveBeenCalled();
    expect(bound.at(-1)).toBeNull();
    expect(errors).toContainEqual(['projectless', null]);
  });

  it('rejects a successful activation whose returned cwd is not the current active cwd', async () => {
    const Queue = await bindingQueueConstructor();
    const bound: Array<string | null> = [];
    const errors: Array<[string, string | null]> = [];
    const queue = new Queue({
      activateWorkspace: vi.fn(async () => ({ ok: true, cwd: '/wrong-root' })),
      activeSessionId: () => 'A',
      activeCwd: () => '/workspace-a',
      setBoundSessionId: (sessionId) => bound.push(sessionId),
      setBindingError: (sessionId, message) => errors.push([sessionId, message]),
    });

    await queue.schedule('A', '/workspace-a');

    expect(bound).not.toContain('A');
    expect(errors.at(-1)?.[0]).toBe('A');
    expect(errors.at(-1)?.[1]).toContain('/wrong-root');
  });
});
