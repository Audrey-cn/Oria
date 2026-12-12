import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  connected: false,
  url: 'https://agent.test/start',
  connect: vi.fn(),
  disconnect: vi.fn(),
  viewport: vi.fn(),
  click: vi.fn(),
  navigate: vi.fn(),
  mouseClick: vi.fn(),
  keyboardType: vi.fn(),
  wheel: vi.fn(),
  sources: vi.fn(),
  playwrightCookies: vi.fn(),
  addCookies: vi.fn(),
  clearCookies: vi.fn(),
  nativeCookies: vi.fn(),
  setCookie: vi.fn(),
  removeCookie: vi.fn(),
  cookieApiAvailable: true,
  wrongPartition: false,
  nativeCdpCookies: vi.fn(),
  debuggerAttached: false,
  attachDebugger: vi.fn(),
  detachDebugger: vi.fn(),
  agentCdpCookies: vi.fn(),
  expireAgentCookie: vi.fn(),
}));
vi.mock('../../electron/modules/logger', () => ({
  loggerService: { createModuleLogger: () => ({ warn: vi.fn() }) },
}));
const preview = vi.hoisted(() => ({
  session: { cookies: { get: h.nativeCookies, set: h.setCookie, remove: h.removeCookie } },
  isDestroyed: () => false,
  debugger: {
    isAttached: () => h.debuggerAttached,
    attach: h.attachDebugger,
    detach: h.detachDebugger,
    sendCommand: async (method: string) => {
      expect(method).toBe('Storage.getCookies');
      return { cookies: await h.nativeCdpCookies() };
    },
  },
}));
vi.mock('electron', () => ({
  desktopCapturer: { getSources: h.sources },
  session: {
    fromPartition(partition: string) {
      if (partition !== 'persist:browser-preview' || !h.cookieApiAvailable)
        throw new Error('Cookie API unavailable');
      return h.wrongPartition ? { ...preview.session } : preview.session;
    },
  },
  webContents: { fromId: (id: number) => ({ id, isDestroyed: () => false }) },
}));
vi.mock('../../electron/modules/browser-view/service', () => ({
  BROWSER_PREVIEW_PARTITION: 'persist:browser-preview',
  browserViewService: {
    getHandoffWebContents: (owner: { id: number }, scopeId: string) =>
      owner.id === 1 && scopeId === 'view-a' ? preview : null,
  },
}));
vi.mock('../../electron/modules/browser/CDPClient', () => ({
  createCDPClient: () => ({
    connect: async () => {
      await h.connect();
      h.connected = true;
    },
    disconnect: async () => {
      await h.disconnect();
      h.connected = false;
    },
    isConnected: () => h.connected,
    currentUrl: async () => h.url,
    getContext: () => ({
      cookies: h.playwrightCookies,
      addCookies: h.addCookies,
      clearCookies: h.clearCookies,
    }),
    sendCDPCommand: async (method: string, params: unknown) => {
      if (method === 'Network.getAllCookies') return { cookies: await h.agentCdpCookies() };
      if (method === 'Network.setCookie') return h.expireAgentCookie(params);
      throw new Error(`Unexpected CDP command ${method}`);
    },
    getPage: () =>
      h.connected
        ? {
            setViewportSize: h.viewport,
            url: () => h.url,
            mouse: { click: h.mouseClick, wheel: h.wheel },
            keyboard: { type: h.keyboardType },
          }
        : null,
    click: h.click,
    navigate: h.navigate,
    screenshot: async () => Buffer.from('image'),
  }),
}));
vi.mock('../../electron/modules/browser/readiness', () => ({
  checkBrowserReadiness: async () => ({
    playwrightAvailable: true,
    chromiumAvailable: true,
    cuaDriverHealthy: false,
    summary: 'test',
  }),
}));

async function runtime() {
  return (await import('../../electron/modules/browser/service')).browserRuntimeService;
}
function deferred<T = void>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

beforeEach(() => {
  vi.resetModules();
  h.connected = false;
  h.url = 'https://agent.test/start';
  h.cookieApiAvailable = true;
  h.wrongPartition = false;
  h.debuggerAttached = false;
  for (const fn of [
    h.connect,
    h.disconnect,
    h.viewport,
    h.click,
    h.navigate,
    h.mouseClick,
    h.keyboardType,
    h.wheel,
    h.sources,
    h.playwrightCookies,
    h.addCookies,
    h.clearCookies,
    h.nativeCookies,
    h.setCookie,
    h.removeCookie,
    h.nativeCdpCookies,
    h.attachDebugger,
    h.detachDebugger,
    h.agentCdpCookies,
    h.expireAgentCookie,
  ])
    fn.mockReset();
  h.playwrightCookies.mockResolvedValue([]);
  h.nativeCookies.mockResolvedValue([]);
  h.addCookies.mockResolvedValue(undefined);
  h.clearCookies.mockResolvedValue(undefined);
  h.setCookie.mockResolvedValue(undefined);
  h.removeCookie.mockResolvedValue(undefined);
  h.agentCdpCookies.mockImplementation(() => h.playwrightCookies());
  h.expireAgentCookie.mockResolvedValue({ success: true });
  h.attachDebugger.mockImplementation(() => {
    h.debuggerAttached = true;
  });
  h.detachDebugger.mockImplementation(() => {
    h.debuggerAttached = false;
  });
  h.nativeCdpCookies.mockImplementation(async () =>
    (await h.nativeCookies()).map(
      (cookie: {
        name: string;
        value: string;
        domain: string;
        path: string;
        secure: boolean;
        httpOnly: boolean;
        expirationDate?: number;
        session?: boolean;
        sameSite: string;
      }) => ({
        name: cookie.name,
        value: cookie.value,
        domain: cookie.domain,
        path: cookie.path,
        secure: cookie.secure,
        httpOnly: cookie.httpOnly,
        expires: cookie.session ? -1 : (cookie.expirationDate ?? -1),
        ...(cookie.sameSite === 'unspecified'
          ? {}
          : {
              sameSite: { strict: 'Strict', lax: 'Lax', no_restriction: 'None' }[cookie.sameSite],
            }),
      })
    )
  );
  h.navigate.mockImplementation(async (url: string) => {
    h.url = url;
  });
});

describe('browser runtime viewport and live activity', () => {
  it('awaits the active Playwright viewport and leaves state unchanged if resizing fails', async () => {
    const service = await runtime();
    await service.initialize();
    const resize = deferred();
    h.viewport.mockReturnValueOnce(resize.promise);
    let settled = false;
    const pending = Promise.resolve(
      service.setViewport({ id: 'mobile', width: 390, height: 844 })
    ).then(() => {
      settled = true;
    });
    await Promise.resolve();
    expect(h.viewport).toHaveBeenCalledWith({ width: 390, height: 844 });
    expect(settled).toBe(false);
    resize.resolve();
    await pending;
    expect(service.getState().viewport.width).toBe(390);
    h.viewport.mockRejectedValueOnce(new Error('resize failed'));
    await expect(service.setViewport({ id: 'tablet', width: 768, height: 1024 })).rejects.toThrow(
      'resize failed'
    );
    expect(service.getState().viewport.width).toBe(390);
  });

  it('emits running then complete with live computer-use state and screenshot data', async () => {
    const service = await runtime();
    const events: Array<{ phase: string; tool: string }> = [];
    service.subscribeAgentActivity((event) => events.push(event));
    const cua = await import('../../electron/modules/computer-use/service');
    const snapshots: Array<{ isActive: boolean; screenshotUrl: string | null }> = [];
    cua.subscribeStateChange((state) => snapshots.push(state));
    const { buildBrowserAgentTools } = await import('../../electron/modules/browser/browser-tools');
    const tool = buildBrowserAgentTools().find((t) => t.name === 'browser_screenshot')!;
    await tool.execute({}, { agentId: 'test', iteration: 1 });
    expect(events.map((e) => [e.tool, e.phase])).toEqual([
      ['browser_screenshot', 'running'],
      ['browser_screenshot', 'complete'],
    ]);
    expect(snapshots).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          isActive: true,
          screenshotUrl: 'data:image/png;base64,aW1hZ2U=',
        }),
      ])
    );
    expect(cua.getComputerUseState().isActive).toBe(false);
  });

  it('marks swallowed tool failures as errors and always clears active computer-use state', async () => {
    const service = await runtime();
    const events: Array<{ phase: string; error?: string }> = [];
    service.subscribeAgentActivity((event) => events.push(event));
    h.click.mockRejectedValueOnce(new Error('target missing'));
    const { buildBrowserAgentTools } = await import('../../electron/modules/browser/browser-tools');
    await buildBrowserAgentTools()
      .find((t) => t.name === 'browser_click')!
      .execute({ selector: '#missing' }, { agentId: 'test', iteration: 1 });
    expect(events.map((e) => e.phase)).toEqual(['running', 'error']);
    expect(events[1].error).toContain('target missing');
    expect(
      (await import('../../electron/modules/computer-use/service')).getComputerUseState().isActive
    ).toBe(false);
  });
});

describe('browser control handoff gate', () => {
  it('can auto-initialize new browser and CUA tool work after finalizing a prior browser session', async () => {
    const service = await runtime();
    const { buildBrowserAgentTools } = await import('../../electron/modules/browser/browser-tools');
    const browserTools = buildBrowserAgentTools();
    const context = { agentId: 'test', iteration: 1 };
    const navigate = browserTools.find((t) => t.name === 'browser_navigate')!;
    const finalize = browserTools.find((t) => t.name === 'browser_finalize')!;
    await expect(navigate.execute({ url: 'https://agent.test/first' }, context)).resolves.toContain(
      'Navigated to'
    );
    await expect(finalize.execute({ status: 'handoff' }, context)).resolves.toBe(
      'Browser tab closed.'
    );
    expect(service.isReady()).toBe(false);
    await expect(
      navigate.execute({ url: 'https://agent.test/second' }, context)
    ).resolves.toContain('Navigated to');
    await finalize.execute({ status: 'handoff' }, context);
    const { buildComputerUseTools } =
      await import('../../electron/modules/browser/computer-use-tools');
    await expect(
      buildComputerUseTools()
        .find((t) => t.name === 'computer_use_click')!
        .execute({ x: 10, y: 20 }, context)
    ).resolves.toContain('Clicked at');
    expect(h.connect).toHaveBeenCalledTimes(3);
    expect(h.navigate).toHaveBeenLastCalledWith('https://agent.test/second', 'load');
  });

  it('cancels old paused work while new post-close work waits for teardown before reopening', async () => {
    const service = await runtime();
    await service.initialize();
    await service.takeOver(1, 'view-a', async () => undefined);
    const oldAction = vi.fn(async () => 'old action must not run');
    const old = service.runAgentAction('browser_click', oldAction);
    const oldRejection = expect(old).rejects.toThrow(/closed/i);
    const disconnect = deferred();
    h.disconnect.mockReturnValueOnce(disconnect.promise);
    const closing = service.close();
    const { buildBrowserAgentTools } = await import('../../electron/modules/browser/browser-tools');
    const navigate = buildBrowserAgentTools().find((t) => t.name === 'browser_navigate')!;
    const fresh = navigate.execute(
      { url: 'https://agent.test/fresh' },
      { agentId: 'test', iteration: 1 }
    );
    const freshResult = expect(fresh).resolves.toContain('Navigated to');
    await oldRejection;
    expect(h.navigate).not.toHaveBeenCalled();
    expect(h.connect).toHaveBeenCalledOnce();
    disconnect.resolve();
    await Promise.all([closing, freshResult]);
    expect(oldAction).not.toHaveBeenCalled();
    expect(h.connect).toHaveBeenCalledTimes(2);
    expect(h.navigate).toHaveBeenCalledWith('https://agent.test/fresh', 'load');
  });

  it('keeps app shutdown terminal while reusable close permits new agent work', async () => {
    const service = await runtime();
    await service.initialize();
    await service.shutdown();
    const action = vi.fn(async () => 'must not run after app shutdown');
    await expect(service.runAgentAction('browser_click', action)).rejects.toThrow(
      /shutdown|shut down/i
    );
    await expect(service.initialize()).rejects.toThrow(/shutdown|shut down/i);
    expect(action).not.toHaveBeenCalled();
    expect(h.connect).toHaveBeenCalledOnce();
  });

  it('waits for shutdown before an explicit reinitialize and shares concurrent closes', async () => {
    const service = await runtime();
    await service.initialize();
    const disconnect = deferred();
    h.disconnect.mockReturnValueOnce(disconnect.promise);
    const closing = service.close();
    const closingAgain = service.close();
    let reopened = false;
    const opening = service.initialize().then(() => {
      reopened = true;
    });
    await Promise.resolve();
    expect(reopened).toBe(false);
    disconnect.resolve();
    await Promise.all([closing, closingAgain, opening]);
    expect(h.disconnect).toHaveBeenCalledOnce();
    expect(service.isReady()).toBe(true);
  });

  it('finalizes an agent browser without rejecting its own successful close', async () => {
    const service = await runtime();
    await service.initialize();
    const { buildBrowserAgentTools } = await import('../../electron/modules/browser/browser-tools');
    const tool = buildBrowserAgentTools().find((t) => t.name === 'browser_finalize')!;
    await expect(
      tool.execute({ status: 'handoff' }, { agentId: 'test', iteration: 1 })
    ).resolves.toBe('Browser tab closed.');
    expect(service.isReady()).toBe(false);
  });

  it('only releases a closed native scope lease and prevents stale takeover sync after it closes', async () => {
    const service = await runtime();
    await service.initialize();
    const active = deferred();
    const start = vi.fn(() => active.promise);
    const running = service.runAgentAction('browser_click', start);
    await vi.waitFor(() => expect(start).toHaveBeenCalled());
    const sync = vi.fn(async () => undefined);
    const takeover = service.takeOver(1, 'view-a', sync);
    const rejection = expect(takeover).rejects.toThrow(/closed/i);
    await vi.waitFor(() => expect(service.getState().controlOwner).toBe('user'));
    service.releaseControlForScope(2, 'view-a');
    service.releaseControlForScope(1, 'view-b');
    expect(service.getState().controlOwner).toBe('user');
    service.releaseControlForScope(1, 'view-a');
    active.resolve();
    await running;
    await rejection;
    expect(sync).not.toHaveBeenCalled();
    expect(service.getState().controlOwner).toBe('agent');
  });

  it('settles an in-progress takeover and all queued work when shutting down', async () => {
    const service = await runtime();
    await service.initialize();
    const active = deferred();
    const started = vi.fn(() => active.promise);
    const running = service.runAgentAction('browser_click', started);
    const runningRejection = expect(running).rejects.toThrow(/closed/i);
    await vi.waitFor(() => expect(started).toHaveBeenCalled());
    const takeover = service.takeOver(1, 'view-a', async () => undefined);
    const takeoverRejection = expect(takeover).rejects.toThrow(/closed/i);
    const queued = service.runAgentAction('browser_fill', async () => 'must not run');
    const queuedRejection = expect(queued).rejects.toThrow(/closed/i);
    await service.close();
    await Promise.all([runningRejection, takeoverRejection, queuedRejection]);
    active.resolve();
  });

  it('drains the active action, syncs takeover URL, pauses pending actions and syncs handback before resuming', async () => {
    const service = await runtime();
    await service.initialize();
    const active = deferred();
    const started = vi.fn(() => active.promise);
    const first = service.runAgentAction('browser_click', started);
    await vi.waitFor(() => expect(started).toHaveBeenCalled());
    const syncTake = vi.fn(async (url: string) => {
      expect(url).toBe('https://agent.test/start');
    });
    const takeover = service.takeOver(1, 'view-a', syncTake);
    const queued = vi.fn(async () => h.url);
    const pending = service.runAgentAction('computer_use_click', queued);
    await Promise.resolve();
    expect(syncTake).not.toHaveBeenCalled();
    active.resolve();
    await first;
    await takeover;
    expect(service.getState().controlOwner).toBe('user');
    expect(queued).not.toHaveBeenCalled();
    const handSync = deferred<string>();
    const handback = service.handBack(1, 'view-a', () => handSync.promise);
    await Promise.resolve();
    expect(queued).not.toHaveBeenCalled();
    handSync.resolve('https://user.test/edited');
    await handback;
    await expect(pending).resolves.toBe('https://user.test/edited');
    expect(service.getState().controlOwner).toBe('agent');
  });

  it('does not let another owner or scope release control, and retains the pause after failed URL sync', async () => {
    const service = await runtime();
    await service.initialize();
    await service.takeOver(1, 'view-a', async () => undefined);
    await expect(service.handBack(2, 'view-a', async () => 'https://other.test')).rejects.toThrow(
      /owner|control/i
    );
    await expect(service.handBack(1, 'view-b', async () => 'https://other.test')).rejects.toThrow(
      /scope|control/i
    );
    h.navigate.mockRejectedValueOnce(new Error('sync failed'));
    await expect(service.handBack(1, 'view-a', async () => 'https://user.test')).rejects.toThrow(
      'sync failed'
    );
    expect(service.getState().controlOwner).toBe('user');
    await service.handBack(1, 'view-a', async () => 'https://user.test');
    expect(service.getState().controlOwner).toBe('agent');
  });

  it('rolls back failed takeover and allows paused actions to settle on shutdown', async () => {
    const service = await runtime();
    await service.initialize();
    const controlEvents: Array<{ phase: string; controlOwner: string }> = [];
    service.subscribeAgentActivity((event) => controlEvents.push(event));
    await expect(
      service.takeOver(1, 'view-a', async () => {
        throw new Error('native failed');
      })
    ).rejects.toThrow('native failed');
    expect(service.getState().controlOwner).toBe('agent');
    expect(controlEvents.at(-1)).toMatchObject({ phase: 'control', controlOwner: 'agent' });
    await service.takeOver(1, 'view-a', async () => undefined);
    const paused = service.runAgentAction('browser_click', async () => 'must not run');
    const rejected = expect(paused).rejects.toThrow(/closed|shutdown/i);
    await service.close();
    await rejected;
    expect(service.getState().controlOwner).toBe('agent');
  });

  it('gates raw computer-use page mouse/keyboard actions but leaves user navigation and readiness available', async () => {
    const service = await runtime();
    await service.initialize();
    await service.takeOver(1, 'view-a', async () => undefined);
    const { buildComputerUseTools } =
      await import('../../electron/modules/browser/computer-use-tools');
    const tools = buildComputerUseTools();
    const context = { agentId: 'test', iteration: 1 };
    const click = tools
      .find((t) => t.name === 'computer_use_click')!
      .execute({ x: 10, y: 20 }, context);
    const type = tools
      .find((t) => t.name === 'computer_use_type')!
      .execute({ text: 'hello' }, context);
    await service.navigate('https://user.test/allowed');
    await expect(service.checkReadiness()).resolves.toMatchObject({ playwrightAvailable: true });
    expect(h.mouseClick).not.toHaveBeenCalled();
    expect(h.keyboardType).not.toHaveBeenCalled();
    await service.handBack(1, 'view-a', async () => 'https://user.test/back');
    await Promise.all([click, type]);
    expect(h.mouseClick).toHaveBeenCalledWith(10, 20, { button: 'left' });
    expect(h.keyboardType).toHaveBeenCalledWith('hello', { delay: 0 });
  });
});

describe('browser handoff cookie transfer', () => {
  const agentCookie = {
    name: 'login',
    value: 'agent-token',
    domain: 'agent.test',
    path: '/account',
    expires: 2_000_000_000,
    secure: true,
    httpOnly: true,
    sameSite: 'Strict',
  };
  const nativeCookie = {
    name: 'login',
    value: 'user-token',
    domain: '.agent.test',
    hostOnly: false,
    path: '/account',
    session: false,
    expirationDate: 2_000_000_000,
    secure: true,
    httpOnly: true,
    sameSite: 'no_restriction',
  };

  it('copies only active-domain cookies before native navigation and preserves host-only/session attributes', async () => {
    const service = await runtime();
    await service.initialize();
    h.playwrightCookies.mockResolvedValue([
      agentCookie,
      {
        ...agentCookie,
        name: 'session',
        domain: '.agent.test',
        path: '/',
        expires: -1,
        sameSite: 'Lax',
      },
      { ...agentCookie, domain: 'other.test' },
      { ...agentCookie, domain: 'evilagent.test' },
      { ...agentCookie, domain: 'child.agent.test' },
    ]);
    h.nativeCookies.mockResolvedValue([
      { ...nativeCookie, name: 'logged-out' },
      { ...nativeCookie, name: 'unrelated', domain: 'other.test' },
    ]);
    await service.takeOver(1, 'view-a', async (url) => {
      expect(url).toBe('https://agent.test/start');
      expect(h.setCookie).toHaveBeenCalledTimes(3);
      expect(h.setCookie).toHaveBeenCalledWith(
        expect.objectContaining({
          url: 'https://agent.test/account',
          name: 'logged-out',
          domain: '.agent.test',
          path: '/account',
          expirationDate: 0,
        })
      );
    });
    expect(h.setCookie).toHaveBeenCalledWith({
      url: 'https://agent.test/account',
      name: 'login',
      value: 'agent-token',
      path: '/account',
      expirationDate: 2_000_000_000,
      secure: true,
      httpOnly: true,
      sameSite: 'strict',
    });
    expect(h.setCookie).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'session',
        domain: '.agent.test',
        sameSite: 'lax',
      })
    );
    expect(h.setCookie.mock.calls[2][0]).not.toHaveProperty('expirationDate');
    expect(h.removeCookie).not.toHaveBeenCalled();
  });

  it('copies native cookies and logout deletions back before agent navigation and resumption', async () => {
    const service = await runtime();
    await service.initialize();
    await service.takeOver(1, 'view-a', async () => undefined);
    h.nativeCookies.mockResolvedValue([
      nativeCookie,
      {
        ...nativeCookie,
        name: 'temporary',
        domain: 'agent.test',
        hostOnly: true,
        session: true,
        sameSite: 'lax',
      },
      { ...nativeCookie, domain: '.other.test' },
    ]);
    h.playwrightCookies.mockResolvedValue([
      { ...agentCookie, name: 'logged-out' },
      { ...agentCookie, domain: 'other.test' },
    ]);
    h.navigate.mockImplementation(async (url: string) => {
      expect(h.expireAgentCookie).toHaveBeenCalledWith({
        ...agentCookie,
        name: 'logged-out',
        value: '',
        expires: 0,
      });
      expect(h.addCookies).toHaveBeenCalledWith([
        {
          name: 'login',
          value: 'user-token',
          domain: '.agent.test',
          path: '/account',
          expires: 2_000_000_000,
          secure: true,
          httpOnly: true,
          sameSite: 'None',
        },
      ]);
      h.url = url;
    });
    await service.handBack(1, 'view-a', async () => 'https://agent.test/account');
    expect(h.addCookies).toHaveBeenCalledTimes(2);
    expect(h.addCookies).toHaveBeenCalledWith([
      expect.objectContaining({
        name: 'temporary',
        domain: 'agent.test',
        sameSite: 'Lax',
      }),
    ]);
    expect(h.addCookies.mock.calls[1][0][0]).not.toHaveProperty('expires');
    expect(h.expireAgentCookie).toHaveBeenCalledTimes(1);
    expect(h.clearCookies).not.toHaveBeenCalled();
    expect(service.getState().controlOwner).toBe('agent');
  });

  it.each(['unavailable', 'read failure', 'write failure', 'debugger unavailable'])(
    'keeps URL handoff working after cookie API %s',
    async (failure) => {
      const service = await runtime();
      await service.initialize();
      if (failure === 'unavailable') h.cookieApiAvailable = false;
      if (failure === 'debugger unavailable')
        h.attachDebugger.mockImplementation(() => {
          throw new Error('Debugger API unavailable');
        });
      if (failure === 'read failure') {
        h.playwrightCookies.mockRejectedValue(new Error('read failed'));
        h.nativeCookies.mockRejectedValue(new Error('read failed'));
      }
      if (failure === 'write failure') {
        h.playwrightCookies.mockResolvedValue([agentCookie]);
        h.nativeCookies.mockResolvedValue([nativeCookie]);
        h.setCookie.mockRejectedValue(new Error('write failed'));
        h.addCookies.mockRejectedValue(new Error('write failed'));
      }
      const sync = vi.fn(async () => undefined);
      await expect(service.takeOver(1, 'view-a', sync)).resolves.toMatchObject({ ok: true });
      expect(sync).toHaveBeenCalledWith('https://agent.test/start');
      await expect(
        service.handBack(1, 'view-a', async () => 'https://agent.test/next')
      ).resolves.toMatchObject({ ok: true, controlOwner: 'agent' });
      expect(h.navigate).toHaveBeenCalledWith('https://agent.test/next', 'load');
    }
  );

  it.each(['unowned view', 'wrong partition'])(
    'does not transfer cookies for a %s',
    async (failure) => {
      const service = await runtime();
      await service.initialize();
      h.wrongPartition = failure === 'wrong partition';
      const scope = h.wrongPartition ? 'view-a' : 'other-view';
      h.playwrightCookies.mockResolvedValue([agentCookie]);
      h.nativeCookies.mockResolvedValue([nativeCookie]);
      await service.takeOver(1, scope, async () => undefined);
      await service.handBack(1, scope, async () => 'https://agent.test/next');
      expect(h.attachDebugger).not.toHaveBeenCalled();
      expect(h.agentCdpCookies).not.toHaveBeenCalled();
      expect(h.nativeCdpCookies).not.toHaveBeenCalled();
      expect(h.setCookie).not.toHaveBeenCalled();
      expect(h.addCookies).not.toHaveBeenCalled();
      expect(h.expireAgentCookie).not.toHaveBeenCalled();
    }
  );

  it('does not read or write cookies for non-web handoffs', async () => {
    const service = await runtime();
    await service.initialize();
    h.url = 'about:blank';
    await service.takeOver(1, 'view-a', async () => undefined);
    await service.handBack(1, 'view-a', async () => 'about:blank');
    expect(h.playwrightCookies).not.toHaveBeenCalled();
    expect(h.nativeCookies).not.toHaveBeenCalled();
  });

  it('does not write cookies or navigate after the controlling scope closes during a cookie read', async () => {
    const service = await runtime();
    await service.initialize();
    const cookies = deferred<(typeof agentCookie)[]>();
    h.playwrightCookies.mockReturnValueOnce(cookies.promise);
    const sync = vi.fn(async () => undefined);
    const takeover = service.takeOver(1, 'view-a', sync);
    const rejected = expect(takeover).rejects.toThrow(/closed/i);
    await vi.waitFor(() => expect(h.playwrightCookies).toHaveBeenCalled());
    service.releaseControlForScope(1, 'view-a');
    cookies.resolve([agentCookie]);
    await rejected;
    expect(h.setCookie).not.toHaveBeenCalled();
    expect(sync).not.toHaveBeenCalled();
  });

  it('continues copying other cookies when one cookie is rejected', async () => {
    const service = await runtime();
    await service.initialize();
    h.playwrightCookies.mockResolvedValue([agentCookie, { ...agentCookie, name: 'second' }]);
    h.setCookie.mockRejectedValueOnce(new Error('unsupported cookie'));
    await service.takeOver(1, 'view-a', async () => {
      expect(h.setCookie).toHaveBeenCalledTimes(2);
      expect(h.setCookie).toHaveBeenLastCalledWith(expect.objectContaining({ name: 'second' }));
    });
  });

  it('deletes only the stale domain/path cookie without URL-wide removal of parent host-only cookies', async () => {
    const service = await runtime();
    await service.initialize();
    h.url = 'https://sub.agent.test/account';
    h.nativeCookies.mockResolvedValue([
      nativeCookie,
      { ...nativeCookie, domain: 'agent.test', hostOnly: true },
    ]);
    await service.takeOver(1, 'view-a', async () => undefined);
    expect(h.removeCookie).not.toHaveBeenCalled();
    expect(h.setCookie).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        domain: '.agent.test',
        path: '/account',
        name: 'login',
        expirationDate: 0,
      })
    );
  });

  it.each(['httpOnly', 'secure'] as const)(
    'expires the old cookie using its original flags before downgrading %s',
    async (flag) => {
      const service = await runtime();
      await service.initialize();
      h.playwrightCookies.mockResolvedValue([{ ...agentCookie, [flag]: false }]);
      h.nativeCookies.mockResolvedValue([
        {
          ...nativeCookie,
          domain: 'agent.test',
          hostOnly: true,
        },
      ]);
      let oldCookieExists = true;
      h.setCookie.mockImplementation(async (details) => {
        if (details.expirationDate === 0) {
          expect(details).toMatchObject({ httpOnly: true, secure: true });
          expect(details.url).toBe('https://agent.test/account');
          oldCookieExists = false;
        } else if (oldCookieExists) throw new Error('Cannot overwrite protected cookie');
      });
      await service.takeOver(1, 'view-a', async () => undefined);
      expect(h.setCookie).toHaveBeenCalledTimes(2);
      expect(h.setCookie).toHaveBeenLastCalledWith(
        expect.objectContaining({
          value: 'agent-token',
          [flag]: false,
        })
      );
      expect(oldCookieExists).toBe(false);
    }
  );

  it('does not promote partitioned native cookies into the unpartitioned agent session', async () => {
    const service = await runtime();
    await service.initialize();
    await service.takeOver(1, 'view-a', async () => undefined);
    const cookies = [
      { ...agentCookie, value: 'first-party' },
      {
        ...agentCookie,
        value: 'partition-a',
        partitionKey: { topLevelSite: 'https://other.test', hasCrossSiteAncestor: true },
      },
      { ...agentCookie, value: 'opaque-partition', partitionKeyOpaque: true },
    ];
    h.nativeCdpCookies.mockResolvedValue(cookies);
    // Electron's public Cookie shape drops partition metadata from all entries.
    h.nativeCookies.mockResolvedValue(
      cookies.map((cookie) => ({
        ...nativeCookie,
        domain: cookie.domain,
        value: cookie.value,
      }))
    );
    await service.handBack(1, 'view-a', async () => 'https://agent.test/account');
    expect(h.addCookies).toHaveBeenCalledExactlyOnceWith([
      {
        ...agentCookie,
        value: 'first-party',
      },
    ]);
  });

  it('releases its cookie-read debugger but preserves an existing debugger attachment', async () => {
    const service = await runtime();
    await service.initialize();
    await service.takeOver(1, 'view-a', async () => undefined);
    expect(h.attachDebugger).toHaveBeenCalledOnce();
    expect(h.detachDebugger).toHaveBeenCalledOnce();
    h.attachDebugger.mockClear();
    h.detachDebugger.mockClear();
    h.debuggerAttached = true;
    await service.handBack(1, 'view-a', async () => 'https://agent.test/account');
    expect(h.attachDebugger).not.toHaveBeenCalled();
    expect(h.detachDebugger).not.toHaveBeenCalled();
    expect(h.debuggerAttached).toBe(true);
  });

  it('does not promote opaque agent partitions or clear unrelated partitioned cookies on hand-back', async () => {
    const service = await runtime();
    await service.initialize();
    const firstParty = { ...agentCookie, value: 'first-party' };
    const opaque = { ...agentCookie, value: 'opaque' };
    h.playwrightCookies.mockResolvedValue([firstParty, opaque]);
    h.agentCdpCookies.mockResolvedValue([firstParty, { ...opaque, partitionKeyOpaque: true }]);
    await service.takeOver(1, 'view-a', async () => undefined);
    expect(h.setCookie).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ value: 'first-party' })
    );
    await service.handBack(1, 'view-a', async () => 'https://agent.test/account');
    expect(h.clearCookies).not.toHaveBeenCalled();
    expect(h.expireAgentCookie).toHaveBeenCalledExactlyOnceWith({
      ...firstParty,
      value: '',
      expires: 0,
    });
  });
});
