import { useEffect, useState, useCallback, useRef } from 'react';
import { useChatStore } from '@/stores/useChatStore';

export type ApprovalResolutionAction =
  'allow-once' | 'allow-session' | 'allow-always' | 'deny-continue' | 'deny-stop';

export interface PendingApproval {
  requestId: string;
  sessionId: string;
  runId: string;
  toolCallId: string;
  toolName: string;
  input: unknown;
  risk: 'safe' | 'cautious' | 'dangerous';
  riskReason: string;
  action: string;
  cwd?: string;
  workspaceRoot?: string;
  targets: Array<{ kind: string; value: string; normalizedValue: string; access?: string }>;
  ruleId: string;
  decisionSource: string;
  smartReviewReason?: string;
}

interface ActiveToolCall {
  sessionId: string;
  toolName: string;
  input: unknown;
}

interface ApprovalIdentity {
  sessionId: string;
  runId: string;
  toolCallId: string;
}

const approvalIdentityKey = ({ sessionId, runId, toolCallId }: ApprovalIdentity) =>
  JSON.stringify([sessionId, runId, toolCallId]);

const MAX_TERMINAL_TOMBSTONES = 256;
const MAX_STABLE_SNAPSHOT_ATTEMPTS = 2;
const INITIAL_HYDRATION_RETRY_MS = 25;
const MAX_INITIAL_HYDRATION_RETRY_MS = 500;

function rememberTerminal(tombstones: Map<string, true>, key: string): void {
  tombstones.delete(key);
  tombstones.set(key, true);
  while (tombstones.size > MAX_TERMINAL_TOMBSTONES) {
    const oldest = tombstones.keys().next().value as string | undefined;
    if (oldest === undefined) break;
    tombstones.delete(oldest);
  }
}

async function readStablePendingSnapshot(
  getPending: () => Promise<unknown>,
  revision: () => number,
  cancelled: () => boolean = () => false
): Promise<PendingApproval[] | null> {
  for (let attempt = 0; attempt < MAX_STABLE_SNAPSHOT_ATTEMPTS; attempt += 1) {
    if (cancelled()) return null;
    const before = revision();
    const result = await getPending();
    if (cancelled()) return null;
    if (!Array.isArray(result)) return null;
    if (before === revision()) return result as PendingApproval[];
  }
  return null;
}

function enqueueApprovals(
  current: Record<string, PendingApproval[]>,
  incoming: readonly PendingApproval[],
  terminalTombstones: ReadonlyMap<string, true>
): Record<string, PendingApproval[]> {
  let next = current;
  const knownIds = new Set(
    Object.values(current).flatMap((queue) => queue.map(approvalIdentityKey))
  );
  for (const item of incoming) {
    const identity = approvalIdentityKey(item);
    if (knownIds.has(identity) || terminalTombstones.has(identity)) continue;
    if (next === current) next = { ...current };
    next[item.sessionId] = [...(next[item.sessionId] ?? []), item];
    knownIds.add(identity);
  }
  return next;
}

export function useToolApproval() {
  const currentSessionId = useChatStore((state) => state.currentSessionId);
  const [queues, setQueues] = useState<Record<string, PendingApproval[]>>({});
  const [approvalErrors, setApprovalErrors] = useState<Record<string, string>>({});
  const [decisionInFlightKeys, setDecisionInFlightKeys] = useState<Set<string>>(() => new Set());
  const decisionInFlightRef = useRef(new Set<string>());
  const terminalTombstonesRef = useRef(new Map<string, true>());
  const eventRevisionRef = useRef(0);
  const [activeToolCall, setActiveToolCall] = useState<ActiveToolCall | null>(null);
  const pending: PendingApproval | null = queues[currentSessionId]?.[0] ?? null;
  const approvalError = pending ? (approvalErrors[approvalIdentityKey(pending)] ?? null) : null;
  const approvalBusy = pending ? decisionInFlightKeys.has(approvalIdentityKey(pending)) : false;
  const pendingOwnerSessionIds = Object.keys(queues).filter((sessionId) =>
    Boolean(queues[sessionId]?.length)
  );

  useEffect(() => {
    const api = window.electronAPI?.tool;
    if (!api) return;
    let disposed = false;
    let hydrationRetryTimer: ReturnType<typeof setTimeout> | undefined;
    let hydrationRetryMs = INITIAL_HYDRATION_RETRY_MS;

    const unsubApproval = api.onRequestApproval((data: PendingApproval) => {
      eventRevisionRef.current += 1;
      setQueues((current) => enqueueApprovals(current, [data], terminalTombstonesRef.current));
    });
    const unsubResolution =
      api.onApprovalResolved?.((data) => {
        eventRevisionRef.current += 1;
        const key = approvalIdentityKey(data);
        rememberTerminal(terminalTombstonesRef.current, key);
        decisionInFlightRef.current.delete(key);
        setDecisionInFlightKeys((current) => {
          if (!current.has(key)) return current;
          const next = new Set(current);
          next.delete(key);
          return next;
        });
        setApprovalErrors((current) => {
          if (!(key in current)) return current;
          const { [key]: _removed, ...remaining } = current;
          return remaining;
        });
        setQueues((current) => {
          const queue = current[data.sessionId] ?? [];
          if (!queue.some((item) => approvalIdentityKey(item) === key)) return current;
          const nextQueue = queue.filter((item) => approvalIdentityKey(item) !== key);
          if (nextQueue.length > 0) return { ...current, [data.sessionId]: nextQueue };
          const { [data.sessionId]: _removed, ...remaining } = current;
          return remaining;
        });
      }) ?? (() => {});

    if (api.getPending) {
      const scheduleHydrationRetry = () => {
        if (disposed || hydrationRetryTimer) return;
        hydrationRetryTimer = setTimeout(() => {
          hydrationRetryTimer = undefined;
          void hydratePending();
        }, hydrationRetryMs);
        hydrationRetryMs = Math.min(hydrationRetryMs * 2, MAX_INITIAL_HYDRATION_RETRY_MS);
      };
      const hydratePending = async () => {
        try {
          const result = await readStablePendingSnapshot(
            () => api.getPending!(),
            () => eventRevisionRef.current,
            () => disposed
          );
          if (disposed) return;
          if (!result) {
            scheduleHydrationRetry();
            return;
          }
          setQueues((current) => enqueueApprovals(current, result, terminalTombstonesRef.current));
        } catch {
          scheduleHydrationRetry();
        }
      };
      void hydratePending();
    }

    return () => {
      disposed = true;
      if (hydrationRetryTimer) clearTimeout(hydrationRetryTimer);
      unsubApproval();
      unsubResolution();
    };
  }, []);

  useEffect(() => {
    const api = window.electronAPI?.agent;
    if (!api) return;

    const unsubFinish =
      api.onFinish?.(() => {
        setActiveToolCall(null);
      }) ?? (() => {});
    const unsubError =
      api.onError?.(() => {
        setActiveToolCall(null);
      }) ?? (() => {});

    return () => {
      unsubFinish();
      unsubError();
    };
  }, []);

  const resolve = useCallback(
    async (action: ApprovalResolutionAction) => {
      if (!pending) return;
      const api = window.electronAPI?.tool;
      if (api?.resolve) {
        const key = approvalIdentityKey(pending);
        if (decisionInFlightRef.current.has(key)) return;
        decisionInFlightRef.current.add(key);
        setDecisionInFlightKeys((current) => new Set(current).add(key));
        setApprovalErrors((current) => {
          if (!(key in current)) return current;
          const { [key]: _removed, ...remaining } = current;
          return remaining;
        });
        try {
          const result = await api.resolve(pending.toolCallId, action);
          if (result && 'ok' in result && result.ok === false) {
            const authoritative = api.getPending
              ? await readStablePendingSnapshot(
                  () => api.getPending!(),
                  () => eventRevisionRef.current
                ).catch(() => null)
              : null;
            if (terminalTombstonesRef.current.has(key)) return;
            const remainsPending = authoritative?.some((item) => approvalIdentityKey(item) === key);
            if (authoritative && !remainsPending) {
              rememberTerminal(terminalTombstonesRef.current, key);
              setQueues((current) => {
                const queue = current[pending.sessionId] ?? [];
                const nextQueue = queue.filter((item) => approvalIdentityKey(item) !== key);
                if (nextQueue.length === queue.length) return current;
                if (nextQueue.length > 0) return { ...current, [pending.sessionId]: nextQueue };
                const { [pending.sessionId]: _removed, ...remaining } = current;
                return remaining;
              });
              setApprovalErrors((current) => {
                if (!(key in current)) return current;
                const { [key]: _removed, ...remaining } = current;
                return remaining;
              });
            } else {
              setApprovalErrors((current) => ({ ...current, [key]: result.error }));
            }
          }
        } catch (error) {
          setApprovalErrors((current) => ({
            ...current,
            [key]: error instanceof Error ? error.message : String(error),
          }));
          throw error;
        } finally {
          decisionInFlightRef.current.delete(key);
          setDecisionInFlightKeys((current) => {
            if (!current.has(key)) return current;
            const next = new Set(current);
            next.delete(key);
            return next;
          });
        }
      }
    },
    [pending]
  );

  return {
    pending,
    pendingOwnerSessionIds,
    approvalError,
    approvalBusy,
    activeToolCall,
    resolve,
  };
}
