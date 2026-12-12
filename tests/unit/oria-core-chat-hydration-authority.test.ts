import { describe, expect, it, vi } from 'vitest';

import { useOriaCoreChat } from '../../src/modules/oria-shell/hooks/useOriaCoreChat';
import {
  projectOriaCoreModelCatalog,
  type OriaCoreModelCatalog,
} from '../../src/modules/oria-shell/model/oriaCoreModelCatalog';

interface HydrationAuthority {
  hydrate<T>(input: {
    sessionId: string;
    workspaceKind(): 'project' | 'projectless';
    isCurrent(): boolean;
    activateSession(): Promise<void>;
    loadHistory(): Promise<T>;
    expectedCwd(): string | null | undefined;
    activeSessionId(): string | null;
    commit(history: T, cwd: string | null): void;
  }): Promise<'success' | 'stale'>;
}

interface SessionActionAuthority {
  rename(sessionId: string, title: string): Promise<boolean>;
  togglePinned(sessionId: string): Promise<boolean>;
  export(sessionId: string): Promise<boolean>;
}

interface SessionCreationAuthority {
  create(
    workspace:
      | { workspaceKind: 'project'; projectId: string; cwd: string; profile?: string | null }
      | { workspaceKind: 'projectless'; profile?: string | null },
    options?: {
      modelOverride?: {
        catalog: OriaCoreModelCatalog;
        identity: { provider: string; model: string };
      };
    },
    intent?: { generation: number; isCurrent(generation: number): boolean }
  ): Promise<{
    sessionId: string;
    storedSessionId: string;
    workspaceKind: 'project' | 'projectless';
    projectId: string | null;
    cwd: string | null;
    profile: string | null;
  }>;
}

type HydrationAuthorityConstructor = new (ports: {
  activateWorkspace(sessionId: string): Promise<{ ok: true; cwd: string }>;
}) => HydrationAuthority;

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (cause: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

async function authorityConstructor() {
  const module =
    (await import('../../src/modules/oria-shell/hooks/useOriaCoreChat')) as unknown as {
      OriaCoreSessionHydrationAuthority: HydrationAuthorityConstructor;
    };
  return module.OriaCoreSessionHydrationAuthority;
}

async function actionAuthority(ports: {
  getPinned(sessionId: string): boolean | undefined;
  updateSessionMetadata(
    sessionId: string,
    patch: { title?: string; pinned?: boolean }
  ): Promise<void>;
  exportSession(sessionId: string): Promise<{
    cancelled: boolean;
    filePath: string | null;
    error?: string;
  }>;
  refreshSessions(): Promise<unknown>;
  reportError(message: string | null): void;
}): Promise<SessionActionAuthority> {
  const module = await import('../../src/modules/oria-shell/hooks/useOriaCoreChat');
  return new module.OriaCoreSessionActionAuthority(ports);
}

describe('Hermes chat hydration authority', () => {
  it('does not move the active workspace when candidate history rejects', async () => {
    const Authority = await authorityConstructor();
    let activeSessionId = 'A';
    let projectionSessionId = 'A';
    let workspaceSessionId = 'A';
    const activateWorkspace = vi.fn(async (sessionId: string) => {
      workspaceSessionId = sessionId;
      return { ok: true as const, cwd: `/workspace-${sessionId.toLowerCase()}` };
    });
    const authority = new Authority({ activateWorkspace });

    await expect(
      authority.hydrate({
        sessionId: 'B',
        workspaceKind: () => 'project',
        isCurrent: () => true,
        activateSession: vi.fn(async () => undefined),
        loadHistory: vi.fn(async () => {
          throw new Error('B history failed');
        }),
        expectedCwd: () => null,
        activeSessionId: () => activeSessionId,
        commit: (_history, _cwd) => {
          activeSessionId = 'B';
          projectionSessionId = 'B';
        },
      })
    ).rejects.toThrow('B history failed');

    expect(activateWorkspace).not.toHaveBeenCalled();
    expect(workspaceSessionId).toBe('A');
    expect(projectionSessionId).toBe('A');
  });

  it('retains exact cwd checks for project sessions', async () => {
    const Authority = await authorityConstructor();
    const activateWorkspace = vi.fn(async (sessionId: string) => ({
      ok: true as const,
      cwd: sessionId === 'B' ? '/workspace/actual' : '/workspace-a',
    }));
    const commit = vi.fn();
    const authority = new Authority({ activateWorkspace });

    await expect(
      authority.hydrate({
        sessionId: 'B',
        workspaceKind: () => 'project',
        isCurrent: () => true,
        activateSession: vi.fn(async () => undefined),
        loadHistory: vi.fn(async () => []),
        expectedCwd: () => '/workspace/expected',
        activeSessionId: () => 'A',
        commit,
      })
    ).rejects.toThrow(
      'Oria Core returned workspace /workspace/actual; expected /workspace/expected.'
    );

    expect(activateWorkspace).toHaveBeenNthCalledWith(1, 'B');
    expect(activateWorkspace).toHaveBeenNthCalledWith(2, 'A');
    expect(commit).not.toHaveBeenCalled();
  });

  it('restores A before a newer C switch when stale B workspace activation completes', async () => {
    const Authority = await authorityConstructor();
    const workspaceB = deferred<{ ok: true; cwd: string }>();
    let currentIntent = 'B';
    let activeSessionId = 'A';
    let projectionSessionId = 'A';
    let projectedTools = ['tool-A'];
    let workspaceSessionId = 'A';
    const calls: string[] = [];
    const activateWorkspace = vi.fn(async (sessionId: string) => {
      calls.push(sessionId);
      if (sessionId === 'B') {
        const result = await workspaceB.promise;
        workspaceSessionId = sessionId;
        return result;
      }
      workspaceSessionId = sessionId;
      return { ok: true as const, cwd: `/workspace-${sessionId.toLowerCase()}` };
    });
    const authority = new Authority({ activateWorkspace });
    const hydrate = (sessionId: string) =>
      authority.hydrate({
        sessionId,
        workspaceKind: () => 'project',
        isCurrent: () => currentIntent === sessionId,
        activateSession: vi.fn(async () => undefined),
        loadHistory: vi.fn(async () => ({ tools: [`tool-${sessionId}`] })),
        expectedCwd: () => null,
        activeSessionId: () => activeSessionId,
        commit: (history, _cwd) => {
          activeSessionId = sessionId;
          projectionSessionId = sessionId;
          projectedTools = history.tools;
        },
      });

    const hydrationB = hydrate('B');
    await vi.waitFor(() => expect(calls).toEqual(['B']));
    currentIntent = 'C';
    const hydrationC = hydrate('C');

    workspaceB.resolve({ ok: true, cwd: '/workspace-b' });
    await expect(hydrationB).resolves.toBe('stale');
    await expect(hydrationC).resolves.toBe('success');

    expect(calls).toEqual(['B', 'A', 'C']);
    expect(workspaceSessionId).toBe('C');
    expect(projectionSessionId).toBe('C');
    expect(projectedTools).toEqual(['tool-C']);
  });

  it('hydrates projectless sessions without moving the Electron workspace', async () => {
    const Authority = await authorityConstructor();
    const activateWorkspace = vi.fn();
    const activateSession = vi.fn(async () => undefined);
    const history = [{ role: 'assistant', content: 'Hello' }];
    const loadHistory = vi.fn(async () => history);
    const commit = vi.fn();
    const authority = new Authority({ activateWorkspace });

    await expect(
      authority.hydrate({
        sessionId: 'projectless',
        workspaceKind: () => 'projectless',
        isCurrent: () => true,
        activateSession,
        loadHistory,
        expectedCwd: () => null,
        activeSessionId: () => 'project',
        commit,
      })
    ).resolves.toBe('success');

    expect(activateSession).toHaveBeenCalledOnce();
    expect(loadHistory).toHaveBeenCalledOnce();
    expect(activateWorkspace).not.toHaveBeenCalled();
    expect(commit).toHaveBeenCalledWith(history, null);
  });
});

describe('Oria Core session action authority', () => {
  it('refreshes authoritative sessions only after rename and pin mutations succeed', async () => {
    const calls: unknown[] = [];
    const authority = await actionAuthority({
      getPinned: () => true,
      updateSessionMetadata: vi.fn(async (sessionId, patch) => {
        calls.push(['update', sessionId, patch]);
      }),
      exportSession: vi.fn(),
      refreshSessions: vi.fn(async () => {
        calls.push(['refresh']);
      }),
      reportError: vi.fn((message) => calls.push(['error', message])),
    });

    await expect(authority.rename('s1', 'Renamed')).resolves.toBe(true);
    await expect(authority.togglePinned('s1')).resolves.toBe(true);

    expect(calls).toEqual([
      ['error', null],
      ['update', 's1', { title: 'Renamed' }],
      ['refresh'],
      ['error', null],
      ['update', 's1', { pinned: false }],
      ['refresh'],
    ]);
  });

  it('keeps existing projection on mutation failure and reports export errors', async () => {
    const refreshSessions = vi.fn();
    const reportError = vi.fn();
    const authority = await actionAuthority({
      getPinned: () => false,
      updateSessionMetadata: vi.fn(async () => {
        throw new Error('metadata failed');
      }),
      exportSession: vi.fn(async () => ({
        cancelled: false,
        filePath: null,
        error: 'write failed',
      })),
      refreshSessions,
      reportError,
    });

    await expect(authority.togglePinned('s1')).resolves.toBe(false);
    await expect(authority.export('s1')).resolves.toBe(false);
    expect(refreshSessions).not.toHaveBeenCalled();
    expect(reportError).toHaveBeenCalledWith('metadata failed');
    expect(reportError).toHaveBeenCalledWith('write failed');
  });
});

describe('Oria Core session creation authority', () => {
  const committedCatalog = {
    profile: 'work',
    current: { provider: 'anthropic', model: 'claude-default' },
    sessionCurrent: null,
    deferred: null,
    refreshedAt: '2026-08-16T04:05:06.000Z',
    providers: [
      {
        slug: 'anthropic',
        name: 'Anthropic',
        source: 'builtin' as const,
        configured: true,
        authenticated: true,
        available: true,
        current: true,
        userDefined: false,
        authKind: 'api_key' as const,
        warning: null,
        models: [
          {
            provider: 'anthropic',
            model: 'claude-default',
            name: 'Claude Default',
            featured: true,
            supportsFast: true,
            supportsReasoning: true,
            contextWindow: 200_000,
            inputPrice: 3,
            outputPrice: 15,
            warning: null,
          },
        ],
      },
    ],
  } satisfies OriaCoreModelCatalog;

  it('exposes an explicit workspace request creation API', () => {
    // @ts-expect-error Session creation must not accept an implicit cwd string.
    const workspace: Parameters<ReturnType<typeof useOriaCoreChat>['createSession']>[0] = '/repo';

    expect(workspace).toBe('/repo');
  });

  it('keeps raw provider and model fields out of the public hook creation options', () => {
    // @ts-expect-error Hermes callers must provide a catalog-bound modelOverride instead.
    const options: NonNullable<Parameters<ReturnType<typeof useOriaCoreChat>['createSession']>[1]> =
      {
        provider: 'anthropic',
        model: 'claude-default',
      };

    expect(options).toEqual({ provider: 'anthropic', model: 'claude-default' });
  });

  it('omits provider and model by default while returning exact normalized sessions', async () => {
    const createSession = vi
      .fn()
      .mockResolvedValueOnce({
        sessionId: 'public-work',
        storedSessionId: 'stored-work',
        workspaceKind: 'project',
        projectId: 'p_work',
        cwd: '/repo/work',
      })
      .mockResolvedValueOnce({
        sessionId: 'public-launch',
        storedSessionId: 'stored-launch',
        workspaceKind: 'project',
        projectId: 'p_launch',
        cwd: '/repo/launch',
        profile: null,
      })
      .mockResolvedValueOnce({
        sessionId: 'public-forged',
        storedSessionId: 'stored-forged',
        workspaceKind: 'projectless',
        projectId: null,
        cwd: null,
        profile: null,
      });
    const module = await import('../../src/modules/oria-shell/hooks/useOriaCoreChat');
    const Authority = module.OriaCoreSessionCreationAuthority as unknown as new (ports: {
      createSession(input: {
        workspaceKind: 'project' | 'projectless';
        projectId?: string;
        cwd: string;
        profile?: string;
        model?: string;
        provider?: string;
      }): Promise<{
        sessionId: string;
        storedSessionId: string;
        workspaceKind: 'project' | 'projectless';
        projectId: string | null;
        cwd: string | null;
        profile?: string | null;
      }>;
    }) => SessionCreationAuthority;
    const authority = new Authority({ createSession });

    const createdSessions = [
      await authority.create({
        workspaceKind: 'project',
        projectId: 'p_work',
        cwd: '/repo/work',
        profile: 'work',
      }),
      await authority.create({
        workspaceKind: 'project',
        projectId: 'p_launch',
        cwd: '/repo/launch',
        profile: null,
      }),
      await authority.create({ workspaceKind: 'projectless' }, {
        fast: true,
        provider: 'legacy-provider',
        model: 'legacy-model',
      } as never),
    ];

    expect(createSession.mock.calls).toEqual([
      [{ workspaceKind: 'project', projectId: 'p_work', cwd: '/repo/work', profile: 'work' }],
      [{ workspaceKind: 'project', projectId: 'p_launch', cwd: '/repo/launch' }],
      [{ workspaceKind: 'projectless', fast: true }],
    ]);
    expect(createdSessions).toEqual([
      {
        sessionId: 'public-work',
        storedSessionId: 'stored-work',
        workspaceKind: 'project',
        projectId: 'p_work',
        cwd: '/repo/work',
        profile: 'work',
      },
      {
        sessionId: 'public-launch',
        storedSessionId: 'stored-launch',
        workspaceKind: 'project',
        projectId: 'p_launch',
        cwd: '/repo/launch',
        profile: null,
      },
      {
        sessionId: 'public-forged',
        storedSessionId: 'stored-forged',
        workspaceKind: 'projectless',
        projectId: null,
        cwd: null,
        profile: null,
      },
    ]);
  });

  it('creates and returns a projectless session with no workspace cwd', async () => {
    const createSession = vi.fn(async () => ({
      sessionId: 'public-projectless',
      storedSessionId: 'stored-projectless',
      workspaceKind: 'projectless' as const,
      projectId: null,
      cwd: null,
    }));
    const module = await import('../../src/modules/oria-shell/hooks/useOriaCoreChat');
    const Authority = module.OriaCoreSessionCreationAuthority as unknown as new (ports: {
      createSession(input: {
        workspaceKind: 'project' | 'projectless';
        cwd?: string;
        model?: string;
      }): Promise<{
        sessionId: string;
        storedSessionId: string;
        workspaceKind: 'projectless';
        projectId: null;
        cwd: string | null;
      }>;
    }) => SessionCreationAuthority;
    const authority = new Authority({ createSession });

    const created = await authority.create({ workspaceKind: 'projectless' });

    expect(createSession).toHaveBeenCalledWith({ workspaceKind: 'projectless' });
    expect(created).toEqual({
      sessionId: 'public-projectless',
      storedSessionId: 'stored-projectless',
      workspaceKind: 'projectless',
      projectId: null,
      cwd: null,
      profile: null,
    });
  });

  it('forwards an exact committed-catalog override only for its current create intent', async () => {
    const createSession = vi.fn(async () => ({
      sessionId: 'public-work',
      storedSessionId: 'stored-work',
      cwd: null,
    }));
    const module = await import('../../src/modules/oria-shell/hooks/useOriaCoreChat');
    const Authority = module.OriaCoreSessionCreationAuthority as unknown as new (ports: {
      createSession: typeof createSession;
    }) => SessionCreationAuthority;
    const authority = new Authority({ createSession });

    await authority.create(
      { workspaceKind: 'projectless', profile: 'work' },
      {
        modelOverride: {
          catalog: committedCatalog,
          identity: { provider: 'anthropic', model: 'claude-default' },
        },
      },
      { generation: 7, isCurrent: (generation) => generation === 7 }
    );

    expect(createSession).toHaveBeenCalledWith({
      workspaceKind: 'projectless',
      profile: 'work',
      provider: 'anthropic',
      model: 'claude-default',
    });
  });

  it('rejects a forged legacy slug and an invalidated create generation before IPC', async () => {
    const createSession = vi.fn();
    const module = await import('../../src/modules/oria-shell/hooks/useOriaCoreChat');
    const Authority = module.OriaCoreSessionCreationAuthority as unknown as new (ports: {
      createSession: typeof createSession;
    }) => SessionCreationAuthority;
    const authority = new Authority({ createSession });

    await expect(
      authority.create(
        { workspaceKind: 'projectless', profile: 'work' },
        {
          modelOverride: {
            catalog: committedCatalog,
            identity: {
              provider: 'openai-compatible-1784802071250',
              model: 'mimo-v2.5',
            },
          },
        },
        { generation: 8, isCurrent: () => true }
      )
    ).rejects.toThrow('fresh committed Profile catalog');
    await expect(
      authority.create(
        { workspaceKind: 'projectless', profile: 'work' },
        {
          modelOverride: {
            catalog: committedCatalog,
            identity: { provider: 'anthropic', model: 'claude-default' },
          },
        },
        { generation: 9, isCurrent: () => false }
      )
    ).rejects.toThrow('create intent');
    expect(createSession).not.toHaveBeenCalled();
  });

  it('rejects a missing catalog identity stand-in modelOverride before IPC', async () => {
    const createSession = vi.fn();
    const module = await import('../../src/modules/oria-shell/hooks/useOriaCoreChat');
    const Authority = module.OriaCoreSessionCreationAuthority as unknown as new (ports: {
      createSession: typeof createSession;
    }) => SessionCreationAuthority;
    const authority = new Authority({ createSession });
    // 与产品同一投影路径：缺失 sessionCurrent 在 anthropic 下合成 stand-in（D-4）。
    const standInCatalog = projectOriaCoreModelCatalog({
      ...committedCatalog,
      sessionCurrent: { provider: 'anthropic', model: 'claude-gone' },
    });

    await expect(
      authority.create(
        { workspaceKind: 'projectless', profile: 'work' },
        {
          modelOverride: {
            catalog: standInCatalog,
            identity: { provider: 'anthropic', model: 'claude-gone' },
          },
        },
        { generation: 11, isCurrent: () => true }
      )
    ).rejects.toThrow('fresh committed Profile catalog');
    expect(createSession).not.toHaveBeenCalled();
  });

  it('rejects invalidated capability-only create options before IPC', async () => {
    const createSession = vi.fn(async () => ({
      sessionId: 'public-work',
      storedSessionId: 'stored-work',
      cwd: null,
    }));
    const module = await import('../../src/modules/oria-shell/hooks/useOriaCoreChat');
    const Authority = module.OriaCoreSessionCreationAuthority as unknown as new (ports: {
      createSession: typeof createSession;
    }) => SessionCreationAuthority;
    const authority = new Authority({ createSession });

    await expect(
      authority.create(
        { workspaceKind: 'projectless', profile: 'work' },
        { fast: true, reasoningEffort: 'none' },
        { generation: 10, isCurrent: () => false }
      )
    ).rejects.toThrow('create intent');
    expect(createSession).not.toHaveBeenCalled();
  });
});
