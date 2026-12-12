import { afterEach, describe, expect, it, vi } from 'vitest';

import type { ProjectItem } from '../../src/entities/session';
import {
  ORIA_CORE_SIDEBAR_BOOTSTRAP_KEY,
  readOriaCoreSidebarBootstrap,
  writeOriaCoreSidebarProjects,
  writeOriaCoreSidebarSessions,
} from '../../src/modules/oria-shell/model/oriaCoreSidebarBootstrapCache';
import type { OriaCoreSessionView } from '../../src/modules/oria-shell/model/types';
import { workbenchDiscoverySessions } from '../../src/shared/lib/sessionOwnership';

function memoryStorage(): Storage {
  const values = new Map<string, string>();
  return {
    get length() {
      return values.size;
    },
    clear: () => values.clear(),
    getItem: (key) => values.get(key) ?? null,
    key: (index) => [...values.keys()][index] ?? null,
    removeItem: (key) => void values.delete(key),
    setItem: (key, value) => void values.set(key, value),
  };
}

function session(
  id: string,
  updatedAt = '2026-08-20T01:02:03.000Z',
  overrides: Partial<OriaCoreSessionView> = {}
): OriaCoreSessionView {
  const value = {
    sessionId: id,
    storedSessionId: `stored-${id}`,
    parentSessionId: null,
    title: `Session ${id}`,
    workspaceKind: 'project',
    cwd: `/repo/${id}`,
    profile: 'work',
    updatedAt,
    pinned: true,
    semanticArchive: null,
    workflowId: 'workflow-safe',
    handoffId: 'handoff-safe',
    handoffFrom: { profile: null, storedSessionId: 'stored-source' },
    handoffOrdinal: 2,
    ...overrides,
  };
  return {
    ...value,
    projectId:
      'projectId' in overrides
        ? (overrides.projectId ?? null)
        : value.workspaceKind === 'project'
          ? `p-${id}`
          : null,
  };
}

function project(id: string, updatedAt = new Date('2026-08-20T01:02:03.000Z')): ProjectItem {
  return {
    id: `ui-${id}`,
    oriaCoreProjectId: id,
    name: `Project ${id}`,
    rootPath: `/repo/${id}`,
    profile: 'work',
    isAuto: false,
    description: 'must be rehydrated from an explicit safe default',
    createdAt: new Date('2026-08-19T00:00:00.000Z'),
    updatedAt,
    lastOpenedAt: updatedAt,
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Hermes sidebar bootstrap cache', () => {
  it('retains renamed canonical Bot identity during session and project-only cache round-trips', () => {
    const storage = memoryStorage();
    const bot = session('renamed-bot', undefined, {
      workspaceKind: 'projectless',
      projectId: null,
      cwd: null,
      title: 'Renamed companion',
      storedSessionId: 'canonical',
      canonicalSessionId: 'canonical',
      canonicalSessionResolvedId: 'resolved-tip',
    });
    const ordinary = session('ordinary', undefined, {
      workspaceKind: 'projectless',
      projectId: null,
      cwd: null,
      canonicalSessionId: 'canonical',
      canonicalSessionResolvedId: 'resolved-tip',
    });

    writeOriaCoreSidebarSessions([bot, ordinary], storage);
    writeOriaCoreSidebarProjects([project('fresh-project')], storage);
    const snapshot = readOriaCoreSidebarBootstrap(storage)!;

    expect(snapshot.sessions).toHaveLength(2);
    expect(workbenchDiscoverySessions(snapshot.sessions).map((row) => row.sessionId)).toEqual([
      'ordinary',
    ]);
    expect(snapshot.sessions.find((row) => row.sessionId === 'renamed-bot')).toMatchObject({
      canonicalSessionId: 'canonical',
      canonicalSessionResolvedId: 'resolved-tip',
    });
  });

  it('retains group ownership metadata so flagged Bot groups stay out of startup discovery', () => {
    const storage = memoryStorage();
    const group = {
      ...session('group', undefined, { workspaceKind: 'projectless', projectId: null, cwd: null }),
      conversationKind: 'group',
      isGroup: true,
      participants: ['writer', 'planner'],
    };
    writeOriaCoreSidebarSessions([group, session('ordinary')], storage);
    const snapshot = readOriaCoreSidebarBootstrap(storage)!;

    expect(workbenchDiscoverySessions(snapshot.sessions).map((row) => row.sessionId)).toEqual([
      'ordinary',
    ]);
    expect(snapshot.sessions.find((row) => row.sessionId === 'group')).toMatchObject({
      conversationKind: 'group',
      isGroup: true,
      participants: ['writer', 'planner'],
    });
  });

  it.each(['runtime-write', 'untrusted-cache'] as const)(
    'drops malformed ownership hints from %s while retaining ordinary session identity',
    (source) => {
      const storage = memoryStorage();
      const malformed = {
        ...session('ordinary', undefined, {
          workspaceKind: 'projectless',
          projectId: null,
          cwd: null,
        }),
        canonicalSessionId: { id: 'SECRET-OWNERSHIP-PAYLOAD' },
        canonicalSessionResolvedId: ['stored-ordinary'],
        discoveryOwner: 'BOT',
        kind: { value: 'group' },
        conversationKind: ['group'],
        isGroup: 'true',
        participants: ['writer', { id: 'SECRET-PARTICIPANT-PAYLOAD' }],
      };
      if (source === 'runtime-write') {
        writeOriaCoreSidebarSessions([malformed as unknown as OriaCoreSessionView], storage);
      } else {
        storage.setItem(
          ORIA_CORE_SIDEBAR_BOOTSTRAP_KEY,
          JSON.stringify({
            version: 3,
            savedAt: 1,
            sessions: [malformed],
            projects: [],
          })
        );
      }

      const snapshot = readOriaCoreSidebarBootstrap(storage)!;
      expect(workbenchDiscoverySessions(snapshot.sessions).map((row) => row.sessionId)).toEqual([
        'ordinary',
      ]);
      for (const field of [
        'canonicalSessionId',
        'canonicalSessionResolvedId',
        'discoveryOwner',
        'kind',
        'conversationKind',
        'isGroup',
        'participants',
      ]) {
        expect(snapshot.sessions[0]).not.toHaveProperty(field);
      }
      expect(storage.getItem(ORIA_CORE_SIDEBAR_BOOTSTRAP_KEY)).not.toContain('SECRET-');
    }
  );

  it('reads a project identity stored by the previous desktop version', () => {
    const storage = memoryStorage();
    writeOriaCoreSidebarProjects([project('one')], storage);
    const snapshot = JSON.parse(storage.getItem(ORIA_CORE_SIDEBAR_BOOTSTRAP_KEY)!);
    const row = snapshot.projects[0];
    row.hermesProjectId = row.oriaCoreProjectId;
    delete row.oriaCoreProjectId;
    storage.removeItem(ORIA_CORE_SIDEBAR_BOOTSTRAP_KEY);
    storage.setItem('new-cc-hermes-sidebar-bootstrap-v1', JSON.stringify(snapshot));
    expect(readOriaCoreSidebarBootstrap(storage)?.projects[0]).toMatchObject({
      id: 'ui-one',
      oriaCoreProjectId: 'one',
    });
  });

  it('round-trips whitelisted session and project identity with explicit UI defaults', () => {
    const storage = memoryStorage();

    writeOriaCoreSidebarSessions([session('one')], storage);
    writeOriaCoreSidebarProjects([project('one')], storage);

    expect(readOriaCoreSidebarBootstrap(storage)).toEqual({
      version: 3,
      savedAt: expect.any(Number),
      sessions: [
        {
          sessionId: 'one',
          storedSessionId: 'stored-one',
          parentSessionId: null,
          title: 'Session one',
          workspaceKind: 'project',
          projectId: 'p-one',
          cwd: '/repo/one',
          profile: 'work',
          updatedAt: '2026-08-20T01:02:03.000Z',
          pinned: true,
          semanticArchive: null,
        },
      ],
      projects: [
        {
          id: 'ui-one',
          oriaCoreProjectId: 'one',
          name: 'Project one',
          rootPath: '/repo/one',
          profile: 'work',
          isAuto: false,
          description: '',
          createdAt: new Date('2026-08-19T00:00:00.000Z'),
          updatedAt: new Date('2026-08-20T01:02:03.000Z'),
          lastOpenedAt: new Date('2026-08-20T01:02:03.000Z'),
        },
      ],
    });
  });

  it('preserves the latest valid counterpart on partial writes', () => {
    const storage = memoryStorage();
    vi.spyOn(Date, 'now')
      .mockReturnValueOnce(100)
      .mockReturnValueOnce(200)
      .mockReturnValueOnce(300);

    writeOriaCoreSidebarProjects([project('old-project')], storage);
    writeOriaCoreSidebarSessions([session('latest-session')], storage);
    expect(readOriaCoreSidebarBootstrap(storage)).toMatchObject({
      savedAt: 200,
      sessions: [{ sessionId: 'latest-session' }],
      projects: [{ id: 'ui-old-project' }],
    });

    writeOriaCoreSidebarProjects([project('latest-project')], storage);
    expect(readOriaCoreSidebarBootstrap(storage)).toMatchObject({
      savedAt: 300,
      sessions: [{ sessionId: 'latest-session' }],
      projects: [{ id: 'ui-latest-project' }],
    });
  });

  it.each([
    ['corrupt JSON', '{'],
    ['wrong version', JSON.stringify({ version: 4, savedAt: 1, sessions: [], projects: [] })],
    ['non-array sessions', JSON.stringify({ version: 3, savedAt: 1, sessions: {}, projects: [] })],
    ['non-array projects', JSON.stringify({ version: 3, savedAt: 1, sessions: [], projects: {} })],
    [
      'missing required session identity',
      JSON.stringify({
        version: 3,
        savedAt: 1,
        sessions: [{ storedSessionId: 'stored', workspaceKind: 'projectless' }],
        projects: [],
      }),
    ],
    [
      'missing required project root',
      JSON.stringify({
        version: 3,
        savedAt: 1,
        sessions: [],
        projects: [{ id: 'project', name: 'Project' }],
      }),
    ],
  ])('removes %s instead of exposing a partial snapshot', (_label, raw) => {
    const storage = memoryStorage();
    const removeItem = vi.spyOn(storage, 'removeItem');
    storage.setItem(ORIA_CORE_SIDEBAR_BOOTSTRAP_KEY, raw);

    expect(readOriaCoreSidebarBootstrap(storage)).toBeNull();
    expect(removeItem).toHaveBeenCalledWith(ORIA_CORE_SIDEBAR_BOOTSTRAP_KEY);
    expect(storage.getItem(ORIA_CORE_SIDEBAR_BOOTSTRAP_KEY)).toBeNull();
  });

  it('persists raw project identity and canonicalizes explicit v3 workspace scope', () => {
    const writerStorage = memoryStorage();
    const readerStorage = memoryStorage();

    writeOriaCoreSidebarSessions(
      [
        session('durable-project', undefined, {
          workspaceKind: 'project',
          projectId: 'p_repo',
          cwd: '/repo',
        }),
      ],
      writerStorage
    );

    expect(JSON.parse(writerStorage.getItem(ORIA_CORE_SIDEBAR_BOOTSTRAP_KEY)!)).toMatchObject({
      version: 3,
      sessions: [{ sessionId: 'durable-project', workspaceKind: 'project', projectId: 'p_repo' }],
    });

    readerStorage.setItem(
      ORIA_CORE_SIDEBAR_BOOTSTRAP_KEY,
      JSON.stringify({
        version: 3,
        savedAt: 7,
        sessions: [
          {
            sessionId: 'legacy-project',
            storedSessionId: 'stored-legacy-project',
            parentSessionId: null,
            title: 'Legacy project',
            workspaceKind: 'project',
            projectId: null,
            cwd: '/legacy-cli-repo',
            profile: 'work',
            updatedAt: null,
            pinned: false,
          },
          {
            sessionId: 'projectless-private-cwd',
            storedSessionId: 'stored-projectless-private-cwd',
            parentSessionId: null,
            title: 'Projectless private cwd',
            workspaceKind: 'projectless',
            projectId: null,
            cwd: '/Users/example',
            profile: 'work',
            updatedAt: null,
            pinned: false,
          },
          {
            sessionId: 'poisoned-projectless',
            storedSessionId: 'stored-poisoned-projectless',
            parentSessionId: null,
            title: 'Poisoned projectless',
            workspaceKind: 'projectless',
            projectId: 'must-not-promote',
            cwd: '/private/cwd',
            profile: 'work',
            updatedAt: null,
            pinned: false,
          },
        ],
        projects: [],
      })
    );

    expect(readOriaCoreSidebarBootstrap(readerStorage)?.sessions).toMatchObject([
      {
        sessionId: 'legacy-project',
        workspaceKind: 'project',
        projectId: null,
        cwd: '/legacy-cli-repo',
      },
      {
        sessionId: 'projectless-private-cwd',
        workspaceKind: 'projectless',
        projectId: null,
        cwd: null,
      },
      {
        sessionId: 'poisoned-projectless',
        workspaceKind: 'projectless',
        projectId: null,
        cwd: null,
      },
    ]);
  });

  it('rejects contradictory scope before cache write without deleting safe rows', () => {
    const storage = memoryStorage();
    const contradictory = session('contradictory', undefined, {
      workspaceKind: 'projectless',
      projectId: 'p_forbidden',
      cwd: '/private/cwd',
    });

    writeOriaCoreSidebarSessions([contradictory, session('safe')], storage);

    expect(readOriaCoreSidebarBootstrap(storage)?.sessions.map((entry) => entry.sessionId)).toEqual(
      ['safe']
    );
  });

  it.each([
    [
      'an absent projectId property',
      () => {
        const missing = session('missing-project-id', undefined, {
          workspaceKind: 'projectless',
          projectId: null,
          cwd: null,
        });
        delete missing.projectId;
        return missing;
      },
    ],
    [
      'projectless scope with a private cwd',
      () =>
        session('projectless-private-cwd', undefined, {
          workspaceKind: 'projectless',
          projectId: null,
          cwd: '/Users/example',
        }),
    ],
  ])('rejects %s on runtime write while retaining an unrelated valid row', (_label, invalid) => {
    const storage = memoryStorage();

    writeOriaCoreSidebarSessions([invalid(), session('safe-sibling')], storage);

    expect(readOriaCoreSidebarBootstrap(storage)?.sessions.map((entry) => entry.sessionId)).toEqual(
      ['safe-sibling']
    );
  });

  it('poisons a provisional workflow when an untrusted projectless row carries cwd', () => {
    const storage = memoryStorage();
    storage.setItem(
      ORIA_CORE_SIDEBAR_BOOTSTRAP_KEY,
      JSON.stringify({
        version: 3,
        savedAt: 1,
        sessions: [
          {
            sessionId: 'private-cwd-root',
            storedSessionId: 'stored-private-cwd-root',
            parentSessionId: null,
            title: 'Private cwd root',
            workspaceKind: 'projectless',
            projectId: null,
            cwd: '/Users/example',
            profile: 'work',
            updatedAt: '2026-08-20T02:00:00.000Z',
            pinned: false,
            workflowId: 'private-cwd-workflow',
            handoffOrdinal: 0,
          },
          {
            sessionId: 'private-cwd-continuation',
            storedSessionId: 'stored-private-cwd-continuation',
            parentSessionId: null,
            title: 'Private cwd continuation',
            workspaceKind: 'projectless',
            projectId: null,
            cwd: null,
            profile: 'work',
            updatedAt: '2026-08-20T01:00:00.000Z',
            pinned: false,
            workflowId: 'private-cwd-workflow',
            handoffId: 'private-cwd-handoff',
            handoffFrom: { profile: 'work', storedSessionId: 'stored-private-cwd-root' },
            handoffOrdinal: 1,
          },
        ],
        projects: [],
      })
    );

    const snapshot = readOriaCoreSidebarBootstrap(storage)!;

    expect(snapshot.sessions).toHaveLength(2);
    expect(snapshot.sessions[0]).toMatchObject({
      sessionId: 'private-cwd-root',
      workspaceKind: 'projectless',
      projectId: null,
      cwd: null,
    });
    expect(
      snapshot.sessions.every(
        (entry) =>
          entry.workflowId === undefined &&
          entry.handoffId === undefined &&
          entry.handoffFrom === undefined &&
          entry.handoffOrdinal === undefined
      )
    ).toBe(true);
  });

  it('preserves an explicit legacy null-id row during a project-only cache update', () => {
    const storage = memoryStorage();
    storage.setItem(
      ORIA_CORE_SIDEBAR_BOOTSTRAP_KEY,
      JSON.stringify({
        version: 3,
        savedAt: 1,
        sessions: [
          {
            sessionId: 'legacy-project',
            storedSessionId: 'stored-legacy-project',
            parentSessionId: null,
            title: 'Legacy project',
            workspaceKind: 'project',
            projectId: null,
            cwd: '/legacy-cli-repo',
            profile: 'work',
            updatedAt: null,
            pinned: false,
          },
        ],
        projects: [],
      })
    );

    writeOriaCoreSidebarProjects([project('fresh-project')], storage);

    expect(readOriaCoreSidebarBootstrap(storage)).toMatchObject({
      sessions: [
        {
          sessionId: 'legacy-project',
          workspaceKind: 'project',
          projectId: null,
          cwd: '/legacy-cli-repo',
        },
      ],
      projects: [{ id: 'ui-fresh-project' }],
    });
  });

  it.each([1, 2])('fails closed on old cache schema v%s', (version) => {
    const storage = memoryStorage();
    storage.setItem(
      ORIA_CORE_SIDEBAR_BOOTSTRAP_KEY,
      JSON.stringify({ version, savedAt: 1, sessions: [], projects: [] })
    );

    expect(readOriaCoreSidebarBootstrap(storage)).toBeNull();
    expect(storage.getItem(ORIA_CORE_SIDEBAR_BOOTSTRAP_KEY)).toBeNull();
  });

  it('serializes only the explicit sidebar whitelist from hostile full objects', () => {
    const storage = memoryStorage();
    const hostileSession = {
      ...session('safe'),
      messages: [{ content: 'SECRET-CONVERSATION-BODY' }],
      body: 'SECRET-BODY',
      prompt: 'SECRET-PROMPT',
      responseBlocks: ['SECRET-RESPONSE'],
      toolPayload: { command: 'SECRET-TOOL-PAYLOAD' },
      attachments: [{ path: 'SECRET-ATTACHMENT' }],
      credentials: { password: 'SECRET-CREDENTIAL' },
      env: { PRIVATE_KEY: 'SECRET-ENV' },
      token: 'SECRET-TOKEN',
      modelSecret: 'SECRET-MODEL',
      unknownNested: { arbitraryTransport: 'SECRET-TRANSPORT' },
      handoffContext: {
        schemaVersion: 1,
        objective: 'SECRET-OBJECTIVE',
        originalRequest: 'SECRET-ORIGINAL-REQUEST',
        facts: ['SECRET-FACT'],
        decisions: [],
        completed: [],
        remaining: [],
        risks: [],
        workspace: null,
        attachments: [],
      },
    } as OriaCoreSessionView;
    const hostileProject = {
      ...project('safe'),
      description: 'SECRET-PROJECT-DESCRIPTION',
      credentials: 'SECRET-PROJECT-CREDENTIALS',
      environment: { TOKEN: 'SECRET-PROJECT-ENV' },
      transport: { payload: 'SECRET-PROJECT-TRANSPORT' },
    } as ProjectItem;

    writeOriaCoreSidebarSessions([hostileSession], storage);
    writeOriaCoreSidebarProjects([hostileProject], storage);

    const serialized = storage.getItem(ORIA_CORE_SIDEBAR_BOOTSTRAP_KEY)!;
    expect(JSON.parse(serialized)).toEqual({
      version: 3,
      savedAt: expect.any(Number),
      sessions: [
        {
          sessionId: 'safe',
          storedSessionId: 'stored-safe',
          parentSessionId: null,
          title: 'Session safe',
          workspaceKind: 'project',
          projectId: 'p-safe',
          cwd: '/repo/safe',
          profile: 'work',
          updatedAt: '2026-08-20T01:02:03.000Z',
          pinned: true,
        },
      ],
      projects: [
        {
          id: 'ui-safe',
          oriaCoreProjectId: 'safe',
          name: 'Project safe',
          rootPath: '/repo/safe',
          profile: 'work',
          isAuto: false,
          createdAt: '2026-08-19T00:00:00.000Z',
          updatedAt: '2026-08-20T01:02:03.000Z',
          lastOpenedAt: '2026-08-20T01:02:03.000Z',
        },
      ],
    });
    for (const secret of [
      'SECRET-CONVERSATION-BODY',
      'SECRET-BODY',
      'SECRET-PROMPT',
      'SECRET-RESPONSE',
      'SECRET-TOOL-PAYLOAD',
      'SECRET-ATTACHMENT',
      'SECRET-CREDENTIAL',
      'SECRET-ENV',
      'SECRET-TOKEN',
      'SECRET-MODEL',
      'SECRET-TRANSPORT',
      'SECRET-OBJECTIVE',
      'SECRET-ORIGINAL-REQUEST',
      'SECRET-FACT',
      'SECRET-PROJECT-DESCRIPTION',
      'SECRET-PROJECT-CREDENTIALS',
      'SECRET-PROJECT-ENV',
      'SECRET-PROJECT-TRANSPORT',
    ]) {
      expect(serialized).not.toContain(secret);
    }
  });

  it('caps newest entries with deterministic ordering', () => {
    const storage = memoryStorage();
    const sessions = Array.from({ length: 510 }, (_, index) =>
      session(`s-${String(index).padStart(3, '0')}`, new Date(index * 1_000).toISOString())
    );
    const projects = Array.from({ length: 110 }, (_, index) =>
      project(`p-${String(index).padStart(3, '0')}`, new Date(index * 1_000))
    );

    writeOriaCoreSidebarSessions(sessions, storage);
    writeOriaCoreSidebarProjects(projects, storage);

    const snapshot = readOriaCoreSidebarBootstrap(storage)!;
    expect(snapshot.sessions).toHaveLength(500);
    expect(snapshot.sessions[0].sessionId).toBe('s-509');
    expect(snapshot.sessions.at(-1)?.sessionId).toBe('s-010');
    expect(snapshot.projects).toHaveLength(100);
    expect(snapshot.projects[0].id).toBe('ui-p-109');
    expect(snapshot.projects.at(-1)?.id).toBe('ui-p-010');
  });

  it('filters hidden child sessions before applying the useful-root cap', () => {
    const storage = memoryStorage();
    const children = Array.from({ length: 510 }, (_, index) =>
      session(
        `child-${String(index).padStart(3, '0')}`,
        new Date(10_000_000 + index).toISOString(),
        {
          parentSessionId: 'root-owner',
          title: `HIDDEN-CHILD-${index}`,
        }
      )
    );
    const roots = Array.from({ length: 505 }, (_, index) =>
      session(`root-${String(index).padStart(3, '0')}`, new Date(index).toISOString(), {
        parentSessionId: null,
      })
    );
    const prefixLookingRoot = session('subagent-looking-root', new Date(20_000_000).toISOString(), {
      parentSessionId: null,
    });

    writeOriaCoreSidebarSessions([...children, ...roots, prefixLookingRoot], storage);

    const raw = storage.getItem(ORIA_CORE_SIDEBAR_BOOTSTRAP_KEY)!;
    const stored = JSON.parse(raw) as { sessions: Array<Record<string, unknown>> };
    const snapshot = readOriaCoreSidebarBootstrap(storage)!;
    expect(stored.sessions).toHaveLength(500);
    expect(stored.sessions.every((entry) => entry.parentSessionId === null)).toBe(true);
    expect(raw).not.toContain('HIDDEN-CHILD');
    expect(snapshot.sessions.some((entry) => entry.sessionId === 'subagent-looking-root')).toBe(
      true
    );
    expect(snapshot.sessions.some((entry) => entry.sessionId.startsWith('child-'))).toBe(false);
    expect(snapshot.sessions.at(-1)?.sessionId).toBe('root-006');
  });

  it('fails closed when old-version cleanup cannot replace unsafe raw bytes', () => {
    const raw = JSON.stringify({
      version: 1,
      savedAt: 42,
      sessions: [
        {
          sessionId: 'legacy-root',
          storedSessionId: 'stored-legacy-root',
          parentSessionId: null,
          title: 'Legacy root',
          workspaceKind: 'projectless',
          cwd: null,
          profile: null,
          updatedAt: null,
          pinned: false,
        },
      ],
      projects: [],
    });
    const removeItem = vi.fn();
    const storage = {
      getItem: () => raw,
      setItem: () => {
        throw new DOMException('denied', 'SecurityError');
      },
      removeItem,
    } as unknown as Storage;

    expect(readOriaCoreSidebarBootstrap(storage)).toBeNull();
    expect(removeItem).toHaveBeenCalledWith(ORIA_CORE_SIDEBAR_BOOTSTRAP_KEY);
  });

  it('does not crash when old-version cleanup is denied', () => {
    const raw = JSON.stringify({ version: 1, savedAt: 42, sessions: [], projects: [] });
    const storage = {
      getItem: () => raw,
      setItem: () => {
        throw new DOMException('rewrite denied', 'SecurityError');
      },
      removeItem: () => {
        throw new DOMException('remove denied', 'SecurityError');
      },
    } as unknown as Storage;

    expect(() => readOriaCoreSidebarBootstrap(storage)).not.toThrow();
    expect(readOriaCoreSidebarBootstrap(storage)).toBeNull();
  });

  it('canonicalizes an over-limit v3 envelope without retaining a truncated workflow', () => {
    const storage = memoryStorage();
    const baseTime = Date.parse('2026-08-20T12:00:00.000Z');
    const sessions = Array.from({ length: 501 }, (_, ordinal) => ({
      sessionId: `raw-chain-${String(ordinal).padStart(3, '0')}`,
      storedSessionId: `stored-raw-chain-${ordinal}`,
      parentSessionId: null,
      title: `Raw chain ${ordinal}`,
      workspaceKind: 'projectless',
      projectId: null,
      cwd: null,
      profile: null,
      updatedAt: new Date(baseTime - ordinal).toISOString(),
      pinned: ordinal === 0,
      workflowId: 'raw-truncated-workflow',
      ...(ordinal === 0
        ? { handoffOrdinal: 0 }
        : {
            handoffId: `raw-handoff-${ordinal}`,
            handoffFrom: {
              profile: null,
              storedSessionId: `stored-raw-chain-${ordinal - 1}`,
            },
            handoffOrdinal: ordinal,
          }),
    }));
    storage.setItem(
      ORIA_CORE_SIDEBAR_BOOTSTRAP_KEY,
      JSON.stringify({ version: 3, savedAt: 84, sessions, projects: [] })
    );

    const snapshot = readOriaCoreSidebarBootstrap(storage);
    const raw = JSON.parse(storage.getItem(ORIA_CORE_SIDEBAR_BOOTSTRAP_KEY)!) as {
      version: number;
      sessions: Array<Record<string, unknown>>;
    };
    expect(snapshot).toMatchObject({ version: 3, savedAt: 84 });
    expect(snapshot?.sessions).toHaveLength(500);
    expect(snapshot?.sessions.every((entry) => entry.workflowId === undefined)).toBe(true);
    expect(raw.version).toBe(3);
    expect(raw.sessions).toHaveLength(500);
    expect(raw.sessions.every((entry) => entry.workflowId === undefined)).toBe(true);
  });

  it.each([-1, 1.5])(
    'canonicalizes v3 handoff ordinal %s without deleting safe base rows',
    (handoffOrdinal) => {
      const storage = memoryStorage();
      const writerStorage = memoryStorage();
      vi.spyOn(Date, 'now').mockReturnValueOnce(91);
      writeOriaCoreSidebarSessions(
        [
          session('raw-invalid-root', '2026-08-20T02:00:00.000Z', {
            storedSessionId: 'stored-raw-invalid-root',
            title: 'Raw invalid root',
            workspaceKind: 'projectless',
            cwd: null,
            profile: null,
            workflowId: 'raw-invalid-workflow',
            handoffId: undefined,
            handoffFrom: undefined,
            handoffOrdinal: 0,
          }),
          session('raw-invalid-continuation', '2026-08-20T01:00:00.000Z', {
            storedSessionId: 'stored-raw-invalid-continuation',
            title: 'Raw invalid continuation',
            workspaceKind: 'projectless',
            cwd: null,
            profile: null,
            pinned: false,
            workflowId: 'raw-invalid-workflow',
            handoffId: 'raw-invalid-handoff',
            handoffFrom: { profile: null, storedSessionId: 'stored-raw-invalid-root' },
            handoffOrdinal,
          }),
        ],
        writerStorage
      );
      storage.setItem(
        ORIA_CORE_SIDEBAR_BOOTSTRAP_KEY,
        JSON.stringify({
          version: 3,
          savedAt: 91,
          sessions: [
            {
              sessionId: 'raw-invalid-root',
              storedSessionId: 'stored-raw-invalid-root',
              parentSessionId: null,
              title: 'Raw invalid root',
              workspaceKind: 'projectless',
              projectId: null,
              cwd: null,
              profile: null,
              updatedAt: '2026-08-20T02:00:00.000Z',
              pinned: true,
              workflowId: 'raw-invalid-workflow',
              handoffOrdinal: 0,
            },
            {
              sessionId: 'raw-invalid-continuation',
              storedSessionId: 'stored-raw-invalid-continuation',
              parentSessionId: null,
              title: 'Raw invalid continuation',
              workspaceKind: 'projectless',
              projectId: null,
              cwd: null,
              profile: null,
              updatedAt: '2026-08-20T01:00:00.000Z',
              pinned: false,
              workflowId: 'raw-invalid-workflow',
              handoffId: 'raw-invalid-handoff',
              handoffFrom: { profile: null, storedSessionId: 'stored-raw-invalid-root' },
              handoffOrdinal,
            },
          ],
          projects: [],
        })
      );

      const snapshot = readOriaCoreSidebarBootstrap(storage);
      const canonicalRaw = storage.getItem(ORIA_CORE_SIDEBAR_BOOTSTRAP_KEY);
      expect(snapshot?.sessions.map((entry) => entry.sessionId)).toEqual([
        'raw-invalid-root',
        'raw-invalid-continuation',
      ]);
      expect(canonicalRaw).not.toBeNull();
      const envelope = JSON.parse(canonicalRaw!) as {
        version: number;
        sessions: Array<Record<string, unknown>>;
      };
      expect(envelope.version).toBe(3);
      expect(envelope.sessions).toHaveLength(2);
      expect(
        envelope.sessions.every(
          (entry) =>
            !('workflowId' in entry) &&
            !('handoffId' in entry) &&
            !('handoffFrom' in entry) &&
            !('handoffOrdinal' in entry)
        )
      ).toBe(true);
      expect(canonicalRaw).toBe(writerStorage.getItem(ORIA_CORE_SIDEBAR_BOOTSTRAP_KEY));
    }
  );

  it.each([
    ['workflow ID', { workflowId: { unsafe: true } }],
    ['handoff ID', { handoffId: 7 }],
    ['handoff source', { handoffFrom: 'not-an-identity' }],
  ])('retains safe rows when optional %s has an unrepresentable type', (_label, malformed) => {
    const storage = memoryStorage();
    const root = session('optional-root', '2026-08-20T02:00:00.000Z', {
      storedSessionId: 'stored-optional-root',
      workflowId: 'optional-workflow',
      handoffId: undefined,
      handoffFrom: undefined,
      handoffOrdinal: 0,
    });
    const continuation = {
      ...session('optional-continuation', '2026-08-20T01:00:00.000Z', {
        storedSessionId: 'stored-optional-continuation',
        workflowId: 'optional-workflow',
        handoffId: 'optional-handoff',
        handoffFrom: { profile: 'work', storedSessionId: 'stored-optional-root' },
        handoffOrdinal: 1,
      }),
      ...malformed,
    } as unknown as OriaCoreSessionView;

    writeOriaCoreSidebarSessions([root, continuation], storage);

    const snapshot = readOriaCoreSidebarBootstrap(storage);
    const envelope = JSON.parse(storage.getItem(ORIA_CORE_SIDEBAR_BOOTSTRAP_KEY)!) as {
      sessions: Array<Record<string, unknown>>;
    };
    expect(snapshot?.sessions.map((entry) => entry.sessionId)).toEqual([
      'optional-root',
      'optional-continuation',
    ]);
    expect(envelope.sessions).toHaveLength(2);
    expect(envelope.sessions.every((entry) => entry.workflowId === undefined)).toBe(true);
  });

  it.each([
    [
      'an unknowable workflow association',
      () => [
        session('poison-root', '2026-08-20T03:00:00.000Z', {
          storedSessionId: 'stored-poison-root',
          workflowId: 'poison-workflow',
          handoffId: undefined,
          handoffFrom: undefined,
          handoffOrdinal: 0,
        }),
        {
          ...session('unknown-workflow-member', '2026-08-20T02:00:00.000Z', {
            storedSessionId: 'stored-unknown-workflow-member',
            handoffId: 'unknown-workflow-handoff',
            handoffFrom: { profile: 'work', storedSessionId: 'stored-poison-root' },
            handoffOrdinal: 1,
          }),
          workflowId: { malformed: true },
        } as unknown as OriaCoreSessionView,
        session('residual-continuation', '2026-08-20T01:00:00.000Z', {
          storedSessionId: 'stored-residual-continuation',
          workflowId: 'poison-workflow',
          handoffId: 'residual-handoff',
          handoffFrom: { profile: 'work', storedSessionId: 'stored-poison-root' },
          handoffOrdinal: 1,
        }),
      ],
      ['poison-root', 'unknown-workflow-member', 'residual-continuation'],
    ],
    [
      'an invalid handoff ID on ordinal zero',
      () => [
        {
          ...session('invalid-id-root', '2026-08-20T02:00:00.000Z', {
            storedSessionId: 'stored-invalid-id-root',
            workflowId: 'invalid-id-workflow',
            handoffFrom: undefined,
            handoffOrdinal: 0,
          }),
          handoffId: 7,
        } as unknown as OriaCoreSessionView,
        session('invalid-id-continuation', '2026-08-20T01:00:00.000Z', {
          storedSessionId: 'stored-invalid-id-continuation',
          workflowId: 'invalid-id-workflow',
          handoffId: 'valid-continuation-handoff',
          handoffFrom: { profile: 'work', storedSessionId: 'stored-invalid-id-root' },
          handoffOrdinal: 1,
        }),
      ],
      ['invalid-id-root', 'invalid-id-continuation'],
    ],
    [
      'an invalid handoff source on ordinal zero',
      () => [
        {
          ...session('invalid-source-root', '2026-08-20T02:00:00.000Z', {
            storedSessionId: 'stored-invalid-source-root',
            workflowId: 'invalid-source-workflow',
            handoffId: undefined,
            handoffOrdinal: 0,
          }),
          handoffFrom: 'not-an-identity',
        } as unknown as OriaCoreSessionView,
        session('invalid-source-continuation', '2026-08-20T01:00:00.000Z', {
          storedSessionId: 'stored-invalid-source-continuation',
          workflowId: 'invalid-source-workflow',
          handoffId: 'valid-source-continuation-handoff',
          handoffFrom: { profile: 'work', storedSessionId: 'stored-invalid-source-root' },
          handoffOrdinal: 1,
        }),
      ],
      ['invalid-source-root', 'invalid-source-continuation'],
    ],
    [
      'a numeric-zero workflow association',
      () => [
        session('falsy-root', '2026-08-20T03:00:00.000Z', {
          storedSessionId: 'stored-falsy-root',
          workflowId: 'falsy-residual-workflow',
          handoffId: undefined,
          handoffFrom: undefined,
          handoffOrdinal: 0,
        }),
        session('falsy-continuation', '2026-08-20T02:00:00.000Z', {
          storedSessionId: 'stored-falsy-continuation',
          workflowId: 'falsy-residual-workflow',
          handoffId: 'falsy-residual-handoff',
          handoffFrom: { profile: 'work', storedSessionId: 'stored-falsy-root' },
          handoffOrdinal: 1,
        }),
        {
          ...session('zero-workflow-evidence', '2026-08-20T01:00:00.000Z', {
            handoffId: undefined,
            handoffFrom: undefined,
            handoffOrdinal: undefined,
          }),
          workflowId: 0,
        } as unknown as OriaCoreSessionView,
      ],
      ['falsy-root', 'falsy-continuation', 'zero-workflow-evidence'],
    ],
    [
      'a numeric-zero handoff ID on ordinal zero',
      () => [
        {
          ...session('zero-id-root', '2026-08-20T02:00:00.000Z', {
            storedSessionId: 'stored-zero-id-root',
            workflowId: 'zero-id-workflow',
            handoffFrom: undefined,
            handoffOrdinal: 0,
          }),
          handoffId: 0,
        } as unknown as OriaCoreSessionView,
        session('zero-id-continuation', '2026-08-20T01:00:00.000Z', {
          storedSessionId: 'stored-zero-id-continuation',
          workflowId: 'zero-id-workflow',
          handoffId: 'zero-id-valid-handoff',
          handoffFrom: { profile: 'work', storedSessionId: 'stored-zero-id-root' },
          handoffOrdinal: 1,
        }),
      ],
      ['zero-id-root', 'zero-id-continuation'],
    ],
    [
      'a null handoff source on ordinal zero',
      () => [
        {
          ...session('null-source-root', '2026-08-20T02:00:00.000Z', {
            storedSessionId: 'stored-null-source-root',
            workflowId: 'null-source-workflow',
            handoffId: undefined,
            handoffOrdinal: 0,
          }),
          handoffFrom: null,
        } as unknown as OriaCoreSessionView,
        session('null-source-continuation', '2026-08-20T01:00:00.000Z', {
          storedSessionId: 'stored-null-source-continuation',
          workflowId: 'null-source-workflow',
          handoffId: 'null-source-valid-handoff',
          handoffFrom: { profile: 'work', storedSessionId: 'stored-null-source-root' },
          handoffOrdinal: 1,
        }),
      ],
      ['null-source-root', 'null-source-continuation'],
    ],
    [
      'a false workflow association',
      () => [
        session('false-root', '2026-08-20T03:00:00.000Z', {
          storedSessionId: 'stored-false-root',
          workflowId: 'false-residual-workflow',
          handoffId: undefined,
          handoffFrom: undefined,
          handoffOrdinal: 0,
        }),
        session('false-continuation', '2026-08-20T02:00:00.000Z', {
          storedSessionId: 'stored-false-continuation',
          workflowId: 'false-residual-workflow',
          handoffId: 'false-residual-handoff',
          handoffFrom: { profile: 'work', storedSessionId: 'stored-false-root' },
          handoffOrdinal: 1,
        }),
        {
          ...session('false-workflow-evidence', '2026-08-20T01:00:00.000Z', {
            handoffId: undefined,
            handoffFrom: undefined,
            handoffOrdinal: undefined,
          }),
          workflowId: false,
        } as unknown as OriaCoreSessionView,
      ],
      ['false-root', 'false-continuation', 'false-workflow-evidence'],
    ],
    [
      'an empty handoff ID on ordinal zero',
      () => [
        session('empty-id-root', '2026-08-20T02:00:00.000Z', {
          storedSessionId: 'stored-empty-id-root',
          workflowId: 'empty-id-workflow',
          handoffId: '',
          handoffFrom: undefined,
          handoffOrdinal: 0,
        }),
        session('empty-id-continuation', '2026-08-20T01:00:00.000Z', {
          storedSessionId: 'stored-empty-id-continuation',
          workflowId: 'empty-id-workflow',
          handoffId: 'empty-id-valid-handoff',
          handoffFrom: { profile: 'work', storedSessionId: 'stored-empty-id-root' },
          handoffOrdinal: 1,
        }),
      ],
      ['empty-id-root', 'empty-id-continuation'],
    ],
  ])(
    'poisons provisional grouping for %s while writer and v3 reader retain equal ordinary bytes',
    (_label, createSessions, expectedIds) => {
      const writerStorage = memoryStorage();
      const readerStorage = memoryStorage();
      const sessions = createSessions();
      vi.spyOn(Date, 'now').mockReturnValueOnce(123);
      writeOriaCoreSidebarSessions(sessions, writerStorage);
      readerStorage.setItem(
        ORIA_CORE_SIDEBAR_BOOTSTRAP_KEY,
        JSON.stringify({ version: 3, savedAt: 123, sessions, projects: [] })
      );

      const snapshot = readOriaCoreSidebarBootstrap(readerStorage);
      const writerRaw = writerStorage.getItem(ORIA_CORE_SIDEBAR_BOOTSTRAP_KEY);
      const readerRaw = readerStorage.getItem(ORIA_CORE_SIDEBAR_BOOTSTRAP_KEY);
      expect(snapshot?.sessions.map((entry) => entry.sessionId)).toEqual(expectedIds);
      expect(readerRaw).toBe(writerRaw);
      const envelope = JSON.parse(readerRaw!) as {
        sessions: Array<Record<string, unknown>>;
      };
      expect(envelope.sessions).toHaveLength(expectedIds.length);
      expect(
        envelope.sessions.every(
          (entry) =>
            !('workflowId' in entry) &&
            !('handoffId' in entry) &&
            !('handoffFrom' in entry) &&
            !('handoffOrdinal' in entry)
        )
      ).toBe(true);
    }
  );

  it('uses locale-independent identity ordering when useful timestamps tie', () => {
    const storage = memoryStorage();
    const tiedSessionTime = '2026-08-20T01:02:03.000Z';
    const tiedProjectTime = new Date(tiedSessionTime);

    writeOriaCoreSidebarSessions(
      [session('a-lower', tiedSessionTime), session('Z-upper', tiedSessionTime)],
      storage
    );
    writeOriaCoreSidebarProjects(
      [project('a-lower', tiedProjectTime), project('Z-upper', tiedProjectTime)],
      storage
    );

    const snapshot = readOriaCoreSidebarBootstrap(storage)!;
    expect(snapshot.sessions.map((entry) => entry.sessionId)).toEqual(['Z-upper', 'a-lower']);
    expect(snapshot.projects.map((entry) => entry.id)).toEqual(['ui-Z-upper', 'ui-a-lower']);
  });

  it('authoritative empty writes replace stale arrays and preserve the other side', () => {
    const storage = memoryStorage();
    writeOriaCoreSidebarSessions([session('stale-session')], storage);
    writeOriaCoreSidebarProjects([project('stale-project')], storage);

    writeOriaCoreSidebarSessions([], storage);
    expect(readOriaCoreSidebarBootstrap(storage)).toMatchObject({
      sessions: [],
      projects: [{ id: 'ui-stale-project' }],
    });

    writeOriaCoreSidebarProjects([], storage);
    expect(readOriaCoreSidebarBootstrap(storage)).toMatchObject({ sessions: [], projects: [] });
  });

  it('fails closed when storage access or a hostile field getter throws', () => {
    const unavailable = {
      getItem: () => {
        throw new DOMException('denied', 'SecurityError');
      },
      removeItem: () => {
        throw new DOMException('denied', 'SecurityError');
      },
    } as unknown as Storage;
    const quota = {
      getItem: () => null,
      setItem: () => {
        throw new DOMException('full', 'QuotaExceededError');
      },
    } as unknown as Storage;
    const hostile = {
      get sessionId() {
        throw new Error('getter denied');
      },
    } as unknown as OriaCoreSessionView;

    expect(() => readOriaCoreSidebarBootstrap(unavailable)).not.toThrow();
    expect(readOriaCoreSidebarBootstrap(unavailable)).toBeNull();
    expect(() => writeOriaCoreSidebarSessions([session('safe')], quota)).not.toThrow();
    expect(() => writeOriaCoreSidebarSessions([hostile], memoryStorage())).not.toThrow();
  });

  it.each([
    ['savedAt', (value: Record<string, unknown>) => void (value.savedAt = Number.NaN)],
    [
      'session updatedAt',
      (value: Record<string, unknown>) =>
        void ((value.sessions as Array<Record<string, unknown>>)[0]!.updatedAt = 'not-a-date'),
    ],
    [
      'project createdAt',
      (value: Record<string, unknown>) =>
        void ((value.projects as Array<Record<string, unknown>>)[0]!.createdAt = 'not-a-date'),
    ],
    [
      'project updatedAt',
      (value: Record<string, unknown>) =>
        void ((value.projects as Array<Record<string, unknown>>)[0]!.updatedAt = 'not-a-date'),
    ],
    [
      'project lastOpenedAt',
      (value: Record<string, unknown>) =>
        void ((value.projects as Array<Record<string, unknown>>)[0]!.lastOpenedAt = 'not-a-date'),
    ],
  ])('removes a snapshot with invalid %s metadata', (_label, invalidate) => {
    const storage = memoryStorage();
    writeOriaCoreSidebarSessions([session('valid')], storage);
    writeOriaCoreSidebarProjects([project('valid')], storage);
    const envelope = JSON.parse(storage.getItem(ORIA_CORE_SIDEBAR_BOOTSTRAP_KEY)!) as Record<
      string,
      unknown
    >;
    invalidate(envelope);
    storage.setItem(ORIA_CORE_SIDEBAR_BOOTSTRAP_KEY, JSON.stringify(envelope));

    expect(readOriaCoreSidebarBootstrap(storage)).toBeNull();
    expect(storage.getItem(ORIA_CORE_SIDEBAR_BOOTSTRAP_KEY)).toBeNull();
  });

  it('returns null when invalid-key cleanup itself is denied', () => {
    const storage = {
      getItem: () => '{corrupt',
      removeItem: () => {
        throw new DOMException('denied', 'SecurityError');
      },
    } as unknown as Storage;

    expect(() => readOriaCoreSidebarBootstrap(storage)).not.toThrow();
    expect(readOriaCoreSidebarBootstrap(storage)).toBeNull();
  });

  it('contains stringify failures and hostile project getters without a partial write', () => {
    const storage = memoryStorage();
    writeOriaCoreSidebarSessions([session('preserved')], storage);
    const before = storage.getItem(ORIA_CORE_SIDEBAR_BOOTSTRAP_KEY);
    vi.spyOn(Date, 'now').mockReturnValueOnce(1n as unknown as number);

    expect(() => writeOriaCoreSidebarProjects([project('stringify')], storage)).not.toThrow();
    expect(storage.getItem(ORIA_CORE_SIDEBAR_BOOTSTRAP_KEY)).toBe(before);

    const hostileProject = {
      get createdAt() {
        throw new Error('project getter denied');
      },
    } as unknown as ProjectItem;
    expect(() => writeOriaCoreSidebarProjects([hostileProject], storage)).not.toThrow();
    expect(storage.getItem(ORIA_CORE_SIDEBAR_BOOTSTRAP_KEY)).toBe(before);
  });

  it('does not resurrect a corrupt counterpart during a new partial write', () => {
    const storage = memoryStorage();
    storage.setItem(ORIA_CORE_SIDEBAR_BOOTSTRAP_KEY, '{corrupt');

    writeOriaCoreSidebarSessions([session('fresh')], storage);

    expect(readOriaCoreSidebarBootstrap(storage)).toMatchObject({
      sessions: [{ sessionId: 'fresh' }],
      projects: [],
    });
  });
});
