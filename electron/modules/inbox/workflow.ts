/**
 * Inbox workflow state machine (C-4).
 *
 * Pure, dependency-free: defines the Todo / In Progress / Needs Review / Done
 * lifecycle, the default status for each inbox item type, the allowed
 * transitions, and the "advance to next" helper. The inbox service applies
 * these rules; automations can subscribe to the resulting status changes.
 */

export type InboxStatus = 'todo' | 'in-progress' | 'needs-review' | 'done';

export type InboxItemType =
  | 'automation-complete'
  | 'automation-error'
  | 'approval-needed'
  | 'update-available';

/** Canonical lifecycle order (used for sorting and the "advance" action). */
export const INBOX_STATUS_ORDER: InboxStatus[] = ['todo', 'in-progress', 'needs-review', 'done'];

export function isInboxStatus(value: unknown): value is InboxStatus {
  return (
    value === 'todo' || value === 'in-progress' || value === 'needs-review' || value === 'done'
  );
}

/** The status a freshly-created item of the given type starts in. */
export function defaultStatusForType(type: InboxItemType | string): InboxStatus {
  switch (type) {
    case 'automation-complete':
      return 'done';
    case 'automation-error':
      return 'needs-review';
    case 'approval-needed':
      return 'todo';
    case 'update-available':
      return 'todo';
    default:
      return 'todo';
  }
}

// Allowed transitions. The flow is mostly forward, but items can be reopened
// (done → todo), sent back for rework (needs-review → in-progress), or parked.
const TRANSITIONS: Record<InboxStatus, InboxStatus[]> = {
  todo: ['in-progress', 'needs-review', 'done'],
  'in-progress': ['todo', 'needs-review', 'done'],
  'needs-review': ['in-progress', 'done', 'todo'],
  done: ['todo', 'in-progress'],
};

export function canTransition(from: InboxStatus, to: InboxStatus): boolean {
  if (from === to) return false;
  return TRANSITIONS[from]?.includes(to) ?? false;
}

/** The next status when the user clicks "advance"; Done is terminal. */
export function advanceStatus(current: InboxStatus): InboxStatus {
  const idx = INBOX_STATUS_ORDER.indexOf(current);
  if (idx < 0) return 'in-progress';
  return INBOX_STATUS_ORDER[Math.min(idx + 1, INBOX_STATUS_ORDER.length - 1)];
}
