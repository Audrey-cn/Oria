import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';

import {
  OriaCoreDesktopSurfaceController,
  isOriaCoreHttpPreviewTarget,
  isOriaCoreNotProjectWorkspaceError,
  type OriaCoreDesktopSurfacePorts,
} from '../../src/modules/oria-shell/model/desktop-surface-controller';
import {
  emptyOriaCoreDesktopWorkspaceState,
  readWorkspacePreview,
  reduceOriaCoreDesktopWorkspaceState,
  type OriaCoreDesktopWorkspaceAction,
} from '../../src/modules/oria-shell/model/desktop-workspace-state';
import type { OriaCoreHostEventView } from '../../src/modules/oria-shell/model/types';
import { useOriaCoreDesktopSurface } from '../../src/modules/oria-shell/hooks/useOriaCoreDesktopSurface';

const terminalResult = {
  total_lines: 2,
  start: 0,
  end: 2,
  viewport_rows: 24,
  cursor_row: 1,
  text: 'one\ntwo',
};

const previewResult = {
  kind: 'url' as const,
  url: 'https://example.com',
  title: 'Example',
  text: 'page',
  start: 0,
  end: 4,
  total_chars: 4,
};

const windowResult = {
  frontmost: { app: 'Code', title: 'editor.ts' },
  platform: 'darwin',
  window: {
    app: 'Code',
    bounds: { x: 10, y: 20, width: 800, height: 600 },
    id: 17,
    title: 'editor.ts',
  },
};

const resolvedUrl = {
  kind: 'url' as const,
  source: 'https://example.com',
  label: 'Example',
  url: 'https://example.com',
};

const resolvedFile = {
  kind: 'file' as const,
  source: './report.md',
  label: 'report.md',
  path: '/workspace/report.md',
  previewKind: 'text' as const,
  language: 'markdown',
  content: '# report',
  byteSize: 8,
  truncated: false,
};

const readKinds = ['terminal', 'preview', 'window'] as const;
type ReadKind = (typeof readKinds)[number];

function readRequestType(kind: ReadKind) {
  return `${kind}.read.request`;
}

function readExpireType(kind: ReadKind) {
  return `${kind}.read.expire`;
}

function readCallCounts(ports: OriaCoreDesktopSurfacePorts) {
  return {
    terminal: vi.mocked(ports.readTerminal).mock.calls.length,
    preview: vi.mocked(ports.readPreview).mock.calls.length,
    window: vi.mocked(ports.readWindowBelow).mock.calls.length,
  };
}

function event(
  type: string,
  sessionId: string | undefined,
  payload: unknown
): OriaCoreHostEventView {
  return {
    ownerId: 7,
    receivedAt: 1_786_407_600_000,
    type,
    payload,
    ...(sessionId ? { session_id: sessionId } : {}),
  };
}

function request(type: string, sessionId: string, requestId: string, extra = {}) {
  return event(type, sessionId, { request_id: requestId, ...extra });
}

function expire(type: string, sessionId: string, requestId: string) {
  return event(type, sessionId, { request_id: requestId });
}

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

function setup(overrides: Partial<OriaCoreDesktopSurfacePorts> = {}) {
  let activeSessionId: string | null = 's1';
  const actions: OriaCoreDesktopWorkspaceAction[] = [];
  const ports: OriaCoreDesktopSurfacePorts = {
    activeSessionId: () => activeSessionId,
    readTerminal: vi.fn(() => terminalResult),
    readPreview: vi.fn(async () => previewResult),
    readWindowBelow: vi.fn(async () => windowResult),
    resolvePreviewTarget: vi.fn(async (_sessionId, target) =>
      target.startsWith('.') ? resolvedFile : resolvedUrl
    ),
    applyReaction: vi.fn(),
    respond: vi.fn(async () => undefined),
    dispatch: (action) => actions.push(action),
    report: vi.fn(),
    ...overrides,
  };
  return {
    actions,
    controller: new OriaCoreDesktopSurfaceController(ports),
    ports,
    setActiveSessionId(value: string | null) {
      activeSessionId = value;
    },
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('OriaCoreDesktopSurfaceController assisted preview', () => {
  const ref = '12345678-abcd-abcd-abcd-0123456789ab.1';
  const ask = (id: string, operation: object = { action: 'inspect_page' }, sessionId = 's1') =>
    request('preview.act.request', sessionId, id, operation);

  function granted() {
    const cancel = vi.fn();
    const run = async (signal: AbortSignal) => {
      signal.addEventListener('abort', cancel);
      return JSON.stringify({ success: true, controls: [{ ref }] });
    };
    return { cancel, ...setup({ bindPreviewAction: () => ({ isCurrent: () => true, run }) }) };
  }

  it.each([
    event('message.complete', 's1', { status: 'interrupted' }),
    event('turn.complete', 's1', { stop_reason: 'cancelled' }),
    event('turn.completed', 's1', { stopReason: 'failed' }),
    event('host.runtime-exit', undefined, {}),
    event('session.end', 's1', {}),
    event('error', 's1', {}),
    expire('preview.act.expire', 's1', 'a'),
  ])('revokes a settled draft on $type for its session', async (terminal) => {
    const { controller, cancel } = granted();
    await controller.handle(ask('a'));
    await controller.handle(event('session.end', 's2', {}));
    await controller.handle(expire('preview.act.expire', 's1', 'other'));
    expect(cancel).not.toHaveBeenCalled();
    await controller.handle(terminal);
    expect(cancel).toHaveBeenCalledOnce();
  });

  it.each(['reject', 'false'])('revokes a draft if the gateway returns %s', async (reason) => {
    const { controller, ports, cancel } = granted();
    if (reason === 'reject') vi.mocked(ports.respond).mockRejectedValueOnce(new Error('gone'));
    else vi.mocked(ports.respond).mockResolvedValueOnce(false);
    await controller.handle(ask('a'));
    expect(cancel).toHaveBeenCalledOnce();
  });

  it('keeps a newer draft when an older gateway reply fails late', async () => {
    const { controller, ports, cancel } = granted();
    const started = deferred<void>();
    const delivered = deferred<boolean>();
    vi.mocked(ports.respond).mockImplementationOnce(() => {
      started.resolve();
      return delivered.promise;
    });
    const first = controller.handle(ask('a'));
    await started.promise;
    await controller.handle(ask('b'));
    delivered.resolve(false);
    await first;
    expect(cancel).not.toHaveBeenCalled();
    controller.releaseSession('s1');
    expect(cancel).toHaveBeenCalledOnce();
  });

  it.each([
    { action: 'inspect_page' },
    { action: 'fill_draft', ref, text: 'Only a draft' },
    { action: 'submit_form', ref },
  ])('accepts one exact $action request and relays the native value once', async (operation) => {
    vi.useFakeTimers();
    const value = '{"success":true, "title":"Approved"}';
    const run = vi.fn(async () => value);
    const bindPreviewAction = vi.fn(() => ({ isCurrent: () => true, run }));
    const { controller, ports, actions } = setup({ bindPreviewAction });
    await Promise.all([
      controller.handle(ask('a', operation)),
      controller.handle(ask('a', operation)),
    ]);
    await vi.advanceTimersByTimeAsync(100_000);
    await controller.handle(ask('a', operation));
    expect(bindPreviewAction).toHaveBeenCalledExactlyOnceWith('s1', 'a', operation);
    expect(run).toHaveBeenCalledOnce();
    expect(ports.respond).toHaveBeenCalledExactlyOnceWith({
      kind: 'previewAct',
      sessionId: 's1',
      requestId: 'a',
      text: value,
    });
    expect(actions).toEqual([]);
    expect(ports.readPreview).not.toHaveBeenCalled();
    expect(ports.resolvePreviewTarget).not.toHaveBeenCalled();
  });

  it('fails closed on malformed, expired, background and overlapping open requests', async () => {
    const bindPreviewAction = vi.fn(() => null);
    const { controller, ports } = setup({
      bindPreviewAction,
      resolvePreviewTarget: () => new Promise(() => {}),
    });
    const invalid = [
      { action: 'inspect_page', url: 'https://private.test' },
      { action: 'inspect_page', ref },
      { action: 'fill_draft', ref, text: 'private', submit: true },
      { action: 'fill_draft', ref, text: 'p'.repeat(2001) },
      { action: 'fill_draft', ref, text: '' },
      { action: 'submit_form', ref, text: 'private' },
      { action: 'submit_form', ref: '#private' },
      { action: 'submit_form', ref: ref.toUpperCase() },
      { action: 'submit_form', ref: ref + '000' },
      { action: 'click' },
    ];
    for (const [i, operation] of invalid.entries())
      await controller.handle(ask(String(i), operation));
    await controller.handle(expire('preview.act.expire', 's1', 'old'));
    await controller.handle(ask('old'));
    await controller.handle(ask('background', undefined, 's2'));
    void controller.openPreview('s1', 'https://other.test', { focus: true });
    await controller.handle(ask('opening'));
    expect(bindPreviewAction).not.toHaveBeenCalled();
    expect(ports.respond).toHaveBeenCalledTimes(invalid.length + 2);
    for (const [reply] of vi.mocked(ports.respond).mock.calls) {
      expect(JSON.parse(reply.text)).toMatchObject({ success: false, error: expect.any(String) });
      expect(reply.text).not.toContain('private');
    }
    controller.dispose();
  });
});

describe('OriaCoreDesktopSurfaceController read requests', () => {
  it('retains settled IDs across the native 45-second timeout, then expires them', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const { controller, ports } = setup();

    await controller.handle(request('terminal.read.request', 's1', 'ttl'));
    await vi.advanceTimersByTimeAsync(45_000);
    await controller.handle(request('terminal.read.request', 's1', 'ttl'));
    expect(ports.respond).toHaveBeenCalledOnce();

    await vi.advanceTimersByTimeAsync(15_001);
    await controller.handle(request('terminal.read.request', 's1', 'ttl'));
    expect(ports.respond).toHaveBeenCalledTimes(2);
  });

  it('bounds settled request history and evicts the least-recently-settled ID', async () => {
    const { controller, ports } = setup();
    for (let index = 0; index <= 4_096; index += 1) {
      await controller.handle(request('terminal.read.request', 's1', `bounded-${index}`));
    }

    await controller.handle(request('terminal.read.request', 's1', 'bounded-4096'));
    expect(ports.respond).toHaveBeenCalledTimes(4_097);
    await controller.handle(request('terminal.read.request', 's1', 'bounded-0'));
    expect(ports.respond).toHaveBeenCalledTimes(4_098);
  });

  it.each(readKinds)(
    'keeps a pending %s request independent from other kinds sharing its ID',
    async (pendingKind) => {
      const { controller, ports } = setup();
      const requestId = `pending-${pendingKind}`;

      const pending = controller.handle(request(readRequestType(pendingKind), 's1', requestId));
      const crossKind = readKinds
        .filter((kind) => kind !== pendingKind)
        .map((kind) => controller.handle(request(readRequestType(kind), 's1', requestId)));
      const duplicate = controller.handle(request(readRequestType(pendingKind), 's1', requestId));
      await Promise.all([pending, duplicate, ...crossKind]);

      expect(readCallCounts(ports)).toEqual({ terminal: 1, preview: 1, window: 1 });
      expect(ports.respond).toHaveBeenCalledTimes(3);
      expect(
        vi
          .mocked(ports.respond)
          .mock.calls.map(([response]) => response.kind)
          .sort()
      ).toEqual(['preview', 'terminal', 'window']);
    }
  );

  it.each(readKinds)(
    'keeps an answered %s request independent from other kinds sharing its ID',
    async (answeredKind) => {
      const { controller, ports } = setup();
      const requestId = `answered-${answeredKind}`;

      await controller.handle(request(readRequestType(answeredKind), 's1', requestId));
      await controller.handle(request(readRequestType(answeredKind), 's1', requestId));
      for (const kind of readKinds.filter((candidate) => candidate !== answeredKind)) {
        await controller.handle(request(readRequestType(kind), 's1', requestId));
      }

      expect(readCallCounts(ports)).toEqual({ terminal: 1, preview: 1, window: 1 });
      expect(ports.respond).toHaveBeenCalledTimes(3);
    }
  );

  it.each(readKinds)(
    'keeps an expired %s request independent from other kinds sharing its ID',
    async (expiredKind) => {
      const { controller, ports } = setup();
      const requestId = `expired-${expiredKind}`;

      await controller.handle(expire(readExpireType(expiredKind), 's1', requestId));
      for (const kind of readKinds) {
        await controller.handle(request(readRequestType(kind), 's1', requestId));
      }

      expect(readCallCounts(ports)).toEqual({
        terminal: expiredKind === 'terminal' ? 0 : 1,
        preview: expiredKind === 'preview' ? 0 : 1,
        window: expiredKind === 'window' ? 0 : 1,
      });
      expect(ports.respond).toHaveBeenCalledTimes(2);
      expect(vi.mocked(ports.respond).mock.calls.map(([response]) => response.kind)).not.toContain(
        expiredKind
      );
    }
  );

  it('serializes a terminal read once and scopes duplicate IDs per session', async () => {
    const { controller, ports } = setup();

    await controller.handle(request('terminal.read.request', 's1', 'r1', { start: 1, count: 2 }));
    await controller.handle(request('terminal.read.request', 's1', 'r1', { start: 1, count: 2 }));
    await controller.handle(request('terminal.read.request', 's2', 'r1'));

    expect(ports.readTerminal).toHaveBeenCalledTimes(2);
    expect(ports.readTerminal).toHaveBeenNthCalledWith(1, 's1', { start: 1, count: 2 });
    expect(ports.respond).toHaveBeenCalledTimes(2);
    expect(ports.respond).toHaveBeenNthCalledWith(1, {
      sessionId: 's1',
      kind: 'terminal',
      requestId: 'r1',
      text: JSON.stringify(terminalResult),
    });
  });

  it.each([
    {
      name: 'preview',
      type: 'preview.read.request',
      result: previewResult,
    },
    {
      name: 'window',
      type: 'window.read.request',
      result: windowResult,
    },
  ])('serializes a successful $name read at most once', async ({ name, type, result }) => {
    const { controller, ports } = setup();

    await controller.handle(
      request(type, 's1', `${name}-success`, {
        ...(name === 'preview' ? { start: 0, count: 4 } : {}),
      })
    );
    await controller.handle(request(type, 's1', `${name}-success`));

    expect(ports.respond).toHaveBeenCalledOnce();
    expect(ports.respond).toHaveBeenCalledWith({
      sessionId: 's1',
      kind: name,
      requestId: `${name}-success`,
      text: JSON.stringify(result),
    });
  });

  it.each([
    {
      name: 'terminal',
      type: 'terminal.read.request',
      readPort: 'readTerminal' as const,
    },
    { name: 'preview', type: 'preview.read.request', readPort: 'readPreview' as const },
    { name: 'window', type: 'window.read.request', readPort: 'readWindowBelow' as const },
  ])(
    'answers an empty $name read when no reader result exists',
    async ({ type, readPort, name }) => {
      const missingReader =
        readPort === 'readTerminal' ? vi.fn(() => null) : vi.fn(async () => null);
      const { controller, ports } = setup({ [readPort]: missingReader } as never);

      await controller.handle(request(type, 's1', `${name}-missing`));

      expect(ports.respond).toHaveBeenCalledOnce();
      expect(ports.respond).toHaveBeenCalledWith({
        sessionId: 's1',
        kind: name,
        requestId: `${name}-missing`,
        text: '',
      });
    }
  );

  it.each([
    {
      name: 'terminal',
      type: 'terminal.read.request',
      override: {
        readTerminal: vi.fn(() => {
          throw new Error('terminal unavailable');
        }),
      },
    },
    {
      name: 'preview',
      type: 'preview.read.request',
      override: {
        readPreview: vi.fn(async () => {
          throw new Error('preview unavailable');
        }),
      },
    },
    {
      name: 'window',
      type: 'window.read.request',
      override: {
        readWindowBelow: vi.fn(async () => {
          throw new Error('window unavailable');
        }),
      },
    },
  ])('answers an empty $name read when its port rejects', async ({ name, type, override }) => {
    const { controller, ports } = setup(override);

    await controller.handle(request(type, 's1', `${name}-failure`));

    expect(ports.respond).toHaveBeenCalledWith({
      sessionId: 's1',
      kind: name,
      requestId: `${name}-failure`,
      text: '',
    });
  });

  it('reports a response-port rejection and never retries that request', async () => {
    const respond = vi.fn(async () => {
      throw new Error('IPC closed');
    });
    const { controller, ports } = setup({ respond });

    await controller.handle(request('terminal.read.request', 's1', 'r-failed-response'));
    await controller.handle(request('terminal.read.request', 's1', 'r-failed-response'));

    expect(respond).toHaveBeenCalledOnce();
    expect(ports.report).toHaveBeenCalledWith(expect.stringMatching(/s1.*terminal.*response/i));
  });

  it.each([
    ['terminal.read.request', 'terminal.read.expire'],
    ['preview.read.request', 'preview.read.expire'],
    ['window.read.request', 'window.read.expire'],
  ])('ignores a %s request already ended by its matching %s', async (requestType, expireType) => {
    const { controller, ports } = setup();

    await controller.handle(expire(expireType, 's1', 'expired-first'));
    await controller.handle(request(requestType, 's1', 'expired-first'));

    expect(ports.respond).not.toHaveBeenCalled();
  });

  it.each([
    ['preview.read.request', 'preview.read.expire', 'readPreview'],
    ['window.read.request', 'window.read.expire', 'readWindowBelow'],
  ] as const)('drops a late %s result after %s', async (requestType, expireType, readPort) => {
    const read = deferred<typeof previewResult | typeof windowResult | null>();
    const { controller, ports } = setup({ [readPort]: vi.fn(() => read.promise) } as never);

    const pending = controller.handle(request(requestType, 's1', 'late'));
    await controller.handle(expire(expireType, 's1', 'late'));
    read.resolve(readPort === 'readPreview' ? previewResult : windowResult);
    await pending;

    expect(ports.respond).not.toHaveBeenCalledWith(expect.objectContaining({ requestId: 'late' }));
  });

  it('waits for the requested preview to open without blocking reads in other sessions', async () => {
    const target = deferred<typeof resolvedFile>();
    let workspace = emptyOriaCoreDesktopWorkspaceState();
    const { controller, ports } = setup({
      resolvePreviewTarget: vi.fn(() => target.promise),
      dispatch: (action) => {
        workspace = reduceOriaCoreDesktopWorkspaceState(workspace, action);
      },
      readPreview: vi.fn((sessionId, options) =>
        readWorkspacePreview(workspace, sessionId, options, async () => previewResult)
      ),
    });
    controller.openResolvedPreview('s1', { ...resolvedFile, path: '/workspace/previous.md' });
    controller.openResolvedPreview('s2', resolvedUrl);
    const opening = controller.handle(event('preview.open', 's1', { url: './report.md' }));
    const reading = controller.handle(request('preview.read.request', 's1', 'new-file'));
    await controller.handle(request('preview.read.request', 's2', 'other-session'));
    expect(ports.readPreview).toHaveBeenCalledOnce();
    expect(ports.readPreview).toHaveBeenCalledWith('s2', {}, expect.any(Function));
    expect(ports.respond).toHaveBeenCalledOnce();
    target.resolve(resolvedFile);
    await Promise.all([opening, reading]);
    expect(ports.readPreview).toHaveBeenLastCalledWith('s1', {}, expect.any(Function));
    const response = vi.mocked(ports.respond).mock.calls.at(-1)?.[0];
    expect(response).toMatchObject({ sessionId: 's1', kind: 'preview', requestId: 'new-file' });
    expect(JSON.parse(response!.text)).toMatchObject({
      kind: 'file',
      path: resolvedFile.path,
      text: '',
    });
  });

  it.each(['failed', 'superseded', 'expired', 'released', 'timeout'])(
    'never reads the previous preview after a %s open or read',
    async (reason) => {
      vi.useFakeTimers();
      const target = deferred<typeof resolvedFile>();
      const { controller, ports } = setup({ resolvePreviewTarget: vi.fn(() => target.promise) });
      const opening = controller.handle(event('preview.open', 's1', { url: './report.md' }));
      const reading = controller.handle(request('preview.read.request', 's1', 'new-file'));
      await Promise.resolve();
      if (reason === 'expired')
        await controller.handle(expire('preview.read.expire', 's1', 'new-file'));
      if (reason === 'released') controller.releaseSession('s1');
      if (reason === 'superseded') controller.openResolvedPreview('s1', resolvedUrl);
      if (reason === 'timeout') await vi.advanceTimersByTimeAsync(10_000);
      if (reason === 'failed') target.reject(new Error('outside workspace'));
      else target.resolve(resolvedFile);
      await Promise.all([opening, reading]);
      expect(ports.readPreview).not.toHaveBeenCalled();
      if (reason === 'expired' || reason === 'released') {
        expect(ports.respond).not.toHaveBeenCalled();
      } else {
        expect(ports.respond).toHaveBeenCalledExactlyOnceWith({
          sessionId: 's1',
          kind: 'preview',
          requestId: 'new-file',
          text: '',
        });
      }
    }
  );

  it('answers an empty preview before the native 45-second timeout', async () => {
    vi.useFakeTimers();
    const read = deferred<typeof previewResult | null>();
    const { controller, ports } = setup({ readPreview: vi.fn(() => read.promise) });

    const pending = controller.handle(request('preview.read.request', 's1', 'timeout'));
    await vi.advanceTimersByTimeAsync(9_999);
    expect(ports.respond).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await pending;

    expect(ports.respond).toHaveBeenCalledWith({
      sessionId: 's1',
      kind: 'preview',
      requestId: 'timeout',
      text: '',
    });
  });

  it('strictly rejects malformed request and expiry payloads', async () => {
    const { controller, ports } = setup();
    const malformed = [
      event('terminal.read.request', 's1', { request_id: '', start: 0 }),
      event('terminal.read.request', 's1', { request_id: 'bad-start', start: -1 }),
      event('preview.read.request', 's1', { request_id: 'bad-count', count: 1.5 }),
      event('window.read.request', 's1', { request_id: 'extra', start: 0 }),
      event('terminal.read.expire', 's1', { request_id: 7 }),
      event('preview.read.request', undefined, { request_id: 'no-session' }),
      event('window.read.request', 's1', []),
    ];

    for (const candidate of malformed) await controller.handle(candidate);

    expect(ports.readTerminal).not.toHaveBeenCalled();
    expect(ports.readPreview).not.toHaveBeenCalled();
    expect(ports.readWindowBelow).not.toHaveBeenCalled();
    expect(ports.respond).not.toHaveBeenCalled();
  });
});

describe('OriaCoreDesktopSurfaceController desktop events', () => {
  it.each([false, true])(
    'keeps one native browser scope across tool navigation (existing browser: %s)',
    async (existingBrowser) => {
      localStorage.clear();
      const originalApi = window.electronAPI;
      let onHostEvent: ((event: OriaCoreHostEventView) => void) | undefined;
      const onRevealWorkspace = vi.fn();
      Object.defineProperty(window, 'electronAPI', {
        configurable: true,
        value: {
          browserView: {
            close: vi.fn(async () => ({ ok: true })),
            read: vi.fn(),
            setBounds: vi.fn(),
          },
          oriaCore: {
            onEvent: (callback: typeof onHostEvent) => {
              onHostEvent = callback;
              return () => {
                onHostEvent = undefined;
              };
            },
            resolvePreviewTarget: async ({ target }: { target: string }) => ({
              kind: 'url',
              source: target,
              label: target,
              url: target,
            }),
          },
        },
      });
      const input = {
        activeSessionId: 's1',
        ownedSessionIds: ['s1'],
        workspaceKindBySessionId: { s1: 'projectless' as const },
        activeCwd: null,
        onMessageReaction: vi.fn(),
        onRevealSidebar: vi.fn(),
        onRevealChat: vi.fn(),
        onRevealWorkspace,
      };
      const view = renderHook(() => useOriaCoreDesktopSurface(input));
      try {
        if (existingBrowser) act(() => view.result.current.ensurePreviewTab());
        let firstScope: string | null = null;
        for (const url of [
          'https://one.example/',
          'https://two.example/',
          'https://two.example/final',
        ]) {
          await act(async () => {
            onHostEvent?.(event('tool.complete', 's1', { name: 'browser_exec', result: { url } }));
          });
          await waitFor(() => expect(view.result.current.previewUrl).toBe(url));
          firstScope ??= view.result.current.previewScopeId;
          expect(view.result.current.tabs).toHaveLength(1);
        }
        expect(view.result.current.state.previewTabs).toHaveLength(1);
        expect(view.result.current.previewScopeId).toBe(firstScope);
        expect(onRevealWorkspace).toHaveBeenCalledWith('preview');
      } finally {
        view.unmount();
        Object.defineProperty(window, 'electronAPI', { configurable: true, value: originalApi });
        localStorage.clear();
      }
    }
  );

  it.each([
    ['browser.progress', { url: 'https://example.com' }],
    ['tool.start', { name: 'browser_navigate', args: { url: 'https://example.com' } }],
    ['tool.start', { name: 'browser_exec', args: { code: 'new_tab("https://example.com")' } }],
    ['tool.complete', { name: 'browser_click', result: { page: { url: 'https://example.com' } } }],
    ['tool.complete', { name: 'browser_exec', result: '{"page":{"url":"https://example.com"}}' }],
    ['tool.start', { name: 'browser_navigate', args: '{"url":"https://example.com"}' }],
    ['tool.start', { name: 'browser_navigate', args: 'https://example.com' }],
    ['tool.complete', { name: 'browser_navigate', result: 'https://example.com' }],
    [
      'tool.complete',
      {
        name: 'browser_exec',
        result: {
          success: true,
          output: 'Title: Example\nURL: https://example.com\nLinks: https://other.example',
        },
      },
    ],
    ['tool.start', { name: 'browser_exec', args: { code: 'goto_url(url="https://example.com")' } }],
    [
      'tool.start',
      { name: 'browser_exec', args: { code: 'cdp("Page.navigate", url="https://example.com")' } },
    ],
  ])('mirrors navigated URLs from %s through the existing browser tab', async (type, payload) => {
    const { controller, actions } = setup();

    await controller.handle(event(type, 's1', payload));

    expect(actions).toEqual([
      {
        type: 'preview.open',
        sessionId: 's1',
        target: resolvedUrl,
        focus: true,
        origin: 'tab-nav',
      },
    ]);
  });

  it('does not navigate when browser_exec only prints a link', async () => {
    const { controller, actions } = setup();
    await controller.handle(
      event('tool.complete', 's1', {
        name: 'browser_exec',
        args: { code: 'print("https://example.com/help")' },
        result: { success: true, exit_code: 0, output: 'https://example.com/help\n' },
      })
    );
    expect(actions).toEqual([]);
  });

  it('uses the actual navigation code instead of a hyperlink printed in browser stdout', async () => {
    const { controller, ports } = setup();
    await controller.handle(
      event('tool.complete', 's1', {
        name: 'browser_exec',
        args: { code: 'new_tab("https://actual.example/")' },
        result: { success: true, exit_code: 0, output: 'Link: https://linked.example/\n' },
      })
    );
    expect(ports.resolvePreviewTarget).toHaveBeenCalledWith('s1', 'https://actual.example/');
  });

  it.each([
    { success: false, exit_code: 1, output: '' },
    { success: false, output: 'URL: https://failed.example/' },
    { exit_code: 2, url: 'https://failed.example/' },
    '{"success":false,"exit_code":1,"output":""}',
  ])(
    'does not mirror failed browser completions or fall back to failed args (%j)',
    async (result) => {
      const { controller, actions } = setup();
      await controller.handle(
        event('tool.complete', 's1', {
          name: 'browser_exec',
          args: { code: 'new_tab("https://failed.example/")' },
          result,
        })
      );
      expect(actions).toEqual([]);
    }
  );

  it('ignores URLs and navigation-like text inside print literals, comments, and generic result fields', async () => {
    const { controller, actions } = setup();
    await controller.handle(
      event('tool.complete', 's1', {
        name: 'browser_exec',
        args: {
          code: 'print(\'new_tab("https://help.example/")\')\n# goto_url("https://comment.example/")',
        },
        result: {
          success: true,
          output: 'See https://help.example/',
          stderr: 'https://stderr.example/',
          links: [{ url: 'https://link.example/' }],
        },
      })
    );
    expect(actions).toEqual([]);
  });

  it('does not promote a JSON link object printed to stdout into page metadata', async () => {
    const { controller, actions } = setup();
    await controller.handle(
      event('tool.complete', 's1', {
        name: 'browser_exec',
        args: { code: 'print(record)' },
        result: { success: true, exit_code: 0, output: '{"url":"https://linked.example/"}' },
      })
    );
    expect(actions).toEqual([]);
  });

  it('uses the completed browser URL ahead of the requested URL without stealing background focus', async () => {
    const { controller, actions, ports, setActiveSessionId } = setup();
    setActiveSessionId('visible');
    await controller.handle(
      event('tool.complete', 's1', {
        name: 'browser_exec',
        args: { code: 'goto_url("https://old.example")' },
        result: { url: 'https://example.com' },
      })
    );

    expect(ports.resolvePreviewTarget).toHaveBeenCalledWith('s1', 'https://example.com');
    expect(actions).toEqual([
      {
        type: 'preview.open',
        sessionId: 's1',
        target: resolvedUrl,
        focus: false,
        origin: 'tab-nav',
      },
    ]);
  });

  it('ignores unrelated tools, non-HTTP URLs, and cyclic browser payloads', async () => {
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    const { controller, actions } = setup();
    await controller.handle(
      event('tool.complete', 's1', { name: 'terminal', result: 'https://example.com' })
    );
    await controller.handle(
      event('tool.start', 's1', { name: 'browser_exec', args: { url: 'javascript:alert(1)' } })
    );
    await controller.handle(event('browser.progress', 's1', { result: cyclic }));
    expect(actions).toEqual([]);
  });

  it('requires a user action before navigating the shared browser to an account site', async () => {
    const { actions, controller, ports } = setup();
    const url = 'https://mail.google.com/mail/u/0/?token=private';
    await controller.handle(event('preview.open', 's1', { url }));
    await controller.handle(event('browser.progress', 's1', { url }));
    await controller.handle(event('tool.start', 's1', { name: 'browser_navigate', args: { url } }));
    await controller.handle(request('preview.read.request', 's1', 'after-block'));
    expect(ports.readPreview).not.toHaveBeenCalled();
    expect(ports.resolvePreviewTarget).not.toHaveBeenCalled();
    expect(JSON.stringify(vi.mocked(ports.report).mock.calls)).not.toContain('private');
    expect(actions).toEqual([]);
    await controller.openPreview('s1', 'https://mail.google.com/', { focus: true });
    expect(ports.resolvePreviewTarget).toHaveBeenCalledWith('s1', 'https://mail.google.com/');
    expect(actions).toHaveLength(1);
  });

  it('resolves both URL and relative-file preview.open payloads', async () => {
    const { actions, controller, ports } = setup();

    await controller.handle(event('preview.open', 's1', { url: 'https://example.com' }));
    await controller.handle(event('preview.open', 's1', { url: './report.md', label: 'Report' }));

    expect(ports.resolvePreviewTarget).toHaveBeenNthCalledWith(1, 's1', 'https://example.com');
    expect(ports.resolvePreviewTarget).toHaveBeenNthCalledWith(2, 's1', './report.md');
    expect(actions).toEqual([
      { type: 'preview.open', sessionId: 's1', target: resolvedUrl, focus: true },
      {
        type: 'preview.open',
        sessionId: 's1',
        target: resolvedFile,
        label: 'Report',
        focus: true,
      },
    ]);
  });

  it('stores a background preview without focus and never focuses a stale completion', async () => {
    const resolver = deferred<typeof resolvedUrl>();
    const first = setup({ resolvePreviewTarget: vi.fn(() => resolver.promise) });
    first.setActiveSessionId('s2');

    const pending = first.controller.handle(
      event('preview.open', 's1', { url: 'https://example.com' })
    );
    resolver.resolve(resolvedUrl);
    await pending;

    expect(first.actions).toEqual([
      { type: 'preview.open', sessionId: 's1', target: resolvedUrl, focus: false },
    ]);

    const staleResolver = deferred<typeof resolvedUrl>();
    const second = setup({ resolvePreviewTarget: vi.fn(() => staleResolver.promise) });
    const stalePending = second.controller.handle(
      event('preview.open', 's1', { url: 'https://example.com' })
    );
    second.setActiveSessionId('s2');
    staleResolver.resolve(resolvedUrl);
    await stalePending;

    expect(second.actions[0]).toMatchObject({ sessionId: 's1', focus: false });
  });

  it('drops an older target that resolves after the newest preview intent', async () => {
    const oldResolver = deferred<typeof resolvedFile>();
    const newResolver = deferred<typeof resolvedUrl>();
    const { actions, controller } = setup({
      resolvePreviewTarget: vi.fn((_sessionId, target) =>
        target.startsWith('.') ? oldResolver.promise : newResolver.promise
      ),
    });

    const oldOpen = controller.openPreview('s1', './old.md', { focus: true });
    const newOpen = controller.openPreview('s1', 'https://example.com', { focus: true });
    newResolver.resolve(resolvedUrl);
    await newOpen;
    oldResolver.resolve(resolvedFile);
    await oldOpen;

    expect(actions).toEqual([
      { type: 'preview.open', sessionId: 's1', target: resolvedUrl, focus: true },
    ]);
  });

  it('drops an older label for the same target when it resolves last', async () => {
    const oldResolver = deferred<typeof resolvedUrl>();
    const newResolver = deferred<typeof resolvedUrl>();
    const { actions, controller } = setup({
      resolvePreviewTarget: vi
        .fn()
        .mockImplementationOnce(() => oldResolver.promise)
        .mockImplementationOnce(() => newResolver.promise),
    });

    const oldOpen = controller.handle(
      event('preview.open', 's1', { url: 'https://example.com', label: 'Old label' })
    );
    const newOpen = controller.handle(
      event('preview.open', 's1', { url: 'https://example.com', label: 'New label' })
    );
    newResolver.resolve(resolvedUrl);
    await newOpen;
    oldResolver.resolve(resolvedUrl);
    await oldOpen;

    expect(actions).toEqual([
      {
        type: 'preview.open',
        sessionId: 's1',
        target: resolvedUrl,
        label: 'New label',
        focus: true,
      },
    ]);
  });

  it('drops a stale resolver rejection after a newer preview succeeds', async () => {
    const oldResolver = deferred<typeof resolvedFile>();
    const newResolver = deferred<typeof resolvedUrl>();
    const { actions, controller, ports } = setup({
      resolvePreviewTarget: vi.fn((_sessionId, target) =>
        target.startsWith('.') ? oldResolver.promise : newResolver.promise
      ),
    });

    const oldOpen = controller.openPreview('s1', './old.md', { focus: true });
    const newOpen = controller.openPreview('s1', 'https://example.com', { focus: true });
    newResolver.resolve(resolvedUrl);
    await newOpen;
    oldResolver.reject(new Error('stale failure'));
    await oldOpen;

    expect(actions).toHaveLength(1);
    expect(ports.report).not.toHaveBeenCalled();
  });

  it('keeps only the newest background preview intent and never marks it focused', async () => {
    const oldResolver = deferred<typeof resolvedFile>();
    const newResolver = deferred<typeof resolvedUrl>();
    const setupResult = setup({
      resolvePreviewTarget: vi.fn((_sessionId, target) =>
        target.startsWith('.') ? oldResolver.promise : newResolver.promise
      ),
    });
    setupResult.setActiveSessionId('visible');

    const oldOpen = setupResult.controller.openPreview('background', './old.md', { focus: true });
    const newOpen = setupResult.controller.openPreview('background', 'https://example.com', {
      focus: true,
    });
    newResolver.resolve(resolvedUrl);
    await newOpen;
    oldResolver.resolve(resolvedFile);
    await oldOpen;

    expect(setupResult.actions).toEqual([
      {
        type: 'preview.open',
        sessionId: 'background',
        target: resolvedUrl,
        focus: false,
      },
    ]);
  });

  it('tracks newest preview intent independently for each session', async () => {
    const firstResolver = deferred<typeof resolvedFile>();
    const secondResolver = deferred<typeof resolvedUrl>();
    const { actions, controller } = setup({
      resolvePreviewTarget: vi.fn((sessionId) =>
        sessionId === 's1' ? firstResolver.promise : secondResolver.promise
      ),
    });

    const firstOpen = controller.openPreview('s1', './report.md', { focus: true });
    const secondOpen = controller.openPreview('s2', 'https://example.com', { focus: true });
    secondResolver.resolve(resolvedUrl);
    await secondOpen;
    firstResolver.resolve(resolvedFile);
    await firstOpen;

    expect(actions).toEqual([
      { type: 'preview.open', sessionId: 's2', target: resolvedUrl, focus: false },
      { type: 'preview.open', sessionId: 's1', target: resolvedFile, focus: true },
    ]);
  });

  it('reports a scoped resolver error without fabricating a tab', async () => {
    const { actions, controller, ports } = setup({
      resolvePreviewTarget: vi.fn(async () => {
        throw new Error('outside workspace');
      }),
    });

    await controller.handle(event('preview.open', 's1', { url: '../secret.txt' }));

    expect(actions).toEqual([]);
    expect(ports.report).toHaveBeenCalledWith(
      expect.stringMatching(/s1.*preview.*outside workspace/i)
    );
  });

  it('focuses valid pane.reveal only for the active session', async () => {
    const { actions, controller } = setup();

    await controller.handle(event('pane.reveal', 's1', { pane: 'terminal' }));
    await controller.handle(event('pane.reveal', 's2', { pane: 'review' }));
    await controller.handle(event('pane.reveal', 's1', { pane: 'settings' }));

    expect(actions).toEqual([
      { type: 'pane.reveal', sessionId: 's1', pane: 'terminal', focus: true },
      { type: 'pane.reveal', sessionId: 's2', pane: 'review', focus: false },
    ]);
  });

  it('routes one valid durable reaction directly to chat projection even in background', async () => {
    const { actions, controller, ports } = setup();
    const reaction = event('message.reaction', 's2', {
      row_id: 42,
      role: 'user',
      reactions: [{ emoji: '👍', author: 'agent', at: 1_786_407_600 }],
    });

    await controller.handle(reaction);

    expect(ports.applyReaction).toHaveBeenCalledOnce();
    expect(ports.applyReaction).toHaveBeenCalledWith(reaction);
    expect(actions).toEqual([]);
  });

  it.each([
    { row_id: 0, role: 'user', reactions: [] },
    { row_id: 1.5, role: 'user', reactions: [] },
    { row_id: '42', role: 'user', reactions: [] },
    { row_id: 42, role: 'user', reactions: {} },
    { row_id: 42, role: 'user', reactions: [{ emoji: '', author: 'agent', at: 1 }] },
    { row_id: 42, role: 'user', reactions: [{ emoji: '👍', author: 'bot', at: 1 }] },
    { row_id: 42, role: 'user', reactions: [{ emoji: '👍', author: 'agent', at: Infinity }] },
  ])('rejects a malformed reaction payload %#', async (payload) => {
    const { controller, ports } = setup();

    await controller.handle(event('message.reaction', 's1', payload));

    expect(ports.applyReaction).not.toHaveBeenCalled();
  });

  it('dispatches valid Agent terminal chunks and UI-only close events', async () => {
    const { actions, controller } = setup();

    await controller.handle(
      event('agent.terminal.output', 's1', { process_id: 'proc-1', chunk: 'hello' })
    );
    await controller.handle(event('terminal.close', 's1', { process_id: 'proc-1' }));
    await controller.handle(
      event('agent.terminal.output', 's1', { process_id: '', chunk: 'ignored' })
    );

    expect(actions).toEqual([
      {
        type: 'agent.terminal.output',
        sessionId: 's1',
        processId: 'proc-1',
        chunk: 'hello',
      },
      { type: 'terminal.close', sessionId: 's1', processId: 'proc-1' },
    ]);
  });

  it('strictly rejects malformed preview, pane, and terminal event payloads', async () => {
    const { actions, controller, ports } = setup();
    const malformed = [
      event('preview.open', 's1', { url: '   ' }),
      event('preview.open', 's1', { url: 'https://example.com', label: 7 }),
      event('preview.open', undefined, { url: 'https://example.com' }),
      event('pane.reveal', 's1', { pane: null }),
      event('agent.terminal.output', 's1', { process_id: 'proc', chunk: 7 }),
      event('terminal.close', 's1', { process_id: [] }),
    ];

    for (const candidate of malformed) await controller.handle(candidate);

    expect(ports.resolvePreviewTarget).not.toHaveBeenCalled();
    expect(actions).toEqual([]);
  });
});

describe('OriaCoreDesktopSurfaceController lifecycle', () => {
  it('releaseSession expires pending work and prevents the released session from reviving', async () => {
    const preview = deferred<typeof previewResult | null>();
    const resolver = deferred<typeof resolvedUrl>();
    const { actions, controller, ports } = setup({
      readPreview: vi.fn(() => preview.promise),
      resolvePreviewTarget: vi.fn(() => resolver.promise),
    });

    const pendingRead = controller.handle(request('preview.read.request', 's1', 'r1'));
    const pendingOpen = controller.openPreview('s1', 'https://example.com', { focus: true });
    controller.releaseSession('s1');
    preview.resolve(previewResult);
    resolver.resolve(resolvedUrl);
    await Promise.all([pendingRead, pendingOpen]);
    await controller.handle(request('terminal.read.request', 's1', 'after-release'));

    expect(ports.respond).not.toHaveBeenCalled();
    expect(actions).toEqual([]);
  });

  it('releaseSession leaves other sessions operational', async () => {
    const { controller, ports } = setup();

    controller.releaseSession('s1');
    await controller.handle(request('terminal.read.request', 's2', 'r1'));

    expect(ports.respond).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: 's2', requestId: 'r1' })
    );
  });

  it('dispose prevents all pending results and later events from producing side effects', async () => {
    const windowRead = deferred<typeof windowResult | null>();
    const resolver = deferred<typeof resolvedUrl>();
    const { actions, controller, ports } = setup({
      readWindowBelow: vi.fn(() => windowRead.promise),
      resolvePreviewTarget: vi.fn(() => resolver.promise),
    });

    const pending = controller.handle(request('window.read.request', 's1', 'r1'));
    const pendingOpen = controller.openPreview('s1', 'https://example.com', { focus: true });
    controller.dispose();
    windowRead.resolve(windowResult);
    resolver.resolve(resolvedUrl);
    await Promise.all([pending, pendingOpen]);
    await controller.handle(event('pane.reveal', 's1', { pane: 'terminal' }));
    await controller.handle(
      event('message.reaction', 's1', {
        row_id: 42,
        role: 'user',
        reactions: [{ emoji: '👍', author: 'agent', at: 1 }],
      })
    );

    expect(ports.respond).not.toHaveBeenCalled();
    expect(ports.applyReaction).not.toHaveBeenCalled();
    expect(actions).toEqual([]);
  });
});

describe('OriaCoreDesktopSurfaceController non-project preview degrade', () => {
  it('recognizes http(s) preview targets and not-a-project errors', () => {
    expect(isOriaCoreHttpPreviewTarget('https://example.com/a')).toBe(true);
    expect(isOriaCoreHttpPreviewTarget('http://localhost:3000')).toBe(true);
    expect(isOriaCoreHttpPreviewTarget('./report.md')).toBe(false);
    expect(isOriaCoreHttpPreviewTarget('javascript:alert(1)')).toBe(false);
    expect(
      isOriaCoreNotProjectWorkspaceError(
        new Error('Oria Core session 20261103_120003_fba93d is not a project workspace')
      )
    ).toBe(true);
    expect(isOriaCoreNotProjectWorkspaceError(new Error('outside workspace'))).toBe(false);
  });

  it('rethrows an explicit workspace error and allows a subsequent file preview to succeed', async () => {
    const resolvePreviewTarget = vi
      .fn()
      .mockRejectedValueOnce(
        new Error('Oria Core session s-projectless is not a project workspace')
      )
      .mockResolvedValueOnce(resolvedFile);
    const report = vi.fn();
    const { actions, controller } = setup({ resolvePreviewTarget, report });

    await expect(
      controller.openPreview('s-projectless', './report.md', { focus: true })
    ).rejects.toThrow(/preview.*project workspace/i);
    await controller.openPreview('s-projectless', './other.md', { focus: true });

    expect(resolvePreviewTarget).toHaveBeenCalledTimes(2);
    expect(report).toHaveBeenCalledOnce();
    expect(actions).toEqual([
      { type: 'preview.open', sessionId: 's-projectless', target: resolvedFile, focus: false },
    ]);
  });

  it('still resolves http(s) after a silent non-project file failure', async () => {
    const resolvePreviewTarget = vi
      .fn()
      .mockRejectedValueOnce(new Error('Oria Core session s1 is not a project workspace'))
      .mockResolvedValueOnce(resolvedUrl);
    const report = vi.fn();
    const { actions, controller } = setup({ resolvePreviewTarget, report });

    await controller.openPreview('s1', './report.md', { focus: true, silent: true });
    await controller.openPreview('s1', 'https://example.com', { focus: true });

    expect(resolvePreviewTarget).toHaveBeenCalledTimes(2);
    expect(report).not.toHaveBeenCalled();
    expect(actions).toEqual([
      {
        type: 'preview.open',
        sessionId: 's1',
        target: resolvedUrl,
        focus: true,
      },
    ]);
  });

  it('rejects an explicit missing target without blacklisting later files', async () => {
    const resolvePreviewTarget = vi
      .fn()
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(resolvedFile);
    const report = vi.fn();
    const { controller, actions } = setup({ resolvePreviewTarget, report });

    await expect(controller.openPreview('s-null', './a.md', { focus: true })).rejects.toThrow(
      /preview.*a\.md.*(available|exist|access)/i
    );
    await controller.openPreview('s-null', './b.md', { focus: true });

    expect(resolvePreviewTarget).toHaveBeenCalledTimes(2);
    expect(actions).toHaveLength(1);
  });

  it('handles automatic null and missing-file failures silently and retries the same target', async () => {
    const resolvePreviewTarget = vi
      .fn()
      .mockResolvedValueOnce(null)
      .mockRejectedValueOnce(new Error('ENOENT: file not found'))
      .mockResolvedValueOnce(resolvedFile);
    const { controller, actions, ports } = setup({ resolvePreviewTarget });
    await controller.openPreview('s1', './report.md', { focus: false, silent: true });
    await controller.openPreview('s1', './report.md', { focus: false, silent: true });
    await controller.openPreview('s1', './report.md', { focus: true });
    expect(ports.report).not.toHaveBeenCalled();
    expect(actions).toEqual([
      { type: 'preview.open', sessionId: 's1', target: resolvedFile, focus: true },
    ]);
  });

  it('dispatches preview.close for both targeted URLs and active-tab dismissal', async () => {
    const { controller, actions } = setup();

    await controller.handle({
      type: 'preview.close',
      session_id: 's1',
      payload: { url: 'https://example.com' },
    });
    await controller.handle({
      type: 'preview.close',
      session_id: 's1',
      payload: { url: '' },
    });
    await controller.handle({
      type: 'preview.close',
      session_id: 's1',
      payload: { url: 'https://example.com', unexpected: true },
    });

    expect(actions).toEqual([
      { type: 'preview.close', sessionId: 's1', tabId: 'url:https://example.com' },
      { type: 'preview.close', sessionId: 's1' },
    ]);
  });
});
