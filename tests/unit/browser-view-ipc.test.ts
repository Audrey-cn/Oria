import { beforeEach, describe, expect, it, vi } from 'vitest';

const harness = vi.hoisted(() => ({
  handlers: new Map<string, (...args: any[]) => any>(),
  windows: new Map<number, object>(),
  service: {
    open: vi.fn(),
    close: vi.fn(),
    navigate: vi.fn(),
    goBack: vi.fn(),
    goForward: vi.fn(),
    reload: vi.fn(),
    stop: vi.fn(),
    openDevTools: vi.fn(),
    findInPage: vi.fn(),
    downloadAction: vi.fn(),
    listDownloads: vi.fn(() => [] as unknown[]),
    getNavigationState: vi.fn(() => ({
      url: 'https://example.com/',
      canGoBack: false,
      canGoForward: false,
      isLoading: false,
    })),
    setAudioMuted: vi.fn(() => true),
    setZoom: vi.fn(() => true),
    getZoom: vi.fn(() => 1),
    getUrl: vi.fn(() => null),
    setBounds: vi.fn(),
    read: vi.fn(async () => null),
    assist: vi.fn(async () => 'ok'),
    cancelAssist: vi.fn(),
    setInteractive: vi.fn(() => true),
    hitTest: vi.fn(async () => null),
  },
}));

vi.mock('electron', () => ({
  ipcMain: {
    handle: vi.fn((channel: string, handler: (...args: any[]) => any) =>
      harness.handlers.set(channel, handler)
    ),
  },
  BrowserWindow: {
    fromWebContents: vi.fn((sender: { id: number }) => harness.windows.get(sender.id) ?? null),
  },
}));

vi.mock('@electron/modules/browser-view/service', () => ({ browserViewService: harness.service }));

function event(id = 1) {
  return { sender: { id, isDestroyed: () => false, once: vi.fn(), send: vi.fn() } };
}

describe('Browser view IPC', () => {
  beforeEach(() => {
    harness.handlers.clear();
    harness.windows.clear();
    vi.clearAllMocks();
  });

  it('accepts only scoped assisted actions and never accepts a supplied approval or selector', async () => {
    const { registerBrowserViewIpc } = await import('@electron/modules/browser-view/ipc');
    registerBrowserViewIpc();
    const renderer = event(5);
    const handle = harness.handlers.get('browser-view:assist')!;
    const cancel = harness.handlers.get('browser-view:cancel-assist')!;
    const target = { scopeId: 'oria-core-preview:s1:t', sessionId: 's1', requestId: 'r' };
    const base = { ...target, expectedUrl: 'https://mail.google.com/' };
    const ref = '4d593d96-8d41-4e48-ae7f-96a724e23834.1';
    for (const operation of [
      { action: 'inspect_page', approved: true },
      { action: 'inspect_page', manualCopy: true },
      { action: 'submit_form', ref, text: 'bad' },
      { action: 'fill_draft', ref, text: 'x', submit: true },
      { action: 'fill_draft', ref, text: 'x'.repeat(2001) },
      { action: 'fill_draft', ref, text: 'A\u202eB' },
      { action: 'fill_draft', ref: '#field', text: 'unsafe' },
      { action: 'click', selector: 'form' },
      { action: 'evaluate', code: 'anything' },
      { action: 'submit_form', ref: '1' },
    ])
      expect(await handle(renderer, { ...base, operation })).toEqual({ ok: false });
    expect(harness.service.assist).not.toHaveBeenCalled();
    for (const operation of [
      { action: 'inspect_page' },
      { action: 'fill_draft', ref, text: 'Draft' },
      { action: 'submit_form', ref },
    ]) {
      const input = { ...base, operation };
      expect(await handle(renderer, input)).toEqual({ ok: true, value: 'ok' });
      expect(harness.service.assist).toHaveBeenLastCalledWith(renderer.sender, input);
    }
    expect(await cancel(renderer, { ...target, ownerId: 999 })).toEqual({ ok: false });
    expect(await cancel(renderer, target)).toEqual({ ok: true });
    expect(harness.service.cancelAssist).toHaveBeenCalledWith(renderer.sender, target);
  });

  it('sets audio only for the requested owner and validates the mute value', async () => {
    const { registerBrowserViewIpc } = await import('@electron/modules/browser-view/ipc');
    registerBrowserViewIpc();
    const renderer = event(7);
    const handler = harness.handlers.get('browser:set-audio-muted')!;
    await expect(handler(renderer, { scopeId: 'tab', muted: true })).resolves.toEqual({
      ok: true,
      audioMuted: true,
    });
    expect(harness.service.setAudioMuted).toHaveBeenCalledWith(renderer.sender, 'tab', true);
    await expect(handler(renderer, { scopeId: 'tab', muted: 'true' })).resolves.toMatchObject({
      ok: false,
    });
  });

  it('validates owner-scoped requests and never falls back to the main window', async () => {
    const { registerBrowserViewIpc } = await import('@electron/modules/browser-view/ipc');
    registerBrowserViewIpc();
    const renderer = event(7);
    const window = {};
    harness.windows.set(7, window);

    await expect(
      harness.handlers.get('browser-view:open')?.(renderer, {
        scopeId: 'oria-core-preview:s1',
        url: 'https://example.com',
      })
    ).resolves.toEqual({ ok: true });
    expect(harness.service.open).toHaveBeenCalledWith(
      renderer.sender,
      window,
      'oria-core-preview:s1',
      'https://example.com/'
    );

    await expect(
      harness.handlers.get('browser-view:navigate')?.(renderer, {
        scopeId: 'oria-core-preview:s1',
        url: 'javascript:alert(1)',
      })
    ).resolves.toMatchObject({ ok: false });
    expect(harness.service.navigate).not.toHaveBeenCalled();

    await expect(
      harness.handlers.get('browser-view:open')?.(event(8), {
        scopeId: 'oria-core-preview:s1',
        url: 'https://example.com',
      })
    ).resolves.toEqual({ ok: false, error: 'No parent window available.' });
  });

  it('enforces strict scope and bounds schemas and returns owner-scoped reads', async () => {
    const { registerBrowserViewIpc } = await import('@electron/modules/browser-view/ipc');
    registerBrowserViewIpc();
    const renderer = event(4);
    harness.windows.set(4, {});
    harness.service.read.mockResolvedValueOnce({
      kind: 'url',
      requested_url: 'https://example.com/',
      current_url: 'https://example.com/',
      url: 'https://example.com/',
      title: 'Example',
      text: 'body',
      start: 0,
      end: 4,
      total_chars: 4,
    });

    await expect(
      harness.handlers.get('browser-view:set-bounds')?.(renderer, {
        scopeId: 'scope',
        bounds: { x: 1, y: 2, width: 300, height: 200 },
      })
    ).resolves.toEqual({ ok: true });
    expect(harness.service.setBounds).toHaveBeenCalledWith(renderer.sender, 'scope', {
      x: 1,
      y: 2,
      width: 300,
      height: 200,
    });

    await expect(
      harness.handlers.get('browser-view:read')?.(renderer, {
        scopeId: 'scope',
        start: 0,
        count: 24_000,
      })
    ).resolves.toMatchObject({ ok: true, value: { text: 'body' } });
    expect(harness.service.read).toHaveBeenCalledWith(renderer.sender, 'scope', {
      start: 0,
      count: 24_000,
    });
    const read = harness.handlers.get('browser-view:read')!;
    await expect(read(renderer, { scopeId: 'scope', manualCopy: 'true' })).resolves.toMatchObject({
      ok: false,
    });
    await read(renderer, { scopeId: 'scope', manualCopy: true, start: 123 });
    expect(harness.service.read).toHaveBeenLastCalledWith(renderer.sender, 'scope', {
      manualCopy: true,
      start: 123,
    });

    await expect(
      harness.handlers.get('browser-view:set-bounds')?.(renderer, {
        scopeId: '',
        bounds: { x: -1, y: 0, width: 1, height: 1 },
        extra: true,
      })
    ).resolves.toMatchObject({ ok: false });
  });

  it('routes comment-mode passthrough and element hit-test requests（2026-08-27 勘误 #3/#4）', async () => {
    const { registerBrowserViewIpc } = await import('@electron/modules/browser-view/ipc');
    registerBrowserViewIpc();
    const renderer = event(9);
    harness.windows.set(9, {});

    await expect(
      harness.handlers.get('browser-view:set-interactive')?.(renderer, {
        scopeId: 'oria-core-preview:s1',
        interactive: false,
      })
    ).resolves.toEqual({ ok: true });
    expect(harness.service.setInteractive).toHaveBeenCalledWith(
      renderer.sender,
      'oria-core-preview:s1',
      false
    );

    harness.service.hitTest.mockResolvedValueOnce({
      tagName: 'button',
      selector: 'div#app > button:nth-of-type(2)',
      text: '提交',
    });
    await expect(
      harness.handlers.get('browser-view:hit-test')?.(renderer, {
        scopeId: 'oria-core-preview:s1',
        x: 120.5,
        y: 80,
      })
    ).resolves.toMatchObject({ ok: true, hit: { tagName: 'button', text: '提交' } });
    expect(harness.service.hitTest).toHaveBeenCalledWith(renderer.sender, 'oria-core-preview:s1', {
      x: 120.5,
      y: 80,
    });

    // 非法载荷（缺 interactive / 越界坐标）拒绝
    await expect(
      harness.handlers.get('browser-view:set-interactive')?.(renderer, { scopeId: 's' })
    ).resolves.toMatchObject({ ok: false });
    await expect(
      harness.handlers.get('browser-view:hit-test')?.(renderer, {
        scopeId: 's',
        x: -5,
        y: 0,
      })
    ).resolves.toMatchObject({ ok: false });
  });

  it('routes native navigation with the requesting owner and returns authoritative state', async () => {
    const { registerBrowserViewIpc } = await import('@electron/modules/browser-view/ipc');
    registerBrowserViewIpc();
    const renderer = event(801);
    for (const [channel, method] of [
      ['go-back', 'goBack'],
      ['go-forward', 'goForward'],
      ['reload', 'reload'],
    ] as const) {
      const handler = harness.handlers.get(`browser-view:${channel}`);
      expect(handler).toBeTypeOf('function');
      await expect(handler?.(renderer, { scopeId: 'native' })).resolves.toMatchObject({
        ok: true,
        state: { url: 'https://example.com/' },
      });
      expect(harness.service[method]).toHaveBeenCalledWith(renderer.sender, 'native');
      await expect(handler?.(renderer, { scopeId: 'native', ownerId: 999 })).resolves.toMatchObject(
        { ok: false }
      );
    }
    await expect(
      harness.handlers.get('browser-view:get-navigation-state')?.(renderer, { scopeId: 'native' })
    ).resolves.toMatchObject({ ok: true, state: { canGoBack: false } });
    harness.service.getNavigationState.mockReturnValueOnce(null as never);
    await expect(
      harness.handlers.get('browser-view:get-navigation-state')?.(event(802), { scopeId: 'native' })
    ).resolves.toMatchObject({ ok: false });
  });

  it('awaits navigation rejection and returns failures for native commands', async () => {
    const { registerBrowserViewIpc } = await import('@electron/modules/browser-view/ipc');
    registerBrowserViewIpc();
    const renderer = event(803);
    harness.service.navigate.mockRejectedValueOnce(new Error('load failed'));
    await expect(
      harness.handlers.get('browser-view:navigate')?.(renderer, {
        scopeId: 'scope',
        url: 'https://example.com/',
      })
    ).resolves.toEqual({ ok: false, error: 'load failed' });
    harness.service.reload.mockRejectedValueOnce(new Error('reload failed'));
    const handler = harness.handlers.get('browser-view:reload');
    expect(handler).toBeTypeOf('function');
    await expect(handler?.(renderer, { scopeId: 'scope' })).resolves.toEqual({
      ok: false,
      error: 'reload failed',
    });
  });

  it('accepts finite zoom for service clamping and rejects malformed or nonfinite zoom', async () => {
    const { registerBrowserViewIpc } = await import('@electron/modules/browser-view/ipc');
    registerBrowserViewIpc();
    const renderer = event(804);
    const handler = harness.handlers.get('browser-view:set-zoom')!;
    await expect(handler(renderer, { scopeId: 'scope', zoomFactor: 10 })).resolves.toEqual({
      ok: true,
    });
    expect(harness.service.setZoom).toHaveBeenCalledWith(renderer.sender, 'scope', 10);
    for (const zoomFactor of [NaN, Infinity, -Infinity, '1']) {
      await expect(handler(renderer, { scopeId: 'scope', zoomFactor })).resolves.toMatchObject({
        ok: false,
      });
    }
  });

  it('returns a useful error when native mouse passthrough is unavailable', async () => {
    const { registerBrowserViewIpc } = await import('@electron/modules/browser-view/ipc');
    registerBrowserViewIpc();
    harness.service.setInteractive.mockReturnValueOnce(false);
    await expect(
      harness.handlers.get('browser-view:set-interactive')?.(event(805), {
        scopeId: 'scope',
        interactive: false,
      })
    ).resolves.toMatchObject({ ok: false, error: expect.stringContaining('unavailable') });
  });
});

describe('Browser view Round 5 IPC validation', () => {
  beforeEach(() => {
    harness.handlers.clear();
    vi.clearAllMocks();
  });
  it('routes stop, devtools and find through the sender and rejects forged options', async () => {
    const { registerBrowserViewIpc } = await import('@electron/modules/browser-view/ipc');
    registerBrowserViewIpc();
    const renderer = event(900);
    for (const [channel, method] of [
      ['stop', 'stop'],
      ['open-devtools', 'openDevTools'],
    ] as const) {
      const handler = harness.handlers.get(`browser-view:${channel}`);
      expect(handler).toBeTypeOf('function');
      await expect(handler?.(renderer, { scopeId: 'scope' })).resolves.toEqual({ ok: true });
      expect(harness.service[method]).toHaveBeenCalledWith(renderer.sender, 'scope');
      await expect(handler?.(renderer, { scopeId: 'scope', ownerId: 123 })).resolves.toMatchObject({
        ok: false,
      });
    }
    const find = harness.handlers.get('browser-view:find-in-page');
    expect(find).toBeTypeOf('function');
    await expect(
      find?.(renderer, {
        scopeId: 'scope',
        text: '',
        options: { forward: false, findNext: true, matchCase: false },
      })
    ).resolves.toEqual({ ok: true });
    expect(harness.service.findInPage).toHaveBeenCalledWith(renderer.sender, 'scope', '', {
      forward: false,
      findNext: true,
      matchCase: false,
    });
    for (const input of [
      { scopeId: 'scope', text: 'hello', options: { findNext: 'true' } },
      { scopeId: 'scope', text: 'hello', options: { secret: true } },
      { scopeId: 'scope', text: 'a'.repeat(16_385) },
    ])
      await expect(find?.(renderer, input)).resolves.toMatchObject({ ok: false });
  });
  it('validates owner-scoped download actions and rejects renderer-supplied paths', async () => {
    const { registerBrowserViewIpc } = await import('@electron/modules/browser-view/ipc');
    registerBrowserViewIpc();
    const renderer = event(901);
    const action = harness.handlers.get('browser-view:download-action');
    expect(action).toBeTypeOf('function');
    for (const name of ['pause', 'resume', 'cancel', 'open', 'show-in-folder']) {
      await expect(
        action?.(renderer, { scopeId: 'scope', downloadId: 'tracked', action: name })
      ).resolves.toEqual({ ok: true });
      expect(harness.service.downloadAction).toHaveBeenCalledWith(
        renderer.sender,
        'scope',
        'tracked',
        name
      );
    }
    for (const input of [
      { scopeId: 'scope', downloadId: '', action: 'cancel' },
      { scopeId: 'scope', downloadId: 'tracked', action: 'delete' },
      { scopeId: 'scope', downloadId: 'tracked', action: 'open', savePath: '/etc/passwd' },
      { scopeId: 'scope', downloadId: 'tracked', action: 'cancel', ownerId: 901 },
    ])
      await expect(action?.(renderer, input)).resolves.toMatchObject({ ok: false });
    harness.service.downloadAction.mockRejectedValueOnce(new Error('Download not found.'));
    await expect(
      action?.(renderer, { scopeId: 'scope', downloadId: 'other', action: 'cancel' })
    ).resolves.toEqual({ ok: false, error: 'Download not found.' });
  });
});

describe('Browser viewport clipping IPC validation', () => {
  it('accepts full viewport sizes with negative offsets and rejects invalid child geometry', async () => {
    harness.handlers.clear();
    vi.clearAllMocks();
    const { registerBrowserViewIpc } = await import('@electron/modules/browser-view/ipc');
    registerBrowserViewIpc();
    const renderer = event(902);
    const handler = harness.handlers.get('browser-view:set-bounds')!;
    const bounds = { x: 100.5, y: 100.125, width: 300.25, height: 300 };
    const viewport = { width: 1280, height: 900, offsetX: -200.5, offsetY: 0 };
    await expect(handler(renderer, { scopeId: 'scope', bounds, viewport })).resolves.toEqual({
      ok: true,
    });
    expect(harness.service.setBounds).toHaveBeenCalledWith(
      renderer.sender,
      'scope',
      bounds,
      viewport
    );
    for (const bad of [
      { ...viewport, width: 0 },
      { ...viewport, height: Infinity },
      { ...viewport, offsetX: 1 },
      { ...viewport, offsetY: -1_000_001 },
      { ...viewport, offsetY: NaN },
      { ...viewport, extra: true },
    ])
      await expect(
        handler(renderer, { scopeId: 'scope', bounds, viewport: bad })
      ).resolves.toMatchObject({ ok: false });
  });
});

describe('Browser download snapshot IPC', () => {
  it('validates scope and returns only snapshots requested through the sender', async () => {
    harness.handlers.clear();
    vi.clearAllMocks();
    const { registerBrowserViewIpc } = await import('@electron/modules/browser-view/ipc');
    registerBrowserViewIpc();
    const renderer = event(903);
    const handler = harness.handlers.get('browser-view:list-downloads');
    expect(handler).toBeTypeOf('function');
    const snapshots = [{ downloadId: 'tracked', scopeId: 'scope', state: 'completed', done: true }];
    harness.service.listDownloads.mockReturnValueOnce(snapshots);
    await expect(handler?.(renderer, { scopeId: 'scope' })).resolves.toEqual({
      ok: true,
      downloads: snapshots,
    });
    expect(harness.service.listDownloads).toHaveBeenCalledWith(renderer.sender, 'scope');
    for (const input of [
      { scopeId: '' },
      { scopeId: 'a'.repeat(257) },
      { scopeId: 'scope', ownerId: 999 },
      { scopeId: 'scope', savePath: '/private' },
    ]) {
      await expect(handler?.(renderer, input)).resolves.toMatchObject({ ok: false });
    }
    expect(harness.service.listDownloads).toHaveBeenCalledOnce();
    harness.service.listDownloads.mockImplementationOnce(() => {
      throw new Error('Browser owner was closed.');
    });
    await expect(handler?.(renderer, { scopeId: 'scope' })).resolves.toEqual({
      ok: false,
      error: 'Browser owner was closed.',
    });
  });
});
