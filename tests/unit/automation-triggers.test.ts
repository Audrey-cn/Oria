/**
 * Unit tests for automation trigger matching (C-3).
 * Pure logic — no I/O, no Electron deps.
 */
import { describe, it, expect } from 'vitest';
import {
  triggerMatchesEvent,
  automationHasMatchingTrigger,
  automationsFiredBy,
} from '../../electron/modules/automations/automationTriggers';
import type { AutomationItem, AutomationEvent } from '../../electron/modules/automations/types';

const makeItem = (overrides: Partial<AutomationItem> = {}): AutomationItem => ({
  id: 'a1',
  name: 'Test',
  enabled: true,
  status: 'pending',
  triggers: [],
  ...overrides,
});

describe('triggerMatchesEvent', () => {
  describe('inbox-status trigger', () => {
    const trigger = { kind: 'inbox-status' as const, status: 'unread' as const, itemTypes: [] };

    it('matches exact status', () => {
      expect(triggerMatchesEvent(trigger, { kind: 'inbox-status', status: 'unread' })).toBe(true);
    });

    it('rejects wrong status', () => {
      expect(triggerMatchesEvent(trigger, { kind: 'inbox-status', status: 'read' })).toBe(false);
    });

    it('rejects wrong kind', () => {
      expect(
        triggerMatchesEvent(trigger, { kind: 'file-change', event: 'add', path: '/tmp' })
      ).toBe(false);
    });

    it('matches specific itemType when configured', () => {
      const t = { kind: 'inbox-status' as const, status: 'unread' as const, itemTypes: ['pr'] };
      expect(
        triggerMatchesEvent(t, { kind: 'inbox-status', status: 'unread', itemType: 'pr' })
      ).toBe(true);
      expect(
        triggerMatchesEvent(t, { kind: 'inbox-status', status: 'unread', itemType: 'issue' })
      ).toBe(false);
    });

    it('rejects when itemTypes configured but event has no itemType', () => {
      const t = { kind: 'inbox-status' as const, status: 'unread' as const, itemTypes: ['pr'] };
      expect(triggerMatchesEvent(t, { kind: 'inbox-status', status: 'unread' })).toBe(false);
    });
  });

  describe('file-change trigger', () => {
    const trigger = {
      kind: 'file-change' as const,
      path: '/src',
      events: ['add', 'change'] as const,
    };

    it('matches exact path', () => {
      expect(
        triggerMatchesEvent(trigger, { kind: 'file-change', event: 'add', path: '/src' })
      ).toBe(true);
    });

    it('matches file inside watched directory', () => {
      expect(
        triggerMatchesEvent(trigger, {
          kind: 'file-change',
          event: 'change',
          path: '/src/utils.ts',
        })
      ).toBe(true);
    });

    it('rejects file outside watched directory', () => {
      expect(
        triggerMatchesEvent(trigger, { kind: 'file-change', event: 'add', path: '/other/file.ts' })
      ).toBe(false);
    });

    it('rejects wrong event type', () => {
      expect(
        triggerMatchesEvent(trigger, { kind: 'file-change', event: 'unlink', path: '/src/file.ts' })
      ).toBe(false);
    });

    it('defaults to add/change when no events specified', () => {
      const t = { kind: 'file-change' as const, path: '/src' };
      expect(
        triggerMatchesEvent(t, { kind: 'file-change', event: 'add', path: '/src/file.ts' })
      ).toBe(true);
      expect(
        triggerMatchesEvent(t, { kind: 'file-change', event: 'change', path: '/src/file.ts' })
      ).toBe(true);
      expect(
        triggerMatchesEvent(t, { kind: 'file-change', event: 'unlink', path: '/src/file.ts' })
      ).toBe(false);
    });

    it('rejects wrong kind', () => {
      expect(triggerMatchesEvent(trigger, { kind: 'session-end', sessionId: 's1' })).toBe(false);
    });
  });

  describe('session-end trigger', () => {
    it('matches any session when no sessionId configured', () => {
      const trigger = { kind: 'session-end' as const };
      expect(triggerMatchesEvent(trigger, { kind: 'session-end', sessionId: 'any' })).toBe(true);
    });

    it('matches specific sessionId', () => {
      const trigger = { kind: 'session-end' as const, sessionId: 's1' };
      expect(triggerMatchesEvent(trigger, { kind: 'session-end', sessionId: 's1' })).toBe(true);
    });

    it('rejects wrong sessionId', () => {
      const trigger = { kind: 'session-end' as const, sessionId: 's1' };
      expect(triggerMatchesEvent(trigger, { kind: 'session-end', sessionId: 's2' })).toBe(false);
    });

    it('rejects wrong kind', () => {
      const trigger = { kind: 'session-end' as const };
      expect(triggerMatchesEvent(trigger, { kind: 'inbox-status', status: 'unread' })).toBe(false);
    });
  });
});

describe('automationHasMatchingTrigger', () => {
  it('returns true when any trigger matches', () => {
    const item = makeItem({
      triggers: [{ kind: 'file-change', path: '/src' }, { kind: 'session-end' }],
    });
    expect(automationHasMatchingTrigger(item, { kind: 'session-end', sessionId: 'x' })).toBe(true);
  });

  it('returns false when no trigger matches', () => {
    const item = makeItem({
      triggers: [{ kind: 'file-change', path: '/src', events: ['add'] }],
    });
    expect(
      automationHasMatchingTrigger(item, { kind: 'file-change', event: 'unlink', path: '/src/x' })
    ).toBe(false);
  });

  it('returns false for empty triggers', () => {
    const item = makeItem({ triggers: [] });
    expect(automationHasMatchingTrigger(item, { kind: 'session-end' })).toBe(false);
  });

  it('returns false for undefined triggers', () => {
    const item = makeItem();
    expect(automationHasMatchingTrigger(item, { kind: 'session-end' })).toBe(false);
  });
});

describe('automationsFiredBy', () => {
  const inboxEvent: AutomationEvent = { kind: 'inbox-status', status: 'unread' };

  it('returns enabled pending items with matching triggers', () => {
    const items = [
      makeItem({
        id: 'a1',
        enabled: true,
        status: 'pending',
        triggers: [{ kind: 'inbox-status', status: 'unread' }],
      }),
    ];
    const result = automationsFiredBy(items, inboxEvent);
    expect(result).toHaveLength(1);
    expect(result[0].id).toBe('a1');
  });

  it('excludes disabled items', () => {
    const items = [
      makeItem({
        id: 'a1',
        enabled: false,
        status: 'pending',
        triggers: [{ kind: 'inbox-status', status: 'unread' }],
      }),
    ];
    expect(automationsFiredBy(items, inboxEvent)).toHaveLength(0);
  });

  it('excludes already running items', () => {
    const items = [
      makeItem({
        id: 'a1',
        enabled: true,
        status: 'running',
        triggers: [{ kind: 'inbox-status', status: 'unread' }],
      }),
    ];
    expect(automationsFiredBy(items, inboxEvent)).toHaveLength(0);
  });

  it('excludes items with non-matching triggers', () => {
    const items = [
      makeItem({
        id: 'a1',
        enabled: true,
        status: 'pending',
        triggers: [{ kind: 'file-change', path: '/x' }],
      }),
    ];
    expect(automationsFiredBy(items, inboxEvent)).toHaveLength(0);
  });

  it('handles multiple items with mixed statuses', () => {
    const items = [
      makeItem({
        id: 'a1',
        enabled: true,
        status: 'pending',
        triggers: [{ kind: 'inbox-status', status: 'unread' }],
      }),
      makeItem({
        id: 'a2',
        enabled: true,
        status: 'running',
        triggers: [{ kind: 'inbox-status', status: 'unread' }],
      }),
      makeItem({
        id: 'a3',
        enabled: false,
        status: 'pending',
        triggers: [{ kind: 'inbox-status', status: 'unread' }],
      }),
      makeItem({
        id: 'a4',
        enabled: true,
        status: 'pending',
        triggers: [{ kind: 'inbox-status', status: 'unread' }],
      }),
    ];
    const result = automationsFiredBy(items, inboxEvent);
    expect(result).toHaveLength(2);
    expect(result.map((i) => i.id)).toEqual(['a1', 'a4']);
  });
});
