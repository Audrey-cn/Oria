/**
 * Pure automation trigger matching (C-3).
 *
 * Decides whether a normalized AutomationEvent fires a given trigger / item.
 * No I/O — the service owns subscriptions, debouncing, and run invocation;
 * this module is the deterministic, unit-testable matching rule.
 */

import type { AutomationEvent, AutomationItem, AutomationTrigger } from './types';

export function triggerMatchesEvent(trigger: AutomationTrigger, event: AutomationEvent): boolean {
  if (trigger.kind !== event.kind) return false;

  switch (trigger.kind) {
    case 'inbox-status': {
      if (event.kind !== 'inbox-status') return false;
      if (trigger.status !== event.status) return false;
      if (trigger.itemTypes && trigger.itemTypes.length > 0) {
        return event.itemType ? trigger.itemTypes.includes(event.itemType) : false;
      }
      return true;
    }
    case 'file-change': {
      if (event.kind !== 'file-change') return false;
      const events =
        trigger.events && trigger.events.length > 0 ? trigger.events : ['add', 'change'];
      if (!events.includes(event.event)) return false;
      // Match exact path or a file inside a watched directory prefix.
      return event.path === trigger.path || event.path.startsWith(`${trigger.path}/`);
    }
    case 'session-end': {
      if (event.kind !== 'session-end') return false;
      if (!trigger.sessionId) return true;
      return event.sessionId === trigger.sessionId;
    }
    default:
      return false;
  }
}

/** True if any of the item's triggers match the event. */
export function automationHasMatchingTrigger(
  item: AutomationItem,
  event: AutomationEvent
): boolean {
  return (item.triggers ?? []).some((trigger) => triggerMatchesEvent(trigger, event));
}

/**
 * The automations that should run for an event: enabled, not already running,
 * and carrying a matching trigger.
 */
export function automationsFiredBy(
  items: AutomationItem[],
  event: AutomationEvent
): AutomationItem[] {
  return items.filter(
    (item) =>
      item.enabled &&
      item.status !== 'running' &&
      item.status !== 'needs-review' &&
      automationHasMatchingTrigger(item, event)
  );
}

/** Distinct watch paths declared across all enabled file-change triggers. */
export function fileWatchPaths(items: AutomationItem[]): string[] {
  const paths = new Set<string>();
  for (const item of items) {
    if (!item.enabled) continue;
    for (const trigger of item.triggers ?? []) {
      if (trigger.kind === 'file-change' && trigger.path.trim()) {
        paths.add(trigger.path);
      }
    }
  }
  return [...paths];
}
