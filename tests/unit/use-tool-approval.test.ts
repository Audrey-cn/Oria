import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type StateSlot<T> = { value: T };
type EffectSlot = {
  dependencies: readonly unknown[] | undefined;
  cleanup: void | (() => void);
};

const reactState = {
  cursor: 0,
  slots: [] as StateSlot<unknown>[],
  effectCursor: 0,
  effects: [] as EffectSlot[],
  reset() {
    for (const effect of this.effects) effect.cleanup?.();
    this.cursor = 0;
    this.effectCursor = 0;
    this.slots = [];
    this.effects = [];
  },
  rerender() {
    this.cursor = 0;
    this.effectCursor = 0;
  },
};

const session = { id: 'A' };
const ipc = {
  approvalRequest: undefined as undefined | ((request: any) => void),
  approvalResolved: undefined as undefined | ((resolution: any) => void),
  resolve: vi.fn(),
  getPending: vi.fn(),
};

vi.mock('react', () => ({
  useState<T>(initial: T | (() => T)) {
    const index = reactState.cursor++;
    const slot = reactState.slots[index] ?? {
      value: typeof initial === 'function' ? (initial as () => T)() : initial,
    };
    reactState.slots[index] = slot;
    return [
      slot.value as T,
      (next: T | ((previous: T) => T)) => {
        slot.value =
          typeof next === 'function' ? (next as (previous: T) => T)(slot.value as T) : next;
      },
    ] as const;
  },
  useEffect(effect: () => void | (() => void), dependencies?: readonly unknown[]) {
    const index = reactState.effectCursor++;
    const previous = reactState.effects[index];
    const unchanged =
      previous !== undefined &&
      dependencies !== undefined &&
      previous.dependencies !== undefined &&
      dependencies.length === previous.dependencies.length &&
      dependencies.every((dependency, dependencyIndex) =>
        Object.is(dependency, previous.dependencies?.[dependencyIndex])
      );
    if (unchanged) return;
    previous?.cleanup?.();
    reactState.effects[index] = { dependencies, cleanup: effect() };
  },
  useCallback<T>(callback: T) {
    return callback;
  },
  useRef<T>(initial: T) {
    const index = reactState.cursor++;
    const slot = reactState.slots[index] ?? { value: { current: initial } };
    reactState.slots[index] = slot;
    return slot.value as { current: T };
  },
}));

vi.mock('@/stores/useChatStore', () => ({
  useChatStore: (selector: (state: { currentSessionId: string }) => unknown) =>
    selector({ currentSessionId: session.id }),
}));

const request = (id: string, sessionId: string, runId = `run-${sessionId}`) => ({
  requestId: `request-${sessionId}-${runId}-${id}`,
  sessionId,
  runId,
  toolCallId: id,
  toolName: 'shell',
  input: { command: `echo ${id}` },
  risk: 'cautious' as const,
  riskReason: 'test',
  action: 'execute',
  targets: [],
  ruleId: 'mode.standard.review',
  decisionSource: 'mode',
});

async function settleInitialHydration(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

describe('useToolApproval', () => {
  beforeEach(() => {
    vi.resetModules();
    reactState.reset();
    session.id = 'A';
    ipc.approvalRequest = undefined;
    ipc.approvalResolved = undefined;
    ipc.resolve.mockReset();
    ipc.getPending.mockReset();
    ipc.getPending.mockResolvedValue([]);
    (globalThis as any).window = {
      electronAPI: {
        tool: {
          onRequestApproval: vi.fn((callback) => {
            ipc.approvalRequest = callback;
            return vi.fn();
          }),
          onApprovalResolved: vi.fn((callback) => {
            ipc.approvalResolved = callback;
            return vi.fn();
          }),
          resolve: ipc.resolve,
          getPending: ipc.getPending,
        },
      },
    };
  });

  afterEach(() => {
    reactState.reset();
    vi.useRealTimers();
  });

  it('keeps independent FIFO queues by session, ignores duplicates, and advances only on a matching resolution', async () => {
    const { useToolApproval } = await import('../../src/modules/chat-shell/hooks/useToolApproval');
    let approval = useToolApproval();
    await settleInitialHydration();

    expect(window.electronAPI.tool.onRequestApproval).toHaveBeenCalledTimes(1);
    expect(ipc.approvalRequest).toBeTypeOf('function');

    ipc.approvalRequest!(request('B1', 'B'));
    reactState.rerender();
    approval = useToolApproval();
    expect(approval.pending).toBeNull();
    expect(approval.pendingOwnerSessionIds).toEqual(['B']);

    ipc.approvalRequest!(request('A1', 'A'));
    ipc.approvalRequest!(request('A2', 'A'));
    ipc.approvalRequest!(request('A1', 'A'));
    reactState.rerender();
    approval = useToolApproval();
    expect(approval.pending?.toolCallId).toBe('A1');
    expect(approval.pendingOwnerSessionIds).toEqual(expect.arrayContaining(['A', 'B']));
    expect(window.electronAPI.tool.onApprovalResolved).toHaveBeenCalledTimes(1);
    expect(ipc.approvalResolved).toBeTypeOf('function');

    ipc.resolve.mockResolvedValue(undefined);
    await approval.resolve('allow-once');
    expect(ipc.resolve).toHaveBeenCalledWith('A1', 'allow-once');
    reactState.rerender();
    approval = useToolApproval();
    expect(approval.pending?.toolCallId).toBe('A1');

    ipc.approvalResolved!({
      sessionId: 'A',
      runId: 'run-A',
      toolCallId: 'not-A1',
      status: 'approved',
      reason: 'another tool call',
    });
    reactState.rerender();
    approval = useToolApproval();
    expect(approval.pending?.toolCallId).toBe('A1');

    ipc.approvalResolved!({
      sessionId: 'A',
      runId: 'run-A',
      toolCallId: 'A1',
      status: 'approved',
      reason: 'approved',
    });
    reactState.rerender();
    approval = useToolApproval();
    expect(approval.pending?.toolCallId).toBe('A2');

    ipc.resolve.mockResolvedValue(undefined);
    await approval.resolve('deny-continue');
    expect(ipc.resolve).toHaveBeenCalledWith('A2', 'deny-continue');
    reactState.rerender();
    approval = useToolApproval();
    expect(approval.pending?.toolCallId).toBe('A2');

    ipc.approvalResolved!({
      sessionId: 'A',
      runId: 'run-A',
      toolCallId: 'A1',
      status: 'rejected',
      reason: 'duplicate resolution',
    });
    reactState.rerender();
    approval = useToolApproval();
    expect(approval.pending?.toolCallId).toBe('A2');

    ipc.approvalResolved!({
      sessionId: 'A',
      runId: 'run-A',
      toolCallId: 'A2',
      status: 'rejected',
      reason: 'rejected',
    });
    reactState.rerender();
    approval = useToolApproval();
    expect(approval.pending).toBeNull();
    expect(approval.pendingOwnerSessionIds).toEqual(['B']);

    session.id = 'B';
    reactState.rerender();
    approval = useToolApproval();
    expect(approval.pending?.toolCallId).toBe('B1');
  });

  it('hydrates approvals that were already pending before the renderer subscribed', async () => {
    ipc.getPending.mockResolvedValue([request('A0', 'A'), request('B0', 'B')]);
    const { useToolApproval } = await import('../../src/modules/chat-shell/hooks/useToolApproval');
    let approval = useToolApproval();

    expect(ipc.getPending).toHaveBeenCalledTimes(1);
    await Promise.resolve();
    await Promise.resolve();
    reactState.rerender();
    approval = useToolApproval();

    expect(approval.pending?.toolCallId).toBe('A0');
    expect(approval.pendingOwnerSessionIds).toEqual(expect.arrayContaining(['A', 'B']));

    ipc.approvalRequest!(request('A0', 'A'));
    ipc.approvalResolved!({
      sessionId: 'A',
      runId: 'run-A',
      toolCallId: 'A0',
      status: 'approved',
      reason: 'user',
    });
    reactState.rerender();
    approval = useToolApproval();
    expect(approval.pending).toBeNull();
  });

  it('does not deduplicate the same raw tool-call id across distinct owners', async () => {
    const { useToolApproval } = await import('../../src/modules/chat-shell/hooks/useToolApproval');
    let approval = useToolApproval();
    await settleInitialHydration();

    ipc.approvalRequest!(request('shared', 'A', 'run-a'));
    ipc.approvalRequest!(request('shared', 'B', 'run-b'));
    reactState.rerender();
    approval = useToolApproval();
    expect(approval.pending).toMatchObject({ sessionId: 'A', runId: 'run-a' });
    expect(approval.pendingOwnerSessionIds).toEqual(expect.arrayContaining(['A', 'B']));

    session.id = 'B';
    reactState.rerender();
    approval = useToolApproval();
    expect(approval.pending).toMatchObject({ sessionId: 'B', runId: 'run-b' });
  });

  it('does not resurrect a resolved approval from an older hydration snapshot', async () => {
    let deliverSnapshot!: (value: ReturnType<typeof request>[]) => void;
    ipc.getPending.mockReturnValue(
      new Promise<ReturnType<typeof request>[]>((resolve) => {
        deliverSnapshot = resolve;
      })
    );
    const { useToolApproval } = await import('../../src/modules/chat-shell/hooks/useToolApproval');
    let approval = useToolApproval();
    const stale = request('A1', 'A', 'run-a');

    ipc.approvalRequest!(stale);
    ipc.approvalResolved!({
      sessionId: 'A',
      runId: 'run-a',
      toolCallId: 'A1',
      status: 'approved',
      reason: 'user',
    });
    deliverSnapshot([stale]);
    await Promise.resolve();
    await Promise.resolve();
    reactState.rerender();
    approval = useToolApproval();

    expect(approval.pending).toBeNull();
  });

  it('retries initial hydration when a newer approval event crosses the snapshot fetch', async () => {
    let deliverOldSnapshot!: (value: ReturnType<typeof request>[]) => void;
    const eventApproval = request('B1', 'B', 'run-b');
    const fetchedApproval = request('C1', 'C', 'run-c');
    ipc.getPending
      .mockImplementationOnce(
        () =>
          new Promise<ReturnType<typeof request>[]>((resolve) => {
            deliverOldSnapshot = resolve;
          })
      )
      .mockResolvedValueOnce([eventApproval, fetchedApproval]);
    const { useToolApproval } = await import('../../src/modules/chat-shell/hooks/useToolApproval');
    let approval = useToolApproval();

    ipc.approvalRequest!(eventApproval);
    deliverOldSnapshot([]);
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    reactState.rerender();
    approval = useToolApproval();

    expect(ipc.getPending).toHaveBeenCalledTimes(2);
    expect(approval.pendingOwnerSessionIds).toEqual(expect.arrayContaining(['B', 'C']));
  });

  it('keeps retrying initial hydration after both immediate snapshots cross newer events', async () => {
    vi.useFakeTimers();
    let deliverFirst!: (value: ReturnType<typeof request>[]) => void;
    let deliverSecond!: (value: ReturnType<typeof request>[]) => void;
    const preexisting = request('A0', 'A', 'run-a');
    const firstEvent = request('B1', 'B', 'run-b');
    const secondEvent = request('C1', 'C', 'run-c');
    ipc.getPending
      .mockImplementationOnce(
        () =>
          new Promise<ReturnType<typeof request>[]>((resolve) => {
            deliverFirst = resolve;
          })
      )
      .mockImplementationOnce(
        () =>
          new Promise<ReturnType<typeof request>[]>((resolve) => {
            deliverSecond = resolve;
          })
      )
      .mockResolvedValueOnce([preexisting, firstEvent, secondEvent]);
    const { useToolApproval } = await import('../../src/modules/chat-shell/hooks/useToolApproval');
    let approval = useToolApproval();

    ipc.approvalRequest!(firstEvent);
    deliverFirst([preexisting]);
    await Promise.resolve();
    await Promise.resolve();
    ipc.approvalRequest!(secondEvent);
    deliverSecond([preexisting, firstEvent]);
    await Promise.resolve();
    await Promise.resolve();

    await vi.advanceTimersByTimeAsync(1_000);
    reactState.rerender();
    approval = useToolApproval();

    expect(ipc.getPending).toHaveBeenCalledTimes(3);
    expect(approval.pending).toMatchObject({ sessionId: 'A', runId: 'run-a', toolCallId: 'A0' });
    expect(approval.pendingOwnerSessionIds).toEqual(expect.arrayContaining(['A', 'B', 'C']));
  });

  it('cancels a scheduled hydration retry when the hook unmounts', async () => {
    vi.useFakeTimers();
    ipc.getPending.mockResolvedValue({ ok: false, error: 'temporarily unavailable' });
    const { useToolApproval } = await import('../../src/modules/chat-shell/hooks/useToolApproval');
    useToolApproval();
    await Promise.resolve();
    await Promise.resolve();
    expect(ipc.getPending).toHaveBeenCalledTimes(1);

    reactState.reset();
    await vi.advanceTimersByTimeAsync(1_000);

    expect(ipc.getPending).toHaveBeenCalledTimes(1);
  });

  it('preserves the head and exposes an approval error when resolution IPC fails', async () => {
    const { useToolApproval } = await import('../../src/modules/chat-shell/hooks/useToolApproval');
    ipc.resolve.mockRejectedValue(new Error('resolution failed'));
    let approval = useToolApproval();
    await settleInitialHydration();
    ipc.approvalRequest!(request('A1', 'A'));
    reactState.rerender();
    approval = useToolApproval();

    await approval.resolve('deny-continue').catch(() => undefined);
    expect(ipc.resolve).toHaveBeenCalledWith('A1', 'deny-continue');
    reactState.rerender();
    approval = useToolApproval();
    expect(approval.pending?.toolCallId).toBe('A1');
    expect((approval as any).approvalError).toBe('resolution failed');

    ipc.approvalResolved!({
      sessionId: 'A',
      runId: 'run-A',
      toolCallId: 'A1',
      status: 'rejected',
      reason: 'rejected',
    });
    reactState.rerender();
    approval = useToolApproval();
    expect(approval.pending).toBeNull();
  });

  it('preserves the head and exposes a fulfilled decision IPC failure', async () => {
    const { useToolApproval } = await import('../../src/modules/chat-shell/hooks/useToolApproval');
    ipc.resolve.mockResolvedValue({ ok: false, error: 'approval is no longer pending' });
    ipc.getPending.mockResolvedValueOnce([]).mockResolvedValueOnce([request('A1', 'A')]);
    let approval = useToolApproval();
    await settleInitialHydration();
    ipc.approvalRequest!(request('A1', 'A'));
    reactState.rerender();
    approval = useToolApproval();

    await approval.resolve('allow-always');
    reactState.rerender();
    approval = useToolApproval();

    expect(approval.pending?.toolCallId).toBe('A1');
    expect(approval.approvalError).toBe('approval is no longer pending');
  });

  it('removes an exact stale modal when a failed resolution is absent from authoritative pending', async () => {
    ipc.getPending.mockResolvedValue([]);
    const { useToolApproval } = await import('../../src/modules/chat-shell/hooks/useToolApproval');
    ipc.resolve.mockResolvedValue({ ok: false, error: 'structured backend failure' });
    let approval = useToolApproval();
    await settleInitialHydration();
    ipc.approvalRequest!(request('A1', 'A', 'run-a'));
    reactState.rerender();
    approval = useToolApproval();

    await approval.resolve('deny-continue');
    reactState.rerender();
    approval = useToolApproval();

    expect(ipc.getPending).toHaveBeenCalledTimes(2);
    expect(approval.pending).toBeNull();
    expect(approval.approvalError).toBeNull();
  });

  it('does not use a reconciliation snapshot crossed by a newer approval event', async () => {
    const { useToolApproval } = await import('../../src/modules/chat-shell/hooks/useToolApproval');
    ipc.resolve.mockResolvedValue({ ok: false, error: 'retry with authoritative state' });
    let approval = useToolApproval();
    await settleInitialHydration();
    ipc.getPending.mockReset();
    let deliverOldSnapshot!: (value: ReturnType<typeof request>[]) => void;
    const current = request('A1', 'A', 'run-a');
    const newer = request('B1', 'B', 'run-b');
    ipc.getPending
      .mockImplementationOnce(
        () =>
          new Promise<ReturnType<typeof request>[]>((resolve) => {
            deliverOldSnapshot = resolve;
          })
      )
      .mockResolvedValueOnce([current, newer]);
    ipc.approvalRequest!(current);
    reactState.rerender();
    approval = useToolApproval();

    const resolving = approval.resolve('deny-continue');
    await Promise.resolve();
    ipc.approvalRequest!(newer);
    deliverOldSnapshot([]);
    await resolving;
    reactState.rerender();
    approval = useToolApproval();

    expect(ipc.getPending).toHaveBeenCalledTimes(2);
    expect(approval.pending).toMatchObject({ sessionId: 'A', runId: 'run-a' });
    expect(approval.approvalError).toBe('retry with authoritative state');
    expect(approval.pendingOwnerSessionIds).toEqual(expect.arrayContaining(['A', 'B']));
  });

  it('scopes decision errors to the exact owner and retains them across unrelated resolutions', async () => {
    const { useToolApproval } = await import('../../src/modules/chat-shell/hooks/useToolApproval');
    ipc.resolve.mockResolvedValue({ ok: false, error: 'A resolution failed' });
    ipc.getPending.mockResolvedValueOnce([]).mockResolvedValueOnce([request('A1', 'A')]);
    let approval = useToolApproval();
    await settleInitialHydration();
    ipc.approvalRequest!(request('A1', 'A'));
    reactState.rerender();
    approval = useToolApproval();
    await approval.resolve('deny-stop');
    reactState.rerender();
    approval = useToolApproval();
    expect(approval.approvalError).toBe('A resolution failed');

    ipc.approvalRequest!(request('B1', 'B'));
    session.id = 'B';
    reactState.rerender();
    approval = useToolApproval();
    expect(approval.pending?.toolCallId).toBe('B1');
    expect(approval.approvalError).toBeNull();

    ipc.approvalResolved!({
      sessionId: 'B',
      runId: 'run-B',
      toolCallId: 'unknown',
      status: 'rejected',
      reason: 'rejected',
    });
    session.id = 'A';
    reactState.rerender();
    approval = useToolApproval();
    expect(approval.pending?.toolCallId).toBe('A1');
    expect(approval.approvalError).toBe('A resolution failed');
  });

  it('exposes decision progress and ignores duplicate submissions for the same approval', async () => {
    const { useToolApproval } = await import('../../src/modules/chat-shell/hooks/useToolApproval');
    let resolveDecision: (() => void) | undefined;
    ipc.resolve.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          resolveDecision = resolve;
        })
    );
    let approval = useToolApproval();
    await settleInitialHydration();
    ipc.approvalRequest!(request('A1', 'A'));
    reactState.rerender();
    approval = useToolApproval();

    const first = approval.resolve('allow-session');
    const duplicate = approval.resolve('deny-stop');
    expect(ipc.resolve).toHaveBeenCalledTimes(1);
    reactState.rerender();
    approval = useToolApproval();
    expect((approval as any).approvalBusy).toBe(true);

    resolveDecision?.();
    await Promise.all([first, duplicate]);
    reactState.rerender();
    approval = useToolApproval();
    expect((approval as any).approvalBusy).toBe(false);
  });
});
