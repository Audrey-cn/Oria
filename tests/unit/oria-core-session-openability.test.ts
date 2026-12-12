import { describe, expect, it } from 'vitest';

import {
  ORIA_CORE_DENIED_SESSION_SOURCES,
  isOriaCoreSessionOpenable,
  openableOriaCoreSessions,
  resolveOriaCoreLinkedSession,
} from '../../src/modules/oria-shell/model/oriaCoreSessionOpenability';
import type { OriaCoreSessionView } from '../../src/modules/oria-shell/model/types';

function session(overrides: Partial<OriaCoreSessionView> = {}): OriaCoreSessionView {
  return {
    sessionId: 'session-a',
    storedSessionId: 'stored-a',
    parentSessionId: null,
    title: 't',
    workspaceKind: 'projectless',
    cwd: null,
    profile: null,
    updatedAt: '2026-08-24T00:00:00.000Z',
    pinned: false,
    semanticArchive: null,
    ...overrides,
  };
}

describe('isOriaCoreSessionOpenable', () => {
  it('keeps a regular desktop session openable', () => {
    expect(isOriaCoreSessionOpenable(session({ source: 'desktop', archived: false }))).toBe(true);
  });

  it('keeps a session with a null source openable (hermes rows may carry no source)', () => {
    expect(isOriaCoreSessionOpenable(session({ source: null, archived: false }))).toBe(true);
  });

  it('keeps a legacy cache row without source/openability metadata openable', () => {
    expect(isOriaCoreSessionOpenable(session({}))).toBe(true);
  });

  it('rejects deny-listed tool sessions (regression: 20260807_183134_abf872)', () => {
    expect(isOriaCoreSessionOpenable(session({ source: 'tool', archived: false }))).toBe(false);
  });

  it('rejects deny-listed kanban sessions', () => {
    expect(isOriaCoreSessionOpenable(session({ source: 'kanban', archived: false }))).toBe(false);
  });

  it('rejects archived sessions (regression: 20260818_233933_3c327fbf)', () => {
    expect(isOriaCoreSessionOpenable(session({ source: 'feishu', archived: true }))).toBe(false);
  });

  it('does not reject other non-deny sources (feishu, cli, desktop)', () => {
    for (const source of ['feishu', 'cli', 'desktop', 'agent']) {
      expect(isOriaCoreSessionOpenable(session({ source, archived: false }))).toBe(true);
    }
  });

  it('tracks the gateway deny list exactly', () => {
    expect([...ORIA_CORE_DENIED_SESSION_SOURCES].sort()).toEqual(['kanban', 'tool']);
  });
});

describe('openableOriaCoreSessions', () => {
  it('drops deny-listed and archived rows while preserving order', () => {
    const sessions = [
      session({ sessionId: 'a', source: 'desktop' }),
      session({ sessionId: 'b', source: 'tool' }),
      session({ sessionId: 'c', archived: true }),
      session({ sessionId: 'd' }),
      session({ sessionId: 'e', source: 'kanban' }),
      session({ sessionId: 'f', source: 'feishu' }),
    ];
    expect(openableOriaCoreSessions(sessions).map((item) => item.sessionId)).toEqual([
      'a',
      'd',
      'f',
    ]);
  });
});

describe('resolveOriaCoreLinkedSession', () => {
  const recent = [session({ sessionId: 'recent-1' }), session({ sessionId: 'recent-2' })];
  const archived = [session({ sessionId: 'archived-1', archived: true })];

  it('resolves a linked id from the recent list', () => {
    expect(resolveOriaCoreLinkedSession('recent-2', recent, archived)?.sessionId).toBe('recent-2');
  });

  it('falls back to the archived partition for an archived linked id', () => {
    expect(resolveOriaCoreLinkedSession('archived-1', recent, archived)?.sessionId).toBe(
      'archived-1'
    );
  });

  it('returns null for an id absent from both lists (deep link asks the gateway)', () => {
    expect(resolveOriaCoreLinkedSession('tool-1', recent, archived)).toBeNull();
  });

  it('survives an undefined archived partition', () => {
    expect(resolveOriaCoreLinkedSession('recent-1', recent, undefined)?.sessionId).toBe('recent-1');
    expect(resolveOriaCoreLinkedSession('missing', recent, undefined)).toBeNull();
  });
});
