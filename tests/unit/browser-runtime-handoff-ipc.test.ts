import { beforeEach, describe, expect, it, vi } from 'vitest';
const h = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  closed: undefined as undefined | ((event: { ownerId: number; scopeId: string }) => void),
  releaseScope: vi.fn(),
  listeners: undefined as undefined | ((event: unknown) => void),
  takeOver: vi.fn(),
  handBack: vi.fn(),
  checkReadiness: vi.fn(),
  getUrl: vi.fn(),
  getState: vi.fn(),
  bringToFront: vi.fn(),
  listSubagents: vi.fn(),
  resumeSubagent: vi.fn(),
  navigate: vi.fn(),
  release: vi.fn(),
  entries: new Map<number, { type: string; sessionId?: string }>(),
  mainSend: vi.fn(),
  otherSend: vi.fn(),
}));
vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, handler: (...args: unknown[]) => unknown) =>
      h.handlers.set(channel, handler),
  },
  BrowserWindow: {
    getAllWindows: () => [
      { webContents: { id: 1, send: h.mainSend, isDestroyed: () => false } },
      { webContents: { id: 99, send: h.otherSend, isDestroyed: () => false } },
    ],
  },
}));
vi.mock('../../electron/modules/browser/service', () => ({
  browserRuntimeService: {
    takeOver: h.takeOver,
    handBack: h.handBack,
    checkReadiness: h.checkReadiness,
    getState: h.getState,
    isReady: () => true,
    getCDPClient: () => ({
      getBuiltinTarget: () => null,
      getPage: () => ({ bringToFront: h.bringToFront }),
    }),
    releaseControlForOwner: h.release,
    releaseControlForScope: h.releaseScope,
    subscribeAgentActivity: (listener: (event: unknown) => void) => {
      h.listeners = listener;
      return () => undefined;
    },
  },
}));
vi.mock('../../electron/modules/browser-view/service', () => ({
  browserViewService: {
    getUrl: h.getUrl,
    navigate: h.navigate,
    subscribeClosed: (listener: typeof h.closed) => {
      h.closed = listener;
      return () => undefined;
    },
  },
}));
vi.mock('../../electron/modules/attachments', () => ({ storeLocalAttachmentBytes: vi.fn() }));
vi.mock('../../electron/modules/window-registry', () => ({
  windowRegistryService: {
    getByWebContentsId: (id: number) => h.entries.get(id),
    isSessionAuthorized: (id: number, sessionId: string) =>
      h.entries.get(id)?.type === 'main' || h.entries.get(id)?.sessionId === sessionId,
  },
}));
vi.mock('../../electron/app/tool-builder-composition', () => ({
  getProductionBrowserSubagentManager: () => ({
    listSessions: h.listSubagents,
    resume: h.resumeSubagent,
  }),
}));
const sender = (id: number) => ({ id, isDestroyed: () => false, once: vi.fn(), on: vi.fn() });

beforeEach(async () => {
  vi.resetModules();
  h.handlers.clear();
  h.entries.clear();
  h.entries.set(1, { type: 'main' });
  for (const fn of [
    h.takeOver,
    h.handBack,
    h.checkReadiness,
    h.getUrl,
    h.getState,
    h.bringToFront,
    h.listSubagents,
    h.resumeSubagent,
    h.navigate,
    h.mainSend,
    h.otherSend,
  ])
    fn.mockReset();
  h.getUrl.mockImplementation((owner, scope) =>
    owner.id === 1 && scope === 'owned' ? 'https://user.test' : null
  );
  h.takeOver.mockImplementation(async (_owner, _scope, sync) => {
    await sync('https://agent.test');
    return { ok: true, controlOwner: 'user' };
  });
  h.handBack.mockImplementation(async (_owner, _scope, readUrl) => {
    expect(await readUrl()).toBe('https://user.test/');
    return { ok: true, controlOwner: 'agent' };
  });
  (await import('../../electron/ipc/browser.ipc')).registerBrowserIpcHandlers();
});

describe('browser handoff IPC ownership', () => {
  it('rejects malformed requests, unregistered senders and non-owned native scopes', async () => {
    for (const [id, request] of [
      [1, {}],
      [1, { scopeId: ' ' }],
      [1, { scopeId: 'owned', extra: true }],
      [99, { scopeId: 'owned' }],
      [1, { scopeId: 'other' }],
    ] as const) {
      expect(
        await h.handlers.get('browser:take-over')?.({ sender: sender(id) }, request)
      ).toMatchObject({ ok: false });
    }
    expect(h.takeOver).not.toHaveBeenCalled();
  });
  it('syncs only the sender-owned native view and passes the same sender and scope to the gate', async () => {
    const owner = sender(1);
    expect(
      await h.handlers.get('browser:take-over')?.({ sender: owner }, { scopeId: 'owned' })
    ).toMatchObject({ ok: true, controlOwner: 'user' });
    expect(h.navigate).toHaveBeenCalledWith(owner, 'owned', 'https://agent.test/');
    expect(h.takeOver).toHaveBeenCalledWith(1, 'owned', expect.any(Function));
    expect(
      await h.handlers.get('browser:hand-back')?.({ sender: owner }, { scopeId: 'owned' })
    ).toMatchObject({ ok: true, controlOwner: 'agent' });
    expect(h.handBack).toHaveBeenCalledWith(1, 'owned', expect.any(Function));
  });
  it('releases only the native scope that was closed', () => {
    h.closed?.({ ownerId: 1, scopeId: 'owned' });
    expect(h.releaseScope).toHaveBeenCalledWith(1, 'owned');
  });
  it('broadcasts activity only to registered app renderers', () => {
    const activity = {
      id: 'a',
      tool: 'browser_click',
      phase: 'running',
      timestamp: 1,
      controlOwner: 'agent',
    };
    h.listeners?.(activity);
    expect(h.mainSend).toHaveBeenCalledWith('browser:agent-activity', activity);
    expect(h.otherSend).not.toHaveBeenCalled();
  });
  it('returns capability status through the read-only readiness handler', async () => {
    h.checkReadiness.mockResolvedValue({
      playwrightAvailable: true,
      chromiumAvailable: false,
      cuaDriverHealthy: false,
      summary: 'Chromium missing',
    });
    expect(await h.handlers.get('browser:check-readiness')?.({ sender: sender(1) })).toMatchObject({
      chromiumAvailable: false,
    });
  });

  it('filters active browser sessions by sender and resumes the original tab after hand-back', async () => {
    const paused = {
      browserSessionId: 'bs-1',
      parentSessionId: 's1',
      status: 'paused_for_user',
      pauseReason: 'PAYMENT_REQUIRED',
    };
    h.entries.set(2, { type: 'session', sessionId: 's1' });
    h.entries.set(3, { type: 'session', sessionId: 's3' });
    h.listSubagents.mockReturnValue([
      paused,
      { ...paused, browserSessionId: 'bs-2', status: 'idle' },
    ]);
    const list = h.handlers.get('browser:get-subagent-sessions')!;
    expect(await list({ sender: sender(2) })).toEqual([paused]);
    expect(await list({ sender: sender(3) })).toEqual([]);
    const resume = h.handlers.get('browser:resume-subagent')!;
    expect(await resume({ sender: sender(3) }, { browserSessionId: 'bs-1' })).toMatchObject({
      ok: false,
    });
    const request = { browserSessionId: 'bs-1' };
    const owner = sender(2);
    expect(await h.handlers.get('browser:take-over')?.({ sender: owner }, request)).toMatchObject({
      ok: true,
    });
    expect(h.bringToFront).toHaveBeenCalledOnce();
    h.getState.mockReturnValue({ controlOwner: 'user', controlScopeId: 'browser-subagent:bs-1' });
    h.handBack.mockImplementationOnce(async (_owner, _scope, readUrl) => {
      expect(await readUrl()).toBe('');
      return { ok: true, controlOwner: 'agent' };
    });
    h.resumeSubagent.mockResolvedValue({ status: 'idle' });
    expect(await resume({ sender: owner }, request)).toMatchObject({ ok: true, status: 'idle' });
    expect(h.handBack).toHaveBeenCalledWith(2, 'browser-subagent:bs-1', expect.any(Function));
    expect(h.resumeSubagent).toHaveBeenCalledWith({
      browserSessionId: 'bs-1',
      instruction: undefined,
    });
  });
});
