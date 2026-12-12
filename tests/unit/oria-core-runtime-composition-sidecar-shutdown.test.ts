import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../electron/modules/oria-engine', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../electron/modules/oria-engine')>();
  return {
    ...actual,
    readOriaCoreRuntimeManifest: vi.fn(async () => ({
      oriaCore: { version: 'composition-version', commit: 'composition-commit' },
    })),
  };
});

const restBackend = vi.hoisted(() => {
  let closed = false;
  let pendingEndpoint: { reject: (error: Error) => void } | undefined;
  const events: string[] = [];
  return {
    events,
    reset() {
      closed = false;
      pendingEndpoint = undefined;
      events.length = 0;
    },
    closeCalled(): boolean {
      return events.includes('close');
    },
    rejectPending(error: Error) {
      pendingEndpoint?.reject(error);
      pendingEndpoint = undefined;
    },
    port: {
      resolveEndpoint: () => {
        events.push('resolve');
        if (closed) {
          return Promise.reject(new Error('Oria Core REST sidecar is stopping; refusing to spawn'));
        }
        return new Promise<{ baseUrl: string; token: string }>((_resolve, reject) => {
          pendingEndpoint = { reject };
        });
      },
      stop: async () => {
        events.push('stop');
      },
      close: async () => {
        closed = true;
        events.push('close');
      },
    },
  };
});

vi.mock('../../electron/app/e2e-oria-core-rest-backend', () => ({
  resolveE2EOriaCoreRestBackend: () => restBackend.port,
}));

import {
  createOriaCoreRuntimeComposition,
  getOriaCoreInitializationApi,
} from '../../electron/app/agent-runtime-composition';

const tempDirs: string[] = [];

afterEach(async () => {
  restBackend.rejectPending(new Error('test cleanup'));
  restBackend.reset();
  await Promise.all(tempDirs.splice(0).map((directory) => rm(directory, { recursive: true })));
});

async function bootComposition() {
  const root = await mkdtemp(path.join(tmpdir(), 'newcc-composition-sidecar-shutdown-'));
  tempDirs.push(root);
  await mkdir(path.join(root, 'runtime/oria-engine'), { recursive: true });
  const service = await createOriaCoreRuntimeComposition({
    userDataPath: path.join(root, 'userData'),
    appPath: root,
    resourcesPath: root,
    isPackaged: false,
    platform: 'linux',
    arch: 'x64',
    env: {
      HOME: root,
      NEW_CC_E2E: '1',
      NEW_CC_E2E_ORIA_CORE_MODE: 'ready',
      NEW_CC_E2E_ORIA_CORE_REST_BASE_URL: 'http://127.0.0.1:9',
      NEW_CC_E2E_ORIA_CORE_REST_TOKEN: 'composition-sidecar-token',
    },
  });
  const api = getOriaCoreInitializationApi(service)!;
  expect(await api.initialize({ mode: 'fresh' })).toMatchObject({ ok: true });
  return service;
}

describe('Hermes runtime composition sidecar shutdown (R13-D01 F2/F3)', () => {
  it('starts close() immediately, even while an in-flight hub read is still draining', async () => {
    const service = await bootComposition();
    try {
      const hung = service.getHubUsageAnalytics(1, { profile: null, days: 7 }).then(
        () => 'resolved' as const,
        () => 'rejected' as const
      );
      await vi.waitFor(() => expect(restBackend.events).toContain('resolve'));

      // Fresh initialization has already performed a resumable maintenance stop.
      const beforeQuit = restBackend.events.length;
      let shutdownSettled = false;
      const shutdown = service.shutdown().finally(() => {
        shutdownSettled = true;
      });
      const emergency = service.shutdown();
      // F3: close() must start without waiting for waitForOriaCoreCalls to finish.
      await vi.waitFor(() => expect(restBackend.closeCalled()).toBe(true));
      expect(shutdownSettled).toBe(false);

      restBackend.rejectPending(new Error('Oria Core REST sidecar is stopping; refusing to spawn'));
      expect(await hung).toBe('rejected');
      await Promise.all([shutdown, emergency]);
      expect(restBackend.events.slice(beforeQuit)).toEqual(['close', 'stop']);
    } finally {
      restBackend.rejectPending(new Error('test cleanup'));
      await service.shutdown();
    }
  });

  it('rejects a late hub read after shutdown has begun (no respawn)', async () => {
    const service = await bootComposition();
    try {
      const shutdown = service.shutdown();
      await vi.waitFor(() => expect(restBackend.closeCalled()).toBe(true));
      // The initialization gate fails closed once `closing` is set, before a
      // late resolveEndpoint could spawn a new sidecar.
      await expect(service.getHubUsageAnalytics(1, { profile: null, days: 7 })).rejects.toThrow(
        'ORIA_CORE_INITIALIZATION_REQUIRED'
      );
      await shutdown;
    } finally {
      await service.shutdown();
    }
  });
});
