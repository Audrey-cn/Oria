import type {
  OriaCoreApprovalChoice,
  OriaCoreApprovalCollection,
  OriaCoreApprovalTerminalStatus,
  OriaCoreApprovalView,
} from './types';

export interface OriaCoreApprovalResolutionView {
  approvalId: string;
  sessionId: string;
  status: OriaCoreApprovalTerminalStatus;
  choice?: OriaCoreApprovalChoice;
}

const terminal = (status: OriaCoreApprovalView['status']) => status !== 'pending';

export function mergeApprovalRequest(
  state: OriaCoreApprovalCollection,
  request: OriaCoreApprovalView
): OriaCoreApprovalCollection {
  const session = state[request.sessionId] ?? {};
  const current = session[request.approvalId];
  if (current && terminal(current.status)) return state;
  if (current && JSON.stringify(current) === JSON.stringify(request)) return state;
  return {
    ...state,
    [request.sessionId]: { ...session, [request.approvalId]: request },
  };
}

export function applyApprovalResolution(
  state: OriaCoreApprovalCollection,
  resolution: OriaCoreApprovalResolutionView
): OriaCoreApprovalCollection {
  const session = state[resolution.sessionId];
  const current = session?.[resolution.approvalId];
  if (!session || !current) return state;
  if (terminal(current.status) && current.status !== 'stale') return state;
  return {
    ...state,
    [resolution.sessionId]: {
      ...session,
      [resolution.approvalId]: {
        ...current,
        status: resolution.status,
        ...(resolution.choice ? { choice: resolution.choice } : {}),
        submittingChoice: undefined,
        error: undefined,
      },
    },
  };
}

export function reconcileApprovalSnapshot(
  state: OriaCoreApprovalCollection,
  sessionId: string,
  snapshot: readonly OriaCoreApprovalView[]
): OriaCoreApprovalCollection {
  const current = state[sessionId] ?? {};
  const incoming = new Map(snapshot.map((item) => [item.approvalId, item]));
  const next: Record<string, OriaCoreApprovalView> = {};
  for (const [approvalId, value] of Object.entries(current)) {
    if (terminal(value.status)) {
      next[approvalId] = value;
    } else if (!incoming.has(approvalId)) {
      next[approvalId] = {
        ...value,
        status: 'stale',
        submittingChoice: undefined,
        error: undefined,
      };
    }
  }
  for (const item of snapshot) {
    const existing = current[item.approvalId];
    next[item.approvalId] = existing && terminal(existing.status) ? existing : item;
  }
  if (JSON.stringify(current) === JSON.stringify(next)) return state;
  return { ...state, [sessionId]: next };
}

export function updateApprovalInteraction(
  state: OriaCoreApprovalCollection,
  sessionId: string,
  approvalId: string,
  patch: Pick<OriaCoreApprovalView, 'status' | 'submittingChoice' | 'error'>
): OriaCoreApprovalCollection {
  const session = state[sessionId];
  const current = session?.[approvalId];
  if (!session || !current || terminal(current.status)) return state;
  const next = { ...current, ...patch };
  if (JSON.stringify(current) === JSON.stringify(next)) return state;
  return {
    ...state,
    [sessionId]: { ...session, [approvalId]: next },
  };
}

export function interruptPendingApprovals(
  state: OriaCoreApprovalCollection,
  sessionId?: string
): OriaCoreApprovalCollection {
  let changed = false;
  const next = Object.fromEntries(
    Object.entries(state).map(([ownerSessionId, approvals]) => {
      if (sessionId && ownerSessionId !== sessionId) return [ownerSessionId, approvals];
      const nextApprovals = Object.fromEntries(
        Object.entries(approvals).map(([approvalId, approval]) => {
          if (approval.status !== 'pending') return [approvalId, approval];
          changed = true;
          return [
            approvalId,
            {
              ...approval,
              status: 'interrupted' as const,
              submittingChoice: undefined,
              error: undefined,
            },
          ];
        })
      );
      return [ownerSessionId, nextApprovals];
    })
  );
  return changed ? next : state;
}

export function removeApprovalSession(
  state: OriaCoreApprovalCollection,
  sessionId: string
): OriaCoreApprovalCollection {
  if (!(sessionId in state)) return state;
  const { [sessionId]: _removed, ...remaining } = state;
  return remaining;
}
