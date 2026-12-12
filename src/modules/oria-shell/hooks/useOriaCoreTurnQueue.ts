import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';

import {
  isOriaCoreLifecycleErrorKind,
  mapOriaCoreComposerError,
} from '../../../shared/lib/oria-core/composer-errors';
import type {
  OriaCoreHostEventView,
  OriaCoreTurnControlReceiptView,
  OriaCoreTurnQueuePendingAction,
  OriaCoreTurnQueueResultView,
  OriaCoreTurnQueueSnapshotView,
} from '../model/types';

export interface OriaCoreTurnQueueTarget {
  sessionId: string;
  profile: string | null;
}

export interface OriaCoreTurnQueueSnapshotEntry {
  target: OriaCoreTurnQueueTarget;
  snapshot: OriaCoreTurnQueueSnapshotView;
}

interface OriaCoreTurnQueueRevisionInput {
  sessionId: string;
  expectedRevision: number;
}

interface OriaCoreTurnQueueItemInput extends OriaCoreTurnQueueRevisionInput {
  queueItemId: string;
}

export interface OriaCoreTurnQueueAuthorityPorts {
  listTurnQueue(sessionId: string): Promise<OriaCoreTurnQueueResultView>;
  enqueueTurn(
    input: OriaCoreTurnQueueRevisionInput & {
      text: string;
      idempotencyKey: string;
      dispatchWhenIdle?: boolean;
    }
  ): Promise<OriaCoreTurnQueueResultView>;
  editQueuedTurn(
    input: OriaCoreTurnQueueItemInput & { text: string }
  ): Promise<OriaCoreTurnQueueResultView>;
  moveQueuedTurn(
    input: OriaCoreTurnQueueItemInput & { direction: 'up' | 'down' }
  ): Promise<OriaCoreTurnQueueResultView>;
  removeQueuedTurn(input: OriaCoreTurnQueueItemInput): Promise<OriaCoreTurnQueueResultView>;
  sendQueuedTurnNow(input: OriaCoreTurnQueueItemInput): Promise<OriaCoreTurnQueueResultView>;
  resumeTurnQueue(input: OriaCoreTurnQueueRevisionInput): Promise<OriaCoreTurnQueueResultView>;
  createIdempotencyKey(): string;
  reportError(message: string | null): void;
}

type SnapshotListener = (
  target: OriaCoreTurnQueueTarget,
  snapshot: OriaCoreTurnQueueSnapshotView
) => void;
type TargetGuard = () => boolean;

const TARGET_IS_CURRENT: TargetGuard = () => true;

function targetKey(target: OriaCoreTurnQueueTarget): string {
  return JSON.stringify([target.profile ?? 'default', target.sessionId]);
}

function sameProfile(left: string | null, right: string | null): boolean {
  return (left ?? 'default') === (right ?? 'default');
}

export function matchOriaCoreTurnQueueEventTarget(
  targets: readonly OriaCoreTurnQueueTarget[],
  event: OriaCoreHostEventView
): OriaCoreTurnQueueTarget | null {
  if (event.type !== 'session.queue.updated' || !event.session_id) return null;
  // Task 4 strictly validates this payload before it crosses contextBridge. Matching
  // narrows that single public contract; it does not introduce another parser.
  const queue = event.payload as OriaCoreTurnQueueSnapshotView;
  return (
    targets.find(
      (target) =>
        target.sessionId === event.session_id && sameProfile(target.profile, queue.profile)
    ) ?? null
  );
}

export function selectOriaCoreTurnQueueTargets(
  activeSessionId: string | null,
  queueOwner: OriaCoreTurnQueueTarget | null,
  provisionalSessionId: string | null,
  navigationTargets: readonly OriaCoreTurnQueueTarget[]
): {
  activeTarget: OriaCoreTurnQueueTarget | null;
  navigationTargets: readonly OriaCoreTurnQueueTarget[];
} {
  const activeTarget = queueOwner?.sessionId === activeSessionId ? queueOwner : null;
  const eligibleNavigationTargets = navigationTargets.filter(
    (candidate) =>
      (candidate.sessionId !== provisionalSessionId ||
        candidate.sessionId === activeTarget?.sessionId) &&
      (activeTarget !== null || candidate.sessionId !== activeSessionId)
  );
  return {
    activeTarget,
    navigationTargets: eligibleNavigationTargets,
  };
}

export function projectOriaCoreTurnQueueNavigationTargets(
  sessions: readonly OriaCoreTurnQueueTarget[]
): OriaCoreTurnQueueTarget[] {
  return sessions.map((session) => ({ sessionId: session.sessionId, profile: session.profile }));
}

export function projectAuthoritativeOriaCoreTurnQueueNavigationTargets(
  sessionsAreAuthoritative: boolean,
  sessions: readonly OriaCoreTurnQueueTarget[]
): OriaCoreTurnQueueTarget[] {
  return sessionsAreAuthoritative ? projectOriaCoreTurnQueueNavigationTargets(sessions) : [];
}

function messageFrom(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

export function acceptedOriaCoreTurnControl(
  receipt: OriaCoreTurnControlReceiptView | void,
  reportError: (message: string) => void
): boolean {
  if (receipt?.accepted) return true;
  if (receipt) reportError(receipt.reason);
  return false;
}

export class OriaCoreTurnQueueAuthority {
  private readonly snapshots = new Map<string, OriaCoreTurnQueueSnapshotEntry>();
  private readonly generations = new Map<string, number>();

  constructor(
    private readonly ports: OriaCoreTurnQueueAuthorityPorts,
    private readonly onSnapshot: SnapshotListener = () => undefined
  ) {}

  getSnapshot(target: OriaCoreTurnQueueTarget): OriaCoreTurnQueueSnapshotView | null {
    return this.snapshots.get(targetKey(target))?.snapshot ?? null;
  }

  getSnapshots(): OriaCoreTurnQueueSnapshotEntry[] {
    return [...this.snapshots.values()];
  }

  invalidate(target: OriaCoreTurnQueueTarget): void {
    this.begin(target);
  }

  adoptSnapshot(target: OriaCoreTurnQueueTarget, snapshot: OriaCoreTurnQueueSnapshotView): boolean {
    if (!sameProfile(snapshot.profile, target.profile)) return false;
    this.commit(target, snapshot);
    return true;
  }

  async refresh(
    target: OriaCoreTurnQueueTarget,
    isTargetCurrent: TargetGuard = TARGET_IS_CURRENT,
    options: { background?: boolean } = {}
  ): Promise<boolean> {
    const generation = this.begin(target);
    try {
      const result = await this.ports.listTurnQueue(target.sessionId);
      return this.consumeRefresh(target, generation, result, isTargetCurrent);
    } catch (cause) {
      if (this.isCurrent(target, generation) && isTargetCurrent()) {
        // Background reads fail benignly while Oria Core starts/stops — those
        // lifecycle failures must not surface as red conversation errors.
        // Genuine failures (e.g. a ready-state queue read) still report.
        const view = mapOriaCoreComposerError(cause);
        if (!(
          options.background &&
          (isOriaCoreLifecycleErrorKind(view.kind) ||
            view.kind === 'requestTimeout' ||
            view.messageKey === 'oriaCore.composer.error.sessionUnavailable')
        )) {
          this.ports.reportError(messageFrom(cause));
        }
      }
      return false;
    }
  }

  async enqueue(
    target: OriaCoreTurnQueueTarget,
    text: string,
    dispatchWhenIdle = false
  ): Promise<boolean> {
    return this.mutate(target, (expectedRevision) =>
      this.ports.enqueueTurn({
        sessionId: target.sessionId,
        expectedRevision,
        text,
        idempotencyKey: this.ports.createIdempotencyKey(),
        ...(dispatchWhenIdle ? { dispatchWhenIdle } : {}),
      })
    );
  }

  async edit(target: OriaCoreTurnQueueTarget, queueItemId: string, text: string): Promise<boolean> {
    return this.mutate(target, (expectedRevision) =>
      this.ports.editQueuedTurn({
        sessionId: target.sessionId,
        queueItemId,
        expectedRevision,
        text,
      })
    );
  }

  async move(
    target: OriaCoreTurnQueueTarget,
    queueItemId: string,
    direction: 'up' | 'down'
  ): Promise<boolean> {
    return this.mutate(target, (expectedRevision) =>
      this.ports.moveQueuedTurn({
        sessionId: target.sessionId,
        queueItemId,
        expectedRevision,
        direction,
      })
    );
  }

  /**
   * Reorder queued turns by applying a minimal sequence of adjacent swaps
   * to transform the current order into `orderedIds`.
   * Each swap goes through the backend API (moveQueuedTurn) so the
   * revision stays in sync. If any swap fails the sequence stops;
   * the store will reflect whatever the last successful state was.
   */
  async reorder(target: OriaCoreTurnQueueTarget, orderedIds: string[]): Promise<boolean> {
    const snapshot = this.getSnapshot(target);
    if (!snapshot) return false;
    const ids = snapshot.items
      .filter((item) => item.status === 'queued')
      .map((item) => item.queueItemId);
    for (let i = 0; i < orderedIds.length; i++) {
      const desired = orderedIds[i];
      let currentIndex = ids.indexOf(desired);
      while (currentIndex > i) {
        if (!(await this.move(target, desired, 'up'))) return false;
        ids[currentIndex] = ids[currentIndex - 1];
        currentIndex -= 1;
        ids[currentIndex] = desired;
      }
    }
    return true;
  }

  async remove(target: OriaCoreTurnQueueTarget, queueItemId: string): Promise<boolean> {
    return this.mutate(target, (expectedRevision) =>
      this.ports.removeQueuedTurn({
        sessionId: target.sessionId,
        queueItemId,
        expectedRevision,
      })
    );
  }

  async sendNow(target: OriaCoreTurnQueueTarget, queueItemId: string): Promise<boolean> {
    return this.mutate(target, (expectedRevision) =>
      this.ports.sendQueuedTurnNow({
        sessionId: target.sessionId,
        queueItemId,
        expectedRevision,
      })
    );
  }

  async resume(target: OriaCoreTurnQueueTarget): Promise<boolean> {
    return this.mutate(target, (expectedRevision) =>
      this.ports.resumeTurnQueue({ sessionId: target.sessionId, expectedRevision })
    );
  }

  async reportEvent(
    target: OriaCoreTurnQueueTarget,
    event: OriaCoreHostEventView,
    isTargetCurrent: TargetGuard = TARGET_IS_CURRENT
  ): Promise<boolean> {
    if (event.type !== 'session.queue.updated' || event.session_id !== target.sessionId) {
      return false;
    }

    // Task 4 strictly validates this payload before it crosses contextBridge. The renderer
    // deliberately consumes that one contract instead of introducing a second parser.
    const queue = event.payload as OriaCoreTurnQueueSnapshotView;
    if (!sameProfile(queue.profile, target.profile)) return false;
    this.commit(target, queue);
    return this.refresh(target, isTargetCurrent, { background: true });
  }

  private async mutate(
    target: OriaCoreTurnQueueTarget,
    operation: (expectedRevision: number) => Promise<OriaCoreTurnQueueResultView>
  ): Promise<boolean> {
    const generation = this.begin(target);
    const expectedRevision = this.getSnapshot(target)?.revision ?? 0;
    this.ports.reportError(null);
    try {
      const result = await operation(expectedRevision);
      return this.consumeMutation(target, result);
    } catch (cause) {
      if (this.isCurrent(target, generation)) this.ports.reportError(messageFrom(cause));
      return false;
    }
  }

  private consumeRefresh(
    target: OriaCoreTurnQueueTarget,
    generation: number,
    result: OriaCoreTurnQueueResultView,
    isTargetCurrent: TargetGuard
  ): boolean {
    if (!this.isCurrent(target, generation) || !isTargetCurrent()) return false;
    return this.consumeMutation(target, result);
  }

  private consumeMutation(
    target: OriaCoreTurnQueueTarget,
    result: OriaCoreTurnQueueResultView
  ): boolean {
    if (result.ok) {
      this.commit(target, result.value);
      return true;
    }
    this.commit(target, result.error.queue);
    this.ports.reportError(result.error.message);
    return false;
  }

  private begin(target: OriaCoreTurnQueueTarget): number {
    const key = targetKey(target);
    const generation = (this.generations.get(key) ?? 0) + 1;
    this.generations.set(key, generation);
    return generation;
  }

  private isCurrent(target: OriaCoreTurnQueueTarget, generation: number): boolean {
    return this.generations.get(targetKey(target)) === generation;
  }

  private commit(target: OriaCoreTurnQueueTarget, snapshot: OriaCoreTurnQueueSnapshotView): void {
    const key = targetKey(target);
    const current = this.snapshots.get(key)?.snapshot;
    if (current && snapshot.revision < current.revision) return;
    this.snapshots.set(key, { target, snapshot });
    this.onSnapshot(target, snapshot);
  }
}

const EMPTY_TURN_QUEUE_TARGETS: readonly OriaCoreTurnQueueTarget[] = [];

function createIdempotencyKey(): string {
  return globalThis.crypto.randomUUID();
}

export function useOriaCoreTurnQueue(
  sessionId: string | null,
  profile: string | null,
  reportError: (message: string | null) => void = () => undefined,
  navigationTargets: readonly OriaCoreTurnQueueTarget[] = EMPTY_TURN_QUEUE_TARGETS
) {
  const target = useMemo<OriaCoreTurnQueueTarget | null>(
    () => (sessionId ? { sessionId, profile } : null),
    [profile, sessionId]
  );
  const allTargetsIdentity = JSON.stringify([
    target ? [target.profile ?? 'default', target.sessionId] : null,
    navigationTargets.map((candidate) => [candidate.profile ?? 'default', candidate.sessionId]),
  ]);
  const stableTargetsRef = useRef<{
    identity: string;
    targets: OriaCoreTurnQueueTarget[];
  } | null>(null);
  if (stableTargetsRef.current?.identity !== allTargetsIdentity) {
    const byIdentity = new Map<string, OriaCoreTurnQueueTarget>();
    if (target) byIdentity.set(targetKey(target), target);
    for (const candidate of navigationTargets) {
      byIdentity.set(targetKey(candidate), candidate);
    }
    stableTargetsRef.current = {
      identity: allTargetsIdentity,
      targets: [...byIdentity.values()],
    };
  }
  const allTargets = stableTargetsRef.current.targets;
  const allTargetsRef = useRef(allTargets);
  const reportErrorRef = useRef(reportError);
  reportErrorRef.current = reportError;
  const [snapshots, setSnapshots] = useState<OriaCoreTurnQueueSnapshotEntry[]>([]);
  const [pendingAction, setPendingAction] = useState<OriaCoreTurnQueuePendingAction | null>(null);
  const pendingGenerationRef = useRef(0);
  const authorityRef = useRef<OriaCoreTurnQueueAuthority | null>(null);
  const priorTargetsRef = useRef(allTargets);

  if (!authorityRef.current) {
    authorityRef.current = new OriaCoreTurnQueueAuthority(
      {
        listTurnQueue: (id) => window.electronAPI.oriaCore.listTurnQueue(id),
        enqueueTurn: (input) => window.electronAPI.oriaCore.enqueueTurn(input),
        editQueuedTurn: (input) => window.electronAPI.oriaCore.editQueuedTurn(input),
        moveQueuedTurn: (input) => window.electronAPI.oriaCore.moveQueuedTurn(input),
        removeQueuedTurn: (input) => window.electronAPI.oriaCore.removeQueuedTurn(input),
        sendQueuedTurnNow: (input) => window.electronAPI.oriaCore.sendQueuedTurnNow(input),
        resumeTurnQueue: (input) => window.electronAPI.oriaCore.resumeTurnQueue(input),
        createIdempotencyKey,
        reportError: (message) => reportErrorRef.current(message),
      },
      () => {
        setSnapshots(authorityRef.current!.getSnapshots());
      }
    );
  }

  useLayoutEffect(() => {
    allTargetsRef.current = allTargets;
    const currentTargetKeys = new Set(allTargets.map(targetKey));
    for (const previousTarget of priorTargetsRef.current) {
      if (!currentTargetKeys.has(targetKey(previousTarget))) {
        authorityRef.current!.invalidate(previousTarget);
      }
    }
    priorTargetsRef.current = allTargets;
  }, [allTargets]);

  const run = useCallback(
    async (action: OriaCoreTurnQueuePendingAction, operation: () => Promise<boolean>) => {
      const generation = pendingGenerationRef.current + 1;
      pendingGenerationRef.current = generation;
      setPendingAction(action);
      try {
        return await operation();
      } finally {
        if (pendingGenerationRef.current === generation) setPendingAction(null);
      }
    },
    []
  );

  const isTargetCurrent = useCallback(
    (candidate: OriaCoreTurnQueueTarget) =>
      allTargetsRef.current.some((listed) => targetKey(listed) === targetKey(candidate)),
    []
  );

  const refresh = useCallback(() => {
    if (!target) return Promise.resolve(false);
    return run({ kind: 'refresh' }, () =>
      authorityRef.current!.refresh(target, () => isTargetCurrent(target))
    );
  }, [isTargetCurrent, run, target]);

  // Runtime lifecycle gate (Line N): while Oria Core is not ready, background
  // queue reads must not fire — and if one lands during a stop race it must
  // not surface as a red error. Once the runtime reports 'ready' the gate
  // re-runs the effect and refreshes. With a status bridge whose first report
  // has not arrived yet the gate stays closed (conservative); a dev mock with
  // no status bridge — or a throwing status probe — keeps the legacy
  // always-refresh behavior.
  const [runtimeGate, setRuntimeGate] = useState<'pending' | 'ready' | 'not-ready' | 'no-bridge'>(
    'pending'
  );
  useEffect(() => {
    const bridge = window.electronAPI?.oriaCore as
      | {
          getStatus?: () => Promise<{ state?: string }>;
          onStatus?: (listener: (status: { state?: string }) => void) => () => void;
        }
      | undefined;
    if (!bridge?.getStatus) {
      setRuntimeGate('no-bridge');
      return;
    }
    let cancelled = false;
    // Subscribe first and ignore a getStatus snapshot that resolves after a
    // newer onStatus event; otherwise a late "starting" can overwrite ready
    // and leave the queue refresh gate closed.
    let statusGeneration = 0;
    const unsubscribe = bridge.onStatus?.((status) => {
      statusGeneration += 1;
      if (!cancelled) setRuntimeGate(status?.state === 'ready' ? 'ready' : 'not-ready');
    });
    const bootGeneration = statusGeneration;
    void bridge
      .getStatus()
      .then((status) => {
        if (!cancelled && statusGeneration === bootGeneration) {
          setRuntimeGate(status?.state === 'ready' ? 'ready' : 'not-ready');
        }
      })
      .catch(() => {
        if (!cancelled && statusGeneration === bootGeneration) setRuntimeGate('no-bridge');
      });
    return () => {
      cancelled = true;
      unsubscribe?.();
    };
  }, []);

  const runtimeBlocked = runtimeGate === 'pending' || runtimeGate === 'not-ready';

  useEffect(() => {
    pendingGenerationRef.current += 1;
    setPendingAction(null);
    if (target && !runtimeBlocked) {
      void authorityRef.current!.refresh(target, () => isTargetCurrent(target), {
        background: true,
      });
    }
  }, [isTargetCurrent, runtimeBlocked, target]);

  useEffect(() => {
    if (runtimeBlocked) return;
    const activeKey = target ? targetKey(target) : null;
    for (const navigationTarget of allTargets) {
      if (targetKey(navigationTarget) !== activeKey) {
        void authorityRef.current!.refresh(
          navigationTarget,
          () => isTargetCurrent(navigationTarget),
          {
            background: true,
          }
        );
      }
    }
  }, [allTargets, isTargetCurrent, runtimeBlocked, target]);

  const enqueue = useCallback(
    (text: string) =>
      target
        ? run({ kind: 'enqueue' }, () => authorityRef.current!.enqueue(target, text, true))
        : Promise.resolve(false),
    [run, target]
  );
  const edit = useCallback(
    (queueItemId: string, text: string) =>
      target
        ? run({ kind: 'edit', queueItemId }, () =>
            authorityRef.current!.edit(target, queueItemId, text)
          )
        : Promise.resolve(false),
    [run, target]
  );
  const move = useCallback(
    (queueItemId: string, direction: 'up' | 'down') =>
      target
        ? run({ kind: 'move', queueItemId }, () =>
            authorityRef.current!.move(target, queueItemId, direction)
          )
        : Promise.resolve(false),
    [run, target]
  );
  const reorder = useCallback(
    (orderedIds: string[]) =>
      target
        ? run({ kind: 'reorder' }, () => authorityRef.current!.reorder(target, orderedIds))
        : Promise.resolve(false),
    [run, target]
  );
  const remove = useCallback(
    (queueItemId: string) =>
      target
        ? run({ kind: 'remove', queueItemId }, () =>
            authorityRef.current!.remove(target, queueItemId)
          )
        : Promise.resolve(false),
    [run, target]
  );
  const sendNow = useCallback(
    (queueItemId: string) =>
      target
        ? run({ kind: 'send-now', queueItemId }, () =>
            authorityRef.current!.sendNow(target, queueItemId)
          )
        : Promise.resolve(false),
    [run, target]
  );
  const resume = useCallback(
    () =>
      target
        ? run({ kind: 'resume' }, () => authorityRef.current!.resume(target))
        : Promise.resolve(false),
    [run, target]
  );
  const reportEvent = useCallback(
    (event: OriaCoreHostEventView) => {
      const matchedTarget = matchOriaCoreTurnQueueEventTarget(allTargetsRef.current, event);
      return matchedTarget
        ? authorityRef.current!.reportEvent(matchedTarget, event, () =>
            isTargetCurrent(matchedTarget)
          )
        : Promise.resolve(false);
    },
    [isTargetCurrent]
  );
  const adoptSnapshot = useCallback(
    (nextSnapshot: OriaCoreTurnQueueSnapshotView) =>
      target ? authorityRef.current!.adoptSnapshot(target, nextSnapshot) : false,
    [target]
  );

  const snapshot = target ? authorityRef.current.getSnapshot(target) : null;

  return {
    snapshot,
    pendingAction,
    refresh,
    enqueue,
    edit,
    move,
    reorder,
    remove,
    sendNow,
    resume,
    reportEvent,
    adoptSnapshot,
    snapshots,
  };
}
