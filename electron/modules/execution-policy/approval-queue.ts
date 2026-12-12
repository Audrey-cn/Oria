import type { PromptResolutionAction } from './service';
import type { PermissionDecision, PermissionTarget } from './types';

export interface ApprovalQueueEntry {
  requestId: string;
  /** Root presentation owner. Child runs must use their owning root identity here. */
  sessionId: string;
  /** Root task/run identity used for task-scoped grants and deny-stop. */
  runId: string;
  /** Per-request identity; child tool calls retain their own id. */
  toolCallId: string;
  toolName: string;
  input: unknown;
  action: string;
  cwd?: string;
  targets: PermissionTarget[];
  ruleId: string;
  risk: PermissionDecision['risk'];
  reason: string;
  decisionSource: PermissionDecision['decisionSource'];
  smartReviewReason?: string;
}

export type ApprovalQueueTerminalOutcome =
  'user-approved' | 'user-denied' | 'timed-out' | 'cancelled';

export type ApprovalQueueResolution =
  | {
      outcome: ApprovalQueueTerminalOutcome;
      entry: ApprovalQueueEntry;
      action?: PromptResolutionAction;
    }
  | {
      outcome: 'already-resolved';
      entry: ApprovalQueueEntry;
      previousOutcome: ApprovalQueueTerminalOutcome;
      previousAction?: PromptResolutionAction;
    }
  | { outcome: 'claimed' | 'not-head' | 'resolution-in-progress'; entry: ApprovalQueueEntry }
  | { outcome: 'not-found' };

interface RetainedResolution {
  entry: ApprovalQueueEntry;
  outcome: ApprovalQueueTerminalOutcome;
  action?: PromptResolutionAction;
}

export class ApprovalQueue {
  private readonly pending = new Map<string, ApprovalQueueEntry>();
  private readonly orderBySession = new Map<string, string[]>();
  private readonly retained = new Map<string, RetainedResolution>();
  private readonly resolving = new Set<string>();
  private readonly deferredTerminal = new Map<
    string,
    Extract<ApprovalQueueTerminalOutcome, 'timed-out' | 'cancelled'>
  >();

  enqueue(entry: ApprovalQueueEntry): {
    outcome: 'enqueued' | 'duplicate';
    entry: ApprovalQueueEntry;
  } {
    const existing =
      this.pending.get(entry.toolCallId) ?? this.retained.get(entry.toolCallId)?.entry;
    if (existing) return { outcome: 'duplicate', entry: existing };
    this.pending.set(entry.toolCallId, entry);
    this.orderBySession.set(entry.sessionId, [
      ...(this.orderBySession.get(entry.sessionId) ?? []),
      entry.toolCallId,
    ]);
    return { outcome: 'enqueued', entry };
  }

  get(toolCallId: string): ApprovalQueueEntry | undefined {
    return this.pending.get(toolCallId) ?? this.retained.get(toolCallId)?.entry;
  }

  isPending(toolCallId: string): boolean {
    return this.pending.has(toolCallId);
  }

  pendingFor(sessionId: string): ApprovalQueueEntry[] {
    return (this.orderBySession.get(sessionId) ?? [])
      .map((toolCallId) => this.pending.get(toolCallId))
      .filter((entry): entry is ApprovalQueueEntry => Boolean(entry));
  }

  pendingAll(): ApprovalQueueEntry[] {
    return Array.from(this.orderBySession.keys()).flatMap((sessionId) =>
      this.pendingFor(sessionId)
    );
  }

  resolve(
    toolCallId: string,
    resolution: { action: PromptResolutionAction }
  ): ApprovalQueueResolution {
    if (!this.resolving.has(toolCallId)) {
      const claim = this.beginResolution(toolCallId);
      if (claim.outcome !== 'claimed') return claim;
    }
    return this.finishClaimed(
      toolCallId,
      resolution.action.startsWith('allow-') ? 'user-approved' : 'user-denied',
      resolution.action
    );
  }

  beginResolution(toolCallId: string): ApprovalQueueResolution {
    const previous = this.retained.get(toolCallId);
    if (previous) return this.retainedResolution(previous);
    const entry = this.pending.get(toolCallId);
    if (!entry) return { outcome: 'not-found' };
    if (this.resolving.has(toolCallId)) return { outcome: 'resolution-in-progress', entry };
    const ownerHead = (this.orderBySession.get(entry.sessionId) ?? [])
      .map((id) => this.pending.get(id))
      .find((candidate) => candidate?.runId === entry.runId);
    if (ownerHead?.toolCallId !== toolCallId) return { outcome: 'not-head', entry };
    this.resolving.add(toolCallId);
    return { outcome: 'claimed', entry };
  }

  releaseResolution(toolCallId: string): ApprovalQueueResolution | undefined {
    this.resolving.delete(toolCallId);
    const deferred = this.deferredTerminal.get(toolCallId);
    if (!deferred) return undefined;
    this.deferredTerminal.delete(toolCallId);
    return this.finishClaimed(toolCallId, deferred);
  }

  finishDeferredCancellation(toolCallId: string): ApprovalQueueResolution | undefined {
    if (this.deferredTerminal.get(toolCallId) !== 'cancelled') return undefined;
    return this.finishClaimed(toolCallId, 'cancelled');
  }

  timeout(toolCallId: string): ApprovalQueueResolution {
    return this.finishUnclaimed(toolCallId, 'timed-out');
  }

  cancel(toolCallId: string): ApprovalQueueResolution {
    return this.finishUnclaimed(toolCallId, 'cancelled');
  }

  clear(): void {
    this.pending.clear();
    this.orderBySession.clear();
    this.retained.clear();
    this.resolving.clear();
    this.deferredTerminal.clear();
  }

  /**
   * Clear every pending entry owned by `sessionId`. Already-retained
   * (terminal) entries are preserved so the audit trail is not lost.
   * Returns the list of removed tool-call ids so callers can emit an
   * audit event.
   */
  clearForSession(sessionId: string): string[] {
    const order = this.orderBySession.get(sessionId);
    if (!order || order.length === 0) return [];
    const removed: string[] = [];
    for (const toolCallId of order) {
      if (this.resolving.has(toolCallId)) continue;
      const entry = this.pending.get(toolCallId);
      if (!entry) continue;
      this.pending.delete(toolCallId);
      this.resolving.delete(toolCallId);
      this.deferredTerminal.delete(toolCallId);
      removed.push(toolCallId);
    }
    if (removed.length === order.length) {
      this.orderBySession.delete(sessionId);
    } else {
      this.orderBySession.set(
        sessionId,
        order.filter((id) => !removed.includes(id))
      );
    }
    return removed;
  }

  prune(toolCallId: string): void {
    this.retained.delete(toolCallId);
    this.deferredTerminal.delete(toolCallId);
  }

  private finishUnclaimed(
    toolCallId: string,
    outcome: Extract<ApprovalQueueTerminalOutcome, 'timed-out' | 'cancelled'>
  ): ApprovalQueueResolution {
    const entry = this.pending.get(toolCallId);
    if (entry && this.resolving.has(toolCallId)) {
      if (!this.deferredTerminal.has(toolCallId)) {
        this.deferredTerminal.set(toolCallId, outcome);
      }
      return { outcome: 'resolution-in-progress', entry };
    }
    return this.finishClaimed(toolCallId, outcome);
  }

  private finishClaimed(
    toolCallId: string,
    outcome: ApprovalQueueTerminalOutcome,
    action?: PromptResolutionAction
  ): ApprovalQueueResolution {
    const previous = this.retained.get(toolCallId);
    if (previous) return this.retainedResolution(previous);
    const entry = this.pending.get(toolCallId);
    if (!entry) return { outcome: 'not-found' };
    this.resolving.delete(toolCallId);
    this.deferredTerminal.delete(toolCallId);
    this.pending.delete(toolCallId);
    const order = (this.orderBySession.get(entry.sessionId) ?? []).filter(
      (id) => id !== toolCallId
    );
    if (order.length) this.orderBySession.set(entry.sessionId, order);
    else this.orderBySession.delete(entry.sessionId);
    this.retained.set(toolCallId, { entry, outcome, ...(action ? { action } : {}) });
    return { outcome, entry, ...(action ? { action } : {}) };
  }

  private retainedResolution(previous: RetainedResolution): ApprovalQueueResolution {
    return {
      outcome: 'already-resolved',
      entry: previous.entry,
      previousOutcome: previous.outcome,
      ...(previous.action ? { previousAction: previous.action } : {}),
    };
  }
}
