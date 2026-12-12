import { useAppStore } from '../../src/stores/useAppStore';
import { act, create, type RenderedTree } from '../helpers/render-tree';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useOriaCoreChat } from '../../src/modules/oria-shell/hooks/useOriaCoreChat';
import type {
  OriaCoreRuntimeStatusView,
  OriaCoreSessionView,
  OriaCoreHistoryMessageView,
} from '../../src/modules/oria-shell/model/types';

const originalSettings = useAppStore.getState().settings;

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

function session(sessionId: string): OriaCoreSessionView {
  return {
    sessionId,
    storedSessionId: `stored-${sessionId}`,
    parentSessionId: null,
    title: sessionId,
    workspaceKind: 'projectless',
    cwd: null,
    profile: null,
    updatedAt: '2026-09-08T00:00:00.000Z',
    pinned: false,
    semanticArchive: null,
  };
}

function installStartupApi(input: { linkedSessionId?: string; reconcileError?: Error } = {}) {
  const activateSession = vi.fn(async () => undefined);
  const getHistory = vi.fn(
    async (_sessionId?: string): Promise<OriaCoreHistoryMessageView[]> => []
  );
  vi.stubGlobal('window', {
    location: {
      search: input.linkedSessionId
        ? `?sessionId=${encodeURIComponent(input.linkedSessionId)}`
        : '',
    },
    localStorage: memoryStorage(),
    electronAPI: {
      oriaCore: {
        listProfiles: vi.fn(async () => []),
        listSessions: vi.fn(async (options: { archived?: 'exclude' | 'only' }) =>
          options.archived === 'only' ? [] : [session('public-ordinary')]
        ),
        listProfileHandoffWorkflows: vi.fn(async () => ({
          workflows: [],
          handoffs: [],
          tombstones: [],
        })),
        reconcileProfileHandoffs: vi.fn(async () => {
          if (input.reconcileError) throw input.reconcileError;
          return { repaired: [], recoveryRequired: [] };
        }),
        getStatus: vi.fn(async () => ({
          state: 'ready' as const,
          version: 'fixture-version' as const,
          commit: 'fixture-commit' as const,
        })),
        onEvent: vi.fn(() => vi.fn()),
        onStatus: vi.fn((_listener: (status: OriaCoreRuntimeStatusView) => void) => vi.fn()),
        activateSession,
        getHistory,
        listApprovals: vi.fn(async () => []),
        activateWorkspace: vi.fn(async () => ({ ok: true as const, cwd: null })),
      },
    },
  });

  return { activateSession, getHistory };
}

describe('Hermes startup conversation selection', () => {
  let renderer: RenderedTree | undefined;

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  });

  afterEach(() => {
    act(() => renderer?.unmount());
    renderer = undefined;
    vi.unstubAllGlobals();
    useAppStore.setState({ settings: originalSettings });
  });

  it('renders the blank welcome surface instead of restoring a conversation', async () => {
    const api = installStartupApi();
    let chat!: ReturnType<typeof useOriaCoreChat>;
    function Harness() {
      chat = useOriaCoreChat();
      return null;
    }

    await act(async () => {
      renderer = create(<Harness />);
    });
    await vi.waitFor(() => expect(chat.projection.sessions).toHaveLength(1));

    expect(chat.projection.activeSessionId).toBeNull();
    expect(chat.projection.messages).toHaveLength(0);
    expect(api.activateSession).not.toHaveBeenCalled();
    expect(api.getHistory).not.toHaveBeenCalled();
  });

  it.each([false, true])(
    'scopes navigation only in dedicated windows (thread=%s)',
    async (thread) => {
      const api = installStartupApi({ linkedSessionId: 'public-ordinary' });
      if (thread) window.location.search += '&windowType=thread';
      vi.mocked(window.electronAPI.oriaCore.listSessions).mockImplementation(async (options) =>
        options?.archived === 'only' ? [] : [session('public-ordinary'), session('other')]
      );
      let chat!: ReturnType<typeof useOriaCoreChat>;
      function Harness() {
        chat = useOriaCoreChat();
        return null;
      }
      await act(async () => {
        renderer = create(<Harness />);
      });
      await vi.waitFor(() => expect(chat.projection.activeSessionId).toBe('public-ordinary'));
      expect(chat.projection.sessions.map((row) => row.sessionId).sort()).toEqual(
        thread ? ['public-ordinary'] : ['other', 'public-ordinary']
      );
      expect(api.activateSession).toHaveBeenCalledWith('public-ordinary');
    }
  );

  it('still activates an explicit deep-linked conversation', async () => {
    const api = installStartupApi({ linkedSessionId: 'public-ordinary' });
    let chat!: ReturnType<typeof useOriaCoreChat>;
    function Harness() {
      chat = useOriaCoreChat();
      return null;
    }

    await act(async () => {
      renderer = create(<Harness />);
    });
    await vi.waitFor(() => expect(chat.projection.activeSessionId).toBe('public-ordinary'));

    expect(api.activateSession).toHaveBeenLastCalledWith('public-ordinary');
    expect(api.getHistory).toHaveBeenCalled();
  });

  it('restores thinking and tool chains on each session switch without carrying live thinking across sessions', async () => {
    const api = installStartupApi();
    api.getHistory.mockImplementation(async (sessionId) =>
      sessionId === 'public-ordinary'
        ? [
            { role: 'user', content: 'Read file', rowId: 1 },
            {
              role: 'assistant',
              content: 'Inspecting',
              reasoning: 'Check the file first',
              rowId: 2,
            },
            {
              role: 'tool',
              tool_call_id: 'read',
              toolName: 'read_file',
              toolArgs: { path: 'a.ts' },
              content: 'saved output',
            },
            { role: 'assistant', content: 'Complete', rowId: 4 },
          ]
        : [{ role: 'user', content: 'Another thread', rowId: 11 }]
    );
    let chat!: ReturnType<typeof useOriaCoreChat>;
    function Harness() {
      chat = useOriaCoreChat();
      return null;
    }
    await act(async () => {
      renderer = create(<Harness />);
    });
    await act(async () => {
      await chat.activateSession('public-ordinary');
    });
    expect(chat.projection.messages.at(-1)?.thinking?.text).toBe('Check the file first');
    expect(chat.projection.messages.at(-1)?.turnSegments?.map((segment) => segment.kind)).toEqual([
      'thinking',
      'text',
      'tools',
      'text',
    ]);
    expect(chat.projection.tools[0]).toMatchObject({
      id: 'read',
      name: 'read_file',
      result: 'saved output',
    });
    const receiveEvent = vi.mocked(window.electronAPI.oriaCore.onEvent).mock.calls[0][0];
    act(() =>
      receiveEvent({
        ownerId: 1,
        session_id: 'public-ordinary',
        type: 'thinking.delta',
        payload: { text: 'Live reasoning from the old session' },
        receivedAt: Date.now(),
      })
    );
    expect(chat.projection.thinkingText).toContain('Live reasoning from the old session');
    await act(async () => {
      await chat.activateSession('other-session', { preserveInFlight: true });
    });
    expect(chat.projection.thinkingText).toBe('');
    expect(chat.projection.thinkingStartedAt).toBeNull();
    expect(chat.projection.turnSegments).toEqual([]);
    expect(chat.projection.tools).toEqual([]);
    await act(async () => {
      await chat.activateSession('public-ordinary');
    });
    expect(chat.projection.messages.at(-1)?.thinking?.text).toBe('Check the file first');
    expect(chat.projection.messages.at(-1)?.runBlocks?.[0]).toMatchObject({
      toolName: 'read_file',
      result: 'saved output',
    });
  });

  it('keeps deletion errors out of the composer and offers a readable Chinese message', async () => {
    useAppStore.setState({ settings: { ...originalSettings, language: 'zh' } });
    installStartupApi();
    Object.assign(window.electronAPI.oriaCore, {
      deleteSession: vi.fn(async () => {
        throw new Error(
          "Error invoking remote method 'oria-engine:delete-session': OriaCoreJsonRpcError: delete failed: Refusing fixture deletion"
        );
      }),
    });
    let chat!: ReturnType<typeof useOriaCoreChat>;
    function Harness() {
      chat = useOriaCoreChat();
      return null;
    }
    await act(async () => {
      renderer = create(<Harness />);
    });
    await vi.waitFor(() => expect(chat.sessionsAreAuthoritative).toBe(true));
    await act(async () => {
      expect(await chat.deleteSession('public-ordinary')).toBe(false);
    });
    expect(chat.error).toBeNull();
    expect(chat.deletionError).toMatch(/删除.*失败/u);
    expect(chat.deletionError).not.toMatch(/Refus|hermes-runtime|remote method/);
    await act(async () => {
      useAppStore.setState({ settings: { ...originalSettings, language: 'en' } });
    });
    expect(chat.deletionError).toContain('Could not delete');
    expect(chat.deletionError).not.toMatch(/[\u3400-\u9fff]/);
    await act(async () => {
      useAppStore.setState({ settings: { ...originalSettings, language: 'zh' } });
    });
    expect(chat.deletionError).toMatch(/删除.*失败/u);
    expect(chat.projection.sessions.some((row) => row.sessionId === 'public-ordinary')).toBe(true);
    act(() => chat.dismissDeletionError());
    expect(chat.deletionError).toBeNull();
  });

  it('clears the selected conversation only after successful deletion and refresh', async () => {
    installStartupApi({ linkedSessionId: 'public-ordinary' });
    const deleteSession = vi.fn(async () => {
      window.electronAPI.oriaCore.listSessions = vi.fn(async () => []);
    });
    Object.assign(window.electronAPI.oriaCore, { deleteSession });
    let chat!: ReturnType<typeof useOriaCoreChat>;
    function Harness() {
      chat = useOriaCoreChat();
      return null;
    }
    await act(async () => {
      renderer = create(<Harness />);
    });
    await vi.waitFor(() => expect(chat.projection.activeSessionId).toBe('public-ordinary'));
    await act(async () => {
      expect(await chat.deleteSession('public-ordinary')).toBe(true);
    });
    expect(deleteSession).toHaveBeenCalledWith('public-ordinary');
    expect(chat.projection.activeSessionId).toBeNull();
    expect(chat.projection.sessions).toEqual([]);
    expect(chat.deletionError).toBeNull();
    expect(chat.error).toBeNull();
  });

  it('does not hide a real reconciliation failure behind deep-link hydration', async () => {
    const api = installStartupApi({
      linkedSessionId: 'public-ordinary',
      reconcileError: new Error('reconciliation storage corrupt'),
    });
    let chat!: ReturnType<typeof useOriaCoreChat>;
    function Harness() {
      chat = useOriaCoreChat();
      return null;
    }

    await act(async () => {
      renderer = create(<Harness />);
    });
    await vi.waitFor(() => expect(chat.error).toBe('reconciliation storage corrupt'));

    expect(chat.projection.activeSessionId).toBeNull();
    expect(api.activateSession).not.toHaveBeenCalled();
  });
});
