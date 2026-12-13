import { beforeEach, describe, expect, it, vi } from 'vitest';

type IpcHandler = (event: unknown, ...args: unknown[]) => unknown;

const harness = vi.hoisted(() => ({
  handlers: new Map<string, IpcHandler>(),
  windows: [] as Array<{
    isDestroyed: () => boolean;
    webContents: { id: number; isDestroyed: () => boolean; send: ReturnType<typeof vi.fn> };
  }>,
  windowTypes: new Map<number, 'main' | 'thread' | 'quick'>(),
}));

vi.mock('electron', () => ({
  ipcMain: {
    handle: vi.fn((channel: string, handler: IpcHandler) => {
      if (harness.handlers.has(channel)) {
        throw new Error(`Attempted to register a second handler for '${channel}'`);
      }
      harness.handlers.set(channel, handler);
    }),
  },
  BrowserWindow: {
    getAllWindows: vi.fn(() => harness.windows),
  },
}));

vi.mock('@electron/modules/window-registry/service', () => ({
  windowRegistryService: {
    getByWebContentsId: vi.fn((id: number) => {
      const type = harness.windowTypes.get(id);
      return type ? { type } : undefined;
    }),
  },
}));

const mainEvent = { sender: { id: 1, isDestroyed: () => false } };

function unsafeSnapshot(revision = 3) {
  return {
    epoch: '11111111-1111-4111-8111-111111111111',
    revision,
    entries: [
      {
        entryId: '22222222-2222-4222-8222-222222222222',
        pluginId: 'fixture-plugin',
        kind: 'mcp',
        status: 'ready',
        requiredComponents: ['node-runtime'],
        accountState: 'not-required',
        toolCount: 2,
        command: '/private/plugin/bin/server',
        args: ['--token', 'fixture-token'],
        cwd: '/private/plugin',
        env: { API_TOKEN: 'fixture-token' },
        headers: { Authorization: 'Bearer fixture-token' },
        path: '/private/plugin/.mcp.json',
        digest: 'fixture-digest',
        credentialRef: '33333333-3333-4333-8333-333333333333',
        accountId: 'account-secret',
        client: { secret: true },
        transport: { secret: true },
        audit: { body: 'raw audit body' },
        error: 'Bearer fixture-token at /private/plugin',
      },
    ],
    command: 'top-level-secret',
  };
}

describe('connector snapshot IPC boundary', () => {
  beforeEach(() => {
    harness.windowTypes = new Map([
      [1, 'main'],
      [2, 'thread'],
      [3, 'quick'],
    ]);
    harness.windows = [
      {
        isDestroyed: () => false,
        webContents: { id: 1, isDestroyed: () => false, send: vi.fn() },
      },
      {
        isDestroyed: () => false,
        webContents: { id: 2, isDestroyed: () => false, send: vi.fn() },
      },
    ];
    vi.clearAllMocks();
  });

  it('exposes install preview, pruning and registry loading through preload', async () => {
    const { registerConnectorIpc } = await import('@electron/modules/connectors/ipc');
    const { createConnectorsApi } = await import('@electron/preload-api/connectors');
    registerConnectorIpc({ getSnapshot: () => undefined, subscribe: () => () => undefined });
    const invoke = (channel: string, ...args: unknown[]) =>
      harness.handlers.get(channel)!(mainEvent, ...args);
    const api = createConnectorsApi({ invoke } as never);

    const preview = await api.previewInstall({
      id: 'ipc-fixture',
      transport: 'stdio',
      command: 'fixture',
      env: { ACCESS_TOKEN: 'fixture-secret' },
    });
    expect(preview.requiredEnvKeys).toEqual(['ACCESS_TOKEN']);
    expect(JSON.stringify(preview)).not.toContain('fixture-secret');

    try {
      await expect(
        api.setDisabledTools('ipc-fixture', ['write', 'read', 'write'])
      ).resolves.toEqual(['read', 'write']);
      await expect(api.getDisabledTools('ipc-fixture')).resolves.toEqual(['read', 'write']);
    } finally {
      await api.setDisabledTools('ipc-fixture', []);
    }

    await expect(
      api.loadRegistrySources([
        {
          kind: 'inline',
          label: 'curated',
          json: JSON.stringify({
            schemaVersion: 1,
            connectors: [
              { id: 'ipc-fixture', name: 'Fixture', transport: 'stdio', command: 'fixture' },
            ],
          }),
        },
      ])
    ).resolves.toMatchObject({
      connectors: [{ id: 'ipc-fixture', source: 'curated' }],
      errors: [],
    });
  });

  it('guards pruning writes and registry loading from auxiliary windows and subframes', async () => {
    const { registerConnectorIpc } = await import('@electron/modules/connectors/ipc');
    registerConnectorIpc({ getSnapshot: () => undefined, subscribe: () => () => undefined });
    for (const event of [
      { sender: { id: 2 } },
      { sender: { id: 1, mainFrame: {} }, senderFrame: {} },
    ]) {
      await expect(
        harness.handlers.get('connector:set-disabled-tools')!(event, 'ipc-fixture', [])
      ).rejects.toThrow('Main window access required.');
      await expect(
        harness.handlers.get('connector:load-registry-sources')!(event, [])
      ).rejects.toThrow('Main window access required.');
      await expect(
        harness.handlers.get('connector:discover-local-sources')!(event, ['codex'])
      ).rejects.toThrow('Main window access required.');
      await expect(harness.handlers.get('connector:check-codex-apps')!(event)).rejects.toThrow(
        'Main window access required.'
      );
    }
  });

  it('rejects discovery paths and unknown sources before opening application files', async () => {
    const { registerConnectorIpc } = await import('@electron/modules/connectors/ipc');
    registerConnectorIpc({ getSnapshot: () => undefined, subscribe: () => () => undefined });
    for (const input of [
      [],
      ['../private'],
      ['codex', 'external'],
      { path: '/etc' },
      Array(8).fill('codex'),
    ]) {
      await expect(
        harness.handlers.get('connector:discover-local-sources')!(mainEvent, input)
      ).rejects.toThrow('Invalid connector source selection.');
    }
  });

  it('returns the safe bootstrap envelope before broker configuration without touching app paths', async () => {
    const { BOOTSTRAP_CONNECTOR_SNAPSHOT } = await import('@electron/shared/connector-snapshot');
    const { registerConnectorIpc } = await import('@electron/modules/connectors/ipc');
    registerConnectorIpc({
      getSnapshot: () => BOOTSTRAP_CONNECTOR_SNAPSHOT,
      subscribe: () => () => undefined,
    });

    await expect(harness.handlers.get('connector:get-snapshot')?.(mainEvent)).resolves.toEqual({
      epoch: 'bootstrap',
      revision: 0,
      entries: [],
    });
  });

  it.each([
    [{ sender: { id: 2, isDestroyed: () => false } }, 'thread'],
    [{ sender: { id: 3, isDestroyed: () => false } }, 'quick'],
    [{ sender: { id: 1, isDestroyed: () => true } }, 'destroyed main'],
    [{}, 'missing sender'],
  ])('rejects %s callers', async (event) => {
    const { registerConnectorIpc } = await import('@electron/modules/connectors/ipc');
    registerConnectorIpc({
      getSnapshot: () => unsafeSnapshot() as never,
      subscribe: () => () => undefined,
    });

    await expect(harness.handlers.get('connector:get-snapshot')?.(event)).rejects.toThrow(
      'Main window access required.'
    );
  });

  it('rejects request arguments and malformed envelopes', async () => {
    const { registerConnectorIpc } = await import('@electron/modules/connectors/ipc');
    registerConnectorIpc({
      getSnapshot: () => ({ epoch: 'bad', revision: -1, entries: 'bad' }) as never,
      subscribe: () => () => undefined,
    });

    await expect(
      harness.handlers.get('connector:get-snapshot')?.(mainEvent, { injected: true })
    ).rejects.toThrow('Invalid connector snapshot request.');
    await expect(harness.handlers.get('connector:get-snapshot')?.(mainEvent)).rejects.toThrow(
      'Connector snapshot is unavailable.'
    );
  });

  it('allowlists the public DTO and publishes monotonic snapshots only to live main windows', async () => {
    let notify: ((snapshot: unknown) => void) | undefined;
    const { registerConnectorIpc } = await import('@electron/modules/connectors/ipc');
    registerConnectorIpc({
      getSnapshot: () => unsafeSnapshot() as never,
      subscribe: (listener) => {
        notify = listener;
        return () => undefined;
      },
    });

    const fetched = await harness.handlers.get('connector:get-snapshot')?.(mainEvent);
    expect(fetched).toEqual({
      epoch: '11111111-1111-4111-8111-111111111111',
      revision: 3,
      entries: [
        {
          entryId: '22222222-2222-4222-8222-222222222222',
          pluginId: 'fixture-plugin',
          kind: 'mcp',
          status: 'ready',
          requiredComponents: ['node-runtime'],
          accountState: 'not-required',
          toolCount: 2,
        },
      ],
    });
    expect(JSON.stringify(fetched)).not.toMatch(
      /command|args|cwd|env|header|path|digest|token|credentialRef|accountId|client|transport|audit|raw error|private/i
    );

    notify?.(unsafeSnapshot(4));
    notify?.(unsafeSnapshot(3));
    notify?.({
      ...unsafeSnapshot(5),
      entries: [{ ...unsafeSnapshot().entries[0], status: 'bogus' }],
    });

    const mainSend = harness.windows[0]!.webContents.send;
    const threadSend = harness.windows[1]!.webContents.send;
    expect(mainSend).toHaveBeenCalledTimes(1);
    expect(mainSend).toHaveBeenCalledWith(
      'connector:snapshot-changed',
      expect.objectContaining({ revision: 4 })
    );
    expect(threadSend).not.toHaveBeenCalled();
    expect(JSON.stringify(mainSend.mock.calls)).not.toMatch(/fixture-token|\/private\/|audit body/);
  });

  it('switches source atomically without duplicate Electron handlers or leaked subscriptions', async () => {
    let oldNotify: ((snapshot: unknown) => void) | undefined;
    let nextNotify: ((snapshot: unknown) => void) | undefined;
    const disposeOld = vi.fn();
    const disposeNext = vi.fn();
    const { registerConnectorIpc } = await import('@electron/modules/connectors/ipc');

    registerConnectorIpc({
      getSnapshot: () => unsafeSnapshot(10),
      subscribe: (listener) => {
        oldNotify = listener;
        return disposeOld;
      },
    });
    expect(() =>
      registerConnectorIpc({
        getSnapshot: () => unsafeSnapshot(20),
        subscribe: (listener) => {
          nextNotify = listener;
          return disposeNext;
        },
      })
    ).not.toThrow();

    expect(disposeOld).toHaveBeenCalledOnce();
    await expect(harness.handlers.get('connector:get-snapshot')?.(mainEvent)).resolves.toEqual(
      expect.objectContaining({ revision: 20 })
    );

    const mainSend = harness.windows[0]!.webContents.send;
    oldNotify?.(unsafeSnapshot(21));
    expect(mainSend).not.toHaveBeenCalled();
    nextNotify?.(unsafeSnapshot(21));
    expect(mainSend).toHaveBeenCalledOnce();
    expect(mainSend).toHaveBeenCalledWith(
      'connector:snapshot-changed',
      expect.objectContaining({ revision: 21 })
    );

    expect(() =>
      registerConnectorIpc({
        getSnapshot: () => unsafeSnapshot(30),
        subscribe: () => {
          throw new Error('subscription failed');
        },
      })
    ).toThrow('subscription failed');
    expect(disposeNext).not.toHaveBeenCalled();
    await expect(harness.handlers.get('connector:get-snapshot')?.(mainEvent)).resolves.toEqual(
      expect.objectContaining({ revision: 21 })
    );
    nextNotify?.(unsafeSnapshot(22));
    expect(mainSend).toHaveBeenCalledTimes(2);
  });

  it('keeps fetch and events on the last accepted truth when a replacement source regresses', async () => {
    let firstNotify: ((snapshot: unknown) => void) | undefined;
    let nextNotify: ((snapshot: unknown) => void) | undefined;
    const disposeFirst = vi.fn();
    const nextGetSnapshot = vi.fn(() => unsafeSnapshot(95));
    const { registerConnectorIpc } = await import('@electron/modules/connectors/ipc');
    registerConnectorIpc({
      getSnapshot: () => unsafeSnapshot(100),
      subscribe: (listener) => {
        firstNotify = listener;
        return disposeFirst;
      },
    });

    const mainSend = harness.windows[0]!.webContents.send;
    firstNotify?.(unsafeSnapshot(100));
    expect(mainSend).toHaveBeenCalledTimes(1);

    registerConnectorIpc({
      getSnapshot: nextGetSnapshot,
      subscribe: (listener) => {
        nextNotify = listener;
        listener(unsafeSnapshot(95));
        return () => undefined;
      },
    });

    expect(disposeFirst).toHaveBeenCalledOnce();
    expect(mainSend).toHaveBeenCalledTimes(1);
    await expect(harness.handlers.get('connector:get-snapshot')?.(mainEvent)).resolves.toEqual(
      expect.objectContaining({
        epoch: '11111111-1111-4111-8111-111111111111',
        revision: 100,
      })
    );
    expect(nextGetSnapshot).toHaveBeenCalledOnce();
    nextNotify?.(unsafeSnapshot(99));
    expect(mainSend).toHaveBeenCalledTimes(1);
    nextNotify?.(unsafeSnapshot(101));
    expect(mainSend).toHaveBeenCalledTimes(2);
    expect(mainSend.mock.calls.at(-1)?.[1]).toEqual(expect.objectContaining({ revision: 101 }));
  });

  it('reduces every buffered synchronous event in order without last-write rollback', async () => {
    let firstNotify: ((snapshot: unknown) => void) | undefined;
    const { registerConnectorIpc } = await import('@electron/modules/connectors/ipc');
    registerConnectorIpc({
      getSnapshot: () => unsafeSnapshot(200),
      subscribe: (listener) => {
        firstNotify = listener;
        return () => undefined;
      },
    });
    const mainSend = harness.windows[0]!.webContents.send;
    firstNotify?.(unsafeSnapshot(200));
    mainSend.mockClear();

    registerConnectorIpc({
      getSnapshot: () => unsafeSnapshot(205),
      subscribe: (listener) => {
        listener({ ...unsafeSnapshot(204), entries: 'malformed' });
        listener(unsafeSnapshot(206));
        listener(unsafeSnapshot(205));
        listener({
          ...unsafeSnapshot(999),
          epoch: '44444444-4444-4444-8444-444444444444',
        });
        listener({ epoch: 'bootstrap', revision: 0, entries: [] });
        listener(unsafeSnapshot(207));
        listener(unsafeSnapshot(206));
        return () => undefined;
      },
    });

    expect(mainSend.mock.calls.map((call) => (call[1] as { revision: number }).revision)).toEqual([
      206, 207,
    ]);
    await expect(harness.handlers.get('connector:get-snapshot')?.(mainEvent)).resolves.toEqual(
      expect.objectContaining({
        epoch: '11111111-1111-4111-8111-111111111111',
        revision: 207,
      })
    );
  });

  it('retires a failed subscribing publisher so retained callbacks cannot keep buffering', async () => {
    let currentNotify: ((snapshot: unknown) => void) | undefined;
    let failedNotify: ((snapshot: unknown) => void) | undefined;
    let secondFailedNotify: ((snapshot: unknown) => void) | undefined;
    const disposeCurrent = vi.fn();
    const { registerConnectorIpc } = await import('@electron/modules/connectors/ipc');
    registerConnectorIpc({
      getSnapshot: () => unsafeSnapshot(300),
      subscribe: (listener) => {
        currentNotify = listener;
        return disposeCurrent;
      },
    });
    const mainSend = harness.windows[0]!.webContents.send;
    currentNotify?.(unsafeSnapshot(300));
    mainSend.mockClear();

    expect(() =>
      registerConnectorIpc({
        getSnapshot: () => unsafeSnapshot(301),
        subscribe: (listener) => {
          failedNotify = listener;
          listener(unsafeSnapshot(301));
          throw new Error('first subscribe failed');
        },
      })
    ).toThrow('first subscribe failed');
    expect(() =>
      registerConnectorIpc({
        getSnapshot: () => unsafeSnapshot(302),
        subscribe: (listener) => {
          secondFailedNotify = listener;
          listener(unsafeSnapshot(302));
          throw new Error('second subscribe failed');
        },
      })
    ).toThrow('second subscribe failed');

    expect(mainSend).not.toHaveBeenCalled();
    expect(disposeCurrent).not.toHaveBeenCalled();
    await expect(harness.handlers.get('connector:get-snapshot')?.(mainEvent)).resolves.toEqual(
      expect.objectContaining({ revision: 300 })
    );

    const probes = [unsafeSnapshot(998), unsafeSnapshot(999)];
    const originalPush = Array.prototype.push;
    let retainedBufferWrites = 0;
    Array.prototype.push = function (...items: unknown[]) {
      retainedBufferWrites += items.filter((item) => probes.includes(item as never)).length;
      return originalPush.apply(this, items as never);
    };
    try {
      failedNotify?.(probes[0]);
      secondFailedNotify?.(probes[1]);
    } finally {
      Array.prototype.push = originalPush;
    }
    expect(retainedBufferWrites).toBe(0);
    expect(mainSend).not.toHaveBeenCalled();

    registerConnectorIpc({
      getSnapshot: () => unsafeSnapshot(303),
      subscribe: (listener) => {
        listener(unsafeSnapshot(303));
        return () => undefined;
      },
    });
    expect(disposeCurrent).toHaveBeenCalledOnce();
    expect(mainSend.mock.calls.map((call) => (call[1] as { revision: number }).revision)).toEqual([
      303,
    ]);
    failedNotify?.(unsafeSnapshot(1_000));
    secondFailedNotify?.(unsafeSnapshot(1_001));
    expect(mainSend).toHaveBeenCalledTimes(1);
  });

  it('exposes exactly the safe preload methods and rejects malformed renderer events', async () => {
    const listeners = new Map<string, (...args: unknown[]) => void>();
    const removeListener = vi.fn();
    const ipcRenderer = {
      invoke: vi.fn(async () => unsafeSnapshot()),
      on: vi.fn((channel: string, listener: (...args: unknown[]) => void) => {
        listeners.set(channel, listener);
      }),
      removeListener,
    };
    const { createConnectorsApi } = await import('@electron/preload-api/connectors');
    const api = createConnectorsApi(ipcRenderer as never);

    expect(Object.keys(api).sort()).toEqual([
      'cancelMcpOAuthFlow',
      'checkCodexApps',
      'discoverLocalSources',
      'getDisabledTools',
      'getHookAudit',
      'getSnapshot',
      'grantHookConsent',
      'loadRegistrySources',
      'onSnapshotChanged',
      'previewInstall',
      'revokeHookConsent',
      'setDisabledTools',
    ]);
    await expect(api.getSnapshot()).resolves.toEqual(
      expect.objectContaining({ revision: 3, entries: [expect.objectContaining({ toolCount: 2 })] })
    );
    const callback = vi.fn();
    const unsubscribe = api.onSnapshotChanged(callback);
    const listener = listeners.get('connector:snapshot-changed');
    listener?.({}, { ...unsafeSnapshot(4), entries: 'malformed' });
    listener?.({}, unsafeSnapshot(4));
    expect(callback).toHaveBeenCalledTimes(1);
    expect(callback).toHaveBeenCalledWith(expect.objectContaining({ revision: 4 }));
    unsubscribe();
    expect(removeListener).toHaveBeenCalledWith('connector:snapshot-changed', listener);
  });

  it('rejects Ready MCP snapshots without typed tool discovery count at IPC and preload boundaries', async () => {
    const invalidReady = {
      ...unsafeSnapshot(500),
      entries: [{ ...unsafeSnapshot().entries[0], toolCount: undefined }],
    };
    const { registerConnectorIpc } = await import('@electron/modules/connectors/ipc');
    registerConnectorIpc({
      getSnapshot: () => invalidReady,
      subscribe: () => () => undefined,
    });
    await expect(harness.handlers.get('connector:get-snapshot')?.(mainEvent)).rejects.toThrow(
      'Connector snapshot is unavailable.'
    );

    const listeners = new Map<string, (...args: unknown[]) => void>();
    const ipcRenderer = {
      invoke: vi.fn(async () => invalidReady),
      on: vi.fn((channel: string, listener: (...args: unknown[]) => void) => {
        listeners.set(channel, listener);
      }),
      removeListener: vi.fn(),
    };
    const { createConnectorsApi } = await import('@electron/preload-api/connectors');
    const api = createConnectorsApi(ipcRenderer as never);
    await expect(api.getSnapshot()).rejects.toThrow('tool count');
    const callback = vi.fn();
    api.onSnapshotChanged(callback);
    listeners.get('connector:snapshot-changed')?.({}, invalidReady);
    expect(callback).not.toHaveBeenCalled();
  });

  it('authorizes exact Hook consent/audit requests and redacts malformed main/preload responses', async () => {
    const entryId = '22222222-2222-4222-8222-222222222222';
    const correlationId = '33333333-3333-4333-8333-333333333333';
    const cursor = '44444444-4444-4444-8444-444444444444';
    const grantHookConsent = vi.fn(async () => ({
      granted: true,
      scopes: ['connector.status.read', 'ui.notice.write'],
    }));
    const revokeHookConsent = vi.fn(async () => ({ revoked: true }));
    const getHookAudit = vi.fn(() => ({
      records: [
        {
          sequence: 1,
          cursor,
          correlationId,
          timestamp: '2026-07-31T00:00:00.000Z',
          stage: 'result',
          durationMs: 4,
          decision: 'allowed',
          result: 'dispatched',
        },
      ],
    }));
    const { registerConnectorIpc } = await import('@electron/modules/connectors/ipc');
    registerConnectorIpc({
      getSnapshot: () => unsafeSnapshot(600),
      subscribe: () => () => undefined,
      grantHookConsent,
      revokeHookConsent,
      getHookAudit,
    });

    await expect(
      harness.handlers.get('connector:grant-hook-consent')?.(mainEvent, {
        entryId,
        hookId: 'status-note',
      })
    ).resolves.toEqual({
      granted: true,
      scopes: ['connector.status.read', 'ui.notice.write'],
    });
    await expect(
      harness.handlers.get('connector:revoke-hook-consent')?.(mainEvent, {
        entryId,
        hookId: 'status-note',
      })
    ).resolves.toEqual({ revoked: true });
    const audit = await harness.handlers.get('connector:get-hook-audit')?.(mainEvent, {
      limit: 10,
    });
    expect(JSON.stringify(audit)).not.toMatch(/command|token|account|private|secret/i);
    expect(getHookAudit).toHaveBeenCalledWith({ limit: 10 });

    for (const channel of [
      'connector:grant-hook-consent',
      'connector:revoke-hook-consent',
      'connector:get-hook-audit',
    ]) {
      await expect(
        harness.handlers.get(channel)?.(
          { sender: { id: 2, isDestroyed: () => false } },
          channel === 'connector:get-hook-audit'
            ? { limit: 10 }
            : { entryId, hookId: 'status-note' }
        )
      ).rejects.toThrow('Main window access required.');
    }
    await expect(
      harness.handlers.get('connector:grant-hook-consent')?.(mainEvent, {
        entryId,
        hookId: 'status-note',
        token: 'fixture-secret',
      })
    ).rejects.toThrow('Invalid Connector Hook consent request.');
    await expect(
      harness.handlers.get('connector:get-hook-audit')?.(mainEvent, { limit: 101 })
    ).rejects.toThrow('Invalid Connector Hook audit request.');

    registerConnectorIpc({
      getSnapshot: () => unsafeSnapshot(601),
      subscribe: () => () => undefined,
      grantHookConsent: async () => ({
        granted: true,
        scopes: ['connector.status.read', 'ui.notice.write'],
        token: 'fixture-secret',
      }),
      revokeHookConsent: async () => ({ revoked: true, accountId: 'private-account' }),
      getHookAudit: () => ({
        records: [
          {
            ...getHookAudit().records[0],
            command: '/private/command',
          },
        ],
        rawPayload: 'fixture-secret',
      }),
    });
    await expect(
      harness.handlers.get('connector:grant-hook-consent')?.(mainEvent, {
        entryId,
        hookId: 'status-note',
      })
    ).rejects.toThrow('consent response');
    await expect(
      harness.handlers.get('connector:revoke-hook-consent')?.(mainEvent, {
        entryId,
        hookId: 'status-note',
      })
    ).rejects.toThrow('revoke response');
    await expect(
      harness.handlers.get('connector:get-hook-audit')?.(mainEvent, { limit: 10 })
    ).rejects.toThrow('audit page');
    registerConnectorIpc({
      getSnapshot: () => unsafeSnapshot(602),
      subscribe: () => () => undefined,
      getHookAudit: () => ({
        records: [{ ...getHookAudit().records[0], error: { rawPayload: 'fixture-secret' } }],
      }),
    });
    await expect(
      harness.handlers.get('connector:get-hook-audit')?.(mainEvent, { limit: 10 })
    ).rejects.toThrow('audit record');

    const ipcRenderer = {
      invoke: vi.fn(async (channel: string) => {
        if (channel === 'connector:grant-hook-consent') {
          return { granted: true, scopes: ['connector.status.read'], token: 'fixture-secret' };
        }
        if (channel === 'connector:revoke-hook-consent') {
          return { revoked: true, token: 'fixture-secret' };
        }
        if (channel === 'connector:get-hook-audit') {
          return {
            records: [
              {
                ...getHookAudit().records[0],
                error: { rawPayload: 'fixture-secret' },
              },
            ],
          };
        }
        return unsafeSnapshot(600);
      }),
      on: vi.fn(),
      removeListener: vi.fn(),
    };
    const { createConnectorsApi } = await import('@electron/preload-api/connectors');
    const api = createConnectorsApi(ipcRenderer as never);
    await expect(api.grantHookConsent(entryId, 'status-note')).rejects.toThrow('consent response');
    await expect(api.revokeHookConsent(entryId, 'status-note')).rejects.toThrow('revoke response');
    await expect(api.getHookAudit({ limit: 10 })).rejects.toThrow('audit record');
  });
});
