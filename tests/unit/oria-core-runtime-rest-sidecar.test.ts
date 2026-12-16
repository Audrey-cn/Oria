import { resolveOriaCoreInstance } from '../../electron/modules/oria-engine/instance';
import { resolve as resolveInstancePath } from 'node:path';
import { EventEmitter } from 'node:events';
import type { OriaCoreRestEndpoint } from '../../electron/modules/oria-engine/rest-sidecar';
import { OriaCoreShutdownError } from '../../electron/modules/oria-engine/shutdown-error';
import { createOriaCoreHubRestRequest } from '../../electron/modules/oria-engine/service-rest';

import { describe, expect, it, vi } from 'vitest';

import type { OriaCoreRuntimePaths } from '../../electron/modules/oria-engine';
import {
  OriaCoreRestSidecar,
  listOriaCoreSidecarPids,
  type OriaCoreProcessFactory,
} from '../../electron/modules/oria-engine';

const paths: OriaCoreRuntimePaths = {
  manifestPath: '/runtime/engine-manifest.json',
  sourceRoot: '/runtime/oria-engine',
  pythonExecutable: '/runtime/python/bin/python3.13',
  workingDirectory: '/runtime/oria-engine',
};

class FakeChild extends EventEmitter {
  readonly stdout = new EventEmitter();
  readonly stderr = new EventEmitter();
  readonly stdin = { end: vi.fn() };
  exitCode: number | null = null;
  killed = false;

  constructor(readonly pid?: number) {
    super();
  }

  kill(): boolean {
    this.killed = true;
    this.exitCode = 0;
    this.emit('exit', 0);
    return true;
  }
}

/** Killable child that withholds its exit event until the test releases it. */
class SlowExitChild extends FakeChild {
  override kill(): boolean {
    this.killed = true;
    this.exitCode = 0;
    return true;
  }
}

function factory(child: FakeChild) {
  const calls: Array<{ command: string; args: string[]; options: Record<string, unknown> }> = [];
  const processFactory: OriaCoreProcessFactory = {
    spawn(command, args, options) {
      calls.push({ command, args, options: options as Record<string, unknown> });
      return child as never;
    },
  };
  return { processFactory, calls };
}

describe('OriaCoreRestSidecar', () => {
  it('uses single-use gateway HTTP grants for scoped hub requests and only spawns on incompatibility', async () => {
    const child = new FakeChild();
    const { processFactory, calls } = factory(child);
    let sequence = 0;
    const gatewayEndpoint = vi.fn(
      async (_profile?: string | null): Promise<OriaCoreRestEndpoint | null> => ({
        baseUrl: 'http://127.0.0.1:4812',
        token: 'ticket-' + ++sequence,
        tokenHeader: 'X-Oria-Core-Gateway-Ticket' as const,
        redirect: 'error' as const,
      })
    );
    const sidecar = new OriaCoreRestSidecar({
      instance: resolveOriaCoreInstance({
        userDataPath: resolveInstancePath('test-results/stage1/unit', String(process.pid)),
      }),
      paths,
      processFactory,
      gatewayEndpoint,
      environment: {},
    });
    const request = createOriaCoreHubRestRequest({
      resolveEndpoint: (profile) => sidecar.getEndpoint(profile),
      stop: () => sidecar.stop(),
    });
    const fetchImpl = vi.fn(
      async (_url: URL, _options: RequestInit) =>
        new Response('[]', { headers: { 'content-type': 'application/json' } })
    );
    vi.stubGlobal('fetch', fetchImpl);
    try {
      await Promise.all([
        request('/api/skills', { profile: 'work' }),
        request('/api/cron/jobs/one'),
      ]);
      expect(calls).toHaveLength(0);
      expect(
        fetchImpl.mock.calls.map(([url, options]) => [url.href, options.redirect, options.headers])
      ).toEqual([
        [
          'http://127.0.0.1:4812/api/skills?profile=work',
          'error',
          {
            Accept: 'application/json',
            'X-Oria-Core-Gateway-Ticket': 'ticket-1',
          },
        ],
        [
          'http://127.0.0.1:4812/api/cron/jobs/one?profile=default',
          'error',
          {
            Accept: 'application/json',
            'X-Oria-Core-Gateway-Ticket': 'ticket-2',
          },
        ],
      ]);
      expect(gatewayEndpoint.mock.calls.map(([profile]) => profile)).toEqual(['work', undefined]);
      gatewayEndpoint.mockRejectedValueOnce(new Error('ticket refused'));
      await expect(request('/api/skills')).rejects.toThrow('ticket refused');
      expect(calls).toHaveLength(0);
      gatewayEndpoint.mockResolvedValueOnce(null);
      const fallback = sidecar.getEndpoint();
      await vi.waitFor(() => expect(calls).toHaveLength(1));
      child.stdout.emit('data', Buffer.from('ORIA_CORE_BACKEND_READY port=51234\n'));
      expect(await fallback).toMatchObject({ baseUrl: 'http://127.0.0.1:51234' });
    } finally {
      vi.unstubAllGlobals();
      await sidecar.close();
    }
  });

  it('aborts pending ticket work on terminal close and fences late incompatible grants', async () => {
    const { processFactory, calls } = factory(new FakeChild());
    let finish!: (grant: null) => void;
    const pending = new Promise<null>((resolve) => {
      finish = resolve;
    });
    const gatewayEndpoint = vi.fn(
      (_profile: string | null | undefined, signal: AbortSignal) =>
        new Promise<null>((resolve, reject) => {
          signal.addEventListener('abort', () => reject(signal.reason), { once: true });
          void pending.then(resolve);
        })
    );
    gatewayEndpoint.mockImplementationOnce(() => pending);
    const sidecar = new OriaCoreRestSidecar({
      instance: resolveOriaCoreInstance({
        userDataPath: resolveInstancePath('test-results/stage1/unit', String(process.pid)),
      }),
      paths,
      processFactory,
      gatewayEndpoint,
    });
    const late = expect(sidecar.getEndpoint('work')).rejects.toBeInstanceOf(OriaCoreShutdownError);
    const aborted = expect(sidecar.getEndpoint('home')).rejects.toBeInstanceOf(
      OriaCoreShutdownError
    );
    await sidecar.close();
    await aborted;
    expect(gatewayEndpoint.mock.calls[1]![1].aborted).toBe(true);
    finish(null);
    await late;
    expect(calls).toEqual([]);
  });

  it('keeps maintenance cancellation distinct and accepts new grants after stop', async () => {
    const { processFactory, calls } = factory(new FakeChild());
    let finish!: (grant: null) => void;
    const grant = { baseUrl: 'http://127.0.0.1:4812', token: 'single-use' };
    const gatewayEndpoint = vi
      .fn<() => Promise<OriaCoreRestEndpoint | null>>()
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = resolve;
          })
      )
      .mockResolvedValue(grant);
    const sidecar = new OriaCoreRestSidecar({
      instance: resolveOriaCoreInstance({
        userDataPath: resolveInstancePath('test-results/stage1/unit', String(process.pid)),
      }),
      paths,
      processFactory,
      gatewayEndpoint,
    });
    const stale = sidecar.getEndpoint('work').catch((error: unknown) => error);
    await sidecar.stop();
    finish(null);
    expect(await stale).toBeInstanceOf(Error);
    expect(await stale).not.toBeInstanceOf(OriaCoreShutdownError);
    expect(sidecar.shutdownSignal.aborted).toBe(false);
    await expect(sidecar.getEndpoint()).resolves.toEqual(grant);
    expect(calls).toEqual([]);
    await sidecar.close();
  });

  it.each(['close', 'stop'] as const)(
    'rejects late fallback READY during %s and waits for the original child to exit',
    async (action) => {
      const child = new SlowExitChild();
      const kill = vi.spyOn(child, 'kill');
      const replacement = new FakeChild();
      const spawn = vi.fn().mockReturnValueOnce(child).mockReturnValue(replacement);
      const sidecar = new OriaCoreRestSidecar({
        instance: resolveOriaCoreInstance({
          userDataPath: resolveInstancePath('test-results/stage1/unit', String(process.pid)),
        }),
        paths,
        processFactory: { spawn },
        gatewayEndpoint: async () => null,
      });
      const request = createOriaCoreHubRestRequest({
        shutdownSignal: sidecar.shutdownSignal,
        resolveEndpoint: (profile) => sidecar.getEndpoint(profile),
        stop: () => sidecar.stop(),
      });
      const fetchImpl = vi.fn(async () => Response.json({ saved: true }));
      vi.stubGlobal('fetch', fetchImpl);
      try {
        const endpoint = sidecar.getEndpoint().catch((error: unknown) => error);
        const write = request('/api/config', { method: 'PUT' }).catch((error: unknown) => error);
        await vi.waitFor(() => expect(spawn).toHaveBeenCalledTimes(1));
        const finished = vi.fn();
        const stopping = sidecar[action]().then(finished);
        child.stdout.emit('data', Buffer.from('ORIA_CORE_BACKEND_READY port=41000\n'));
        const outcomes = await Promise.all([endpoint, write]);
        expect(finished).not.toHaveBeenCalled();
        child.emit('exit', 0);
        await stopping;
        for (const outcome of outcomes) {
          if (action === 'close') expect(outcome).toBe(sidecar.shutdownSignal.reason);
          else {
            expect(outcome).toBeInstanceOf(Error);
            expect(outcome).not.toBeInstanceOf(OriaCoreShutdownError);
          }
        }
        expect(fetchImpl).not.toHaveBeenCalled();
        expect(kill.mock.calls).toEqual([['SIGTERM']]);
        if (action === 'stop') {
          const restarted = sidecar.getEndpoint();
          await vi.waitFor(() => expect(spawn).toHaveBeenCalledTimes(2));
          replacement.stdout.emit('data', Buffer.from('ORIA_CORE_BACKEND_READY port=41001\n'));
          await expect(restarted).resolves.toMatchObject({ baseUrl: 'http://127.0.0.1:41001' });
        }
      } finally {
        vi.unstubAllGlobals();
        await sidecar.close();
      }
    }
  );

  it.each(['close', 'stop'] as const)(
    'does not dispatch a write with a cached fallback endpoint invalidated by %s',
    async (action) => {
      const child = new FakeChild();
      const sidecar = new OriaCoreRestSidecar({
        instance: resolveOriaCoreInstance({
          userDataPath: resolveInstancePath('test-results/stage1/unit', String(process.pid)),
        }),
        paths,
        processFactory: factory(child).processFactory,
      });
      const ready = sidecar.getEndpoint();
      child.stdout.emit('data', Buffer.from('ORIA_CORE_BACKEND_READY port=41000\n'));
      await ready;
      const request = createOriaCoreHubRestRequest({
        shutdownSignal: sidecar.shutdownSignal,
        resolveEndpoint: (profile) => sidecar.getEndpoint(profile),
        stop: () => sidecar.stop(),
      });
      const fetchImpl = vi.fn(async () => Response.json({ saved: true }));
      vi.stubGlobal('fetch', fetchImpl);
      try {
        const write = request('/api/config', { method: 'POST' }).catch((error: unknown) => error);
        await sidecar[action]();
        if (action === 'close') expect(await write).toBe(sidecar.shutdownSignal.reason);
        else expect(await write).toBeInstanceOf(Error);
        expect(fetchImpl).not.toHaveBeenCalled();
      } finally {
        vi.unstubAllGlobals();
        await sidecar.close();
      }
    }
  );

  it('cancels issued HTTP reads but lets issued mutations finish', async () => {
    const { processFactory } = factory(new FakeChild());
    const sidecar = new OriaCoreRestSidecar({
      instance: resolveOriaCoreInstance({
        userDataPath: resolveInstancePath('test-results/stage1/unit', String(process.pid)),
      }),
      paths,
      processFactory,
      gatewayEndpoint: async () => ({ baseUrl: 'http://127.0.0.1:4812', token: 'single-use' }),
    });
    const request = createOriaCoreHubRestRequest({
      shutdownSignal: sidecar.shutdownSignal,
      resolveEndpoint: (profile) => sidecar.getEndpoint(profile),
      stop: () => sidecar.stop(),
    });
    let finish!: (response: Response) => void;
    const fetchImpl = vi.fn(
      (_url: URL, init: RequestInit) =>
        new Promise<Response>((resolve, reject) => {
          init.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true });
          if (init.method === 'PUT') finish = resolve;
        })
    );
    vi.stubGlobal('fetch', fetchImpl);
    try {
      const read = expect(request('/api/config')).rejects.toBeInstanceOf(OriaCoreShutdownError);
      const write = request('/api/config', { method: 'PUT', body: { data: 'work' } });
      await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalledTimes(2));
      await sidecar.close();
      await read;
      expect(fetchImpl.mock.calls[1]![1].signal?.aborted).toBe(false);
      finish(Response.json({ saved: true }));
      await expect(write).resolves.toEqual({ saved: true });
    } finally {
      vi.unstubAllGlobals();
      await sidecar.close();
    }
  });

  it('boots headless serve on loopback and parses the ready port', async () => {
    const child = new FakeChild();
    const { processFactory, calls } = factory(child);
    const sidecar = new OriaCoreRestSidecar({
      instance: resolveOriaCoreInstance({
        userDataPath: resolveInstancePath('test-results/stage1/unit', String(process.pid)),
      }),
      paths,
      processFactory,
      environment: {},
    });

    const pending = sidecar.getEndpoint();
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      command: paths.pythonExecutable,
      options: { cwd: paths.workingDirectory, shell: false },
    });
    expect(calls[0].args).toEqual([
      '-I',
      '-m',
      'oria_core_cli.main',
      'serve',
      '--host',
      '127.0.0.1',
      '--port',
      '0',
    ]);
    const env = calls[0].options.env as Record<string, string>;
    expect(env.ORIA_CORE_SERVE_HEADLESS).toBe('1');
    expect(env.ORIA_CORE_PYTHON_SRC_ROOT).toBe(paths.sourceRoot);
    expect(env.ORIA_CORE_DASHBOARD_SESSION_TOKEN).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(env.ORIA_CORE_DESKTOP).toBeUndefined();

    child.stdout.emit('data', Buffer.from('ORIA_CORE_BACKEND_READY port=54029\n'));
    const endpoint = await pending;
    expect(endpoint.baseUrl).toBe('http://127.0.0.1:54029');
    expect(endpoint.token).toBe(env.ORIA_CORE_DASHBOARD_SESSION_TOKEN);
  });

  it('dedupes concurrent boot attempts and reuses the ready endpoint', async () => {
    const child = new FakeChild();
    const { processFactory, calls } = factory(child);
    const sidecar = new OriaCoreRestSidecar({
      instance: resolveOriaCoreInstance({
        userDataPath: resolveInstancePath('test-results/stage1/unit', String(process.pid)),
      }),
      paths,
      processFactory,
      environment: {},
    });

    const first = sidecar.getEndpoint();
    const second = sidecar.getEndpoint();
    expect(calls).toHaveLength(1);
    child.stdout.emit('data', Buffer.from('ORIA_CORE_BACKEND_READY port=51234\n'));
    expect(await first).toEqual(await second);
    expect(await sidecar.getEndpoint()).toEqual(await first);
    expect(calls).toHaveLength(1);
  });

  it('rejects when the backend exits before announcing a port', async () => {
    const child = new FakeChild();
    const { processFactory } = factory(child);
    const sidecar = new OriaCoreRestSidecar({
      instance: resolveOriaCoreInstance({
        userDataPath: resolveInstancePath('test-results/stage1/unit', String(process.pid)),
      }),
      paths,
      processFactory,
      environment: {},
    });

    const pending = sidecar.getEndpoint();
    child.stderr.emit('data', Buffer.from('boom'));
    child.exitCode = 1;
    child.emit('exit', 1);
    await expect(pending).rejects.toThrow(/exited with code 1.*boom/);
    // A failed boot must not poison later attempts.
    expect(sidecar.getEndpoint()).toBeInstanceOf(Promise);
  });

  it('redacts secrets from stderr embedded in the exit failure error', async () => {
    const child = new FakeChild();
    const { processFactory } = factory(child);
    const sidecar = new OriaCoreRestSidecar({
      instance: resolveOriaCoreInstance({
        userDataPath: resolveInstancePath('test-results/stage1/unit', String(process.pid)),
      }),
      paths,
      processFactory,
      environment: {},
    });

    const pending = sidecar.getEndpoint();
    child.stderr.emit(
      'data',
      Buffer.from('leak api_key=FAKEVALUE123 sk-test-FAKE0000000000000000\n')
    );
    child.exitCode = 1;
    child.emit('exit', 1);

    const error = await pending.then(
      () => null,
      (rejected: Error) => rejected
    );
    expect(error?.message).toMatch(/exited with code 1/);
    expect(error?.message).toContain('[REDACTED]');
    const surfaced = JSON.stringify({ message: error?.message, stack: error?.stack });
    expect(surfaced).not.toContain('FAKEVALUE123');
    expect(surfaced).not.toContain('sk-test-FAKE0000000000000000');
  });

  it('redacts secrets from stderr embedded in the timeout error', async () => {
    const child = new FakeChild();
    const { processFactory } = factory(child);
    const sidecar = new OriaCoreRestSidecar({
      instance: resolveOriaCoreInstance({
        userDataPath: resolveInstancePath('test-results/stage1/unit', String(process.pid)),
      }),
      paths,
      processFactory,
      environment: {},
      readinessTimeoutMs: 25,
    });

    const pending = sidecar.getEndpoint();
    child.stderr.emit('data', Buffer.from('leak Bearer FAKE.TOKEN.VALUE\n'));

    const error = await pending.then(
      () => null,
      (rejected: Error) => rejected
    );
    expect(error?.message).toMatch(/timed out/);
    expect(error?.message).toContain('Bearer [REDACTED]');
    const surfaced = JSON.stringify({ message: error?.message, stack: error?.stack });
    expect(surfaced).not.toContain('FAKE.TOKEN.VALUE');
    expect(child.killed).toBe(true);
  });

  it('times out when no ready announcement arrives', async () => {
    const child = new FakeChild();
    const { processFactory } = factory(child);
    const sidecar = new OriaCoreRestSidecar({
      instance: resolveOriaCoreInstance({
        userDataPath: resolveInstancePath('test-results/stage1/unit', String(process.pid)),
      }),
      paths,
      processFactory,
      environment: {},
      readinessTimeoutMs: 25,
    });

    await expect(sidecar.getEndpoint()).rejects.toThrow(/timed out/);
    expect(child.killed).toBe(true);
  });

  it('keeps a replacement endpoint when a failed child exits late', async () => {
    const failed = new SlowExitChild();
    const replacement = new FakeChild();
    const spawn = vi.fn().mockReturnValueOnce(failed).mockReturnValue(replacement);
    const sidecar = new OriaCoreRestSidecar({
      instance: resolveOriaCoreInstance({
        userDataPath: resolveInstancePath('test-results/stage1/unit', String(process.pid)),
      }),
      paths,
      processFactory: { spawn },
    });
    const first = sidecar.getEndpoint();
    failed.stdout.emit('data', Buffer.from('ORIA_CORE_BACKEND_READY port=0\n'));
    await expect(first).rejects.toThrow(/invalid port/);
    const second = sidecar.getEndpoint();
    replacement.stdout.emit('data', Buffer.from('ORIA_CORE_BACKEND_READY port=41001\n'));
    const current = await second;
    failed.emit('exit', 1);
    const cached = sidecar.getEndpoint();
    expect(spawn).toHaveBeenCalledTimes(2);
    await expect(cached).resolves.toBe(current);
    await sidecar.close();
  });

  it('drops a dead endpoint so the next read respawns', async () => {
    const aliveChild = new FakeChild();
    const deadChild = new FakeChild();
    const children = [aliveChild, deadChild];
    const calls: unknown[] = [];
    const processFactory: OriaCoreProcessFactory = {
      spawn(command, args, _options) {
        calls.push({ command, args });
        return children[calls.length - 1] as never;
      },
    };
    const sidecar = new OriaCoreRestSidecar({
      instance: resolveOriaCoreInstance({
        userDataPath: resolveInstancePath('test-results/stage1/unit', String(process.pid)),
      }),
      paths,
      processFactory,
      environment: {},
    });

    const first = sidecar.getEndpoint();
    aliveChild.stdout.emit('data', Buffer.from('ORIA_CORE_BACKEND_READY port=41000\n'));
    await first;
    // Backend dies after becoming ready.
    aliveChild.exitCode = 3;
    aliveChild.emit('exit', 3);

    const respawned = sidecar.getEndpoint();
    deadChild.stdout.emit('data', Buffer.from('ORIA_CORE_BACKEND_READY port=41001\n'));
    await expect(respawned).resolves.toMatchObject({ baseUrl: 'http://127.0.0.1:41001' });
    expect(calls).toHaveLength(2);
  });

  it('stops the child and clears the endpoint', async () => {
    const child = new FakeChild();
    const { processFactory } = factory(child);
    const sidecar = new OriaCoreRestSidecar({
      instance: resolveOriaCoreInstance({
        userDataPath: resolveInstancePath('test-results/stage1/unit', String(process.pid)),
      }),
      paths,
      processFactory,
      environment: {},
    });

    const pending = sidecar.getEndpoint();
    child.stdout.emit('data', Buffer.from('ORIA_CORE_BACKEND_READY port=42000\n'));
    await pending;
    await sidecar.stop();
    expect(child.killed).toBe(true);
  });

  it('strips Python contamination from the inherited environment', () => {
    const child = new FakeChild();
    const { processFactory, calls } = factory(child);
    new OriaCoreRestSidecar({
      instance: resolveOriaCoreInstance({
        userDataPath: resolveInstancePath('test-results/stage1/unit', String(process.pid)),
      }),
      paths,
      processFactory,
      environment: {
        PYTHONHOME: '/bad',
        PYTHONPATH: '/bad',
        ORIA_CORE_HOME: '/native-sentinel',
        ORIA_CORE_GATEWAY_LOCK_DIR: '/native-sentinel/locks',
        ORIA_GOOGLE_DESKTOP_CLIENT_ID: ('0-testonly.' + 'apps.googleusercontent.com'),
        ORIA_MICROSOFT_DESKTOP_CLIENT_SECRET: 'synthetic',
        Oria_Google_Desktop_Client_Id: ('0-shadow.' + 'apps.googleusercontent.com'),
        VIRTUAL_ENV: '/bad',
        CONDA_PREFIX: '/bad',
        KEEP_ME: 'yes',
      },
    }).getEndpoint();

    const env = calls[0].options.env as Record<string, string | undefined>;
    expect(env.PYTHONHOME).toBeUndefined();
    expect(env.PYTHONPATH).toBeUndefined();
    expect(env.ORIA_GOOGLE_DESKTOP_CLIENT_ID).toBe(('0-testonly.' + 'apps.googleusercontent.com'));
    expect(env.ORIA_MICROSOFT_DESKTOP_CLIENT_SECRET).toBeUndefined();
    expect(env.Oria_Google_Desktop_Client_Id).toBeUndefined();
    expect(env.NEW_CC_ORIA_CORE_RUNTIME_EXTRAS).toBe(
      resolveInstancePath(
        'test-results/stage1/unit',
        String(process.pid),
        'oria-core',
        'runtime-extras'
      )
    );
    expect(env.ORIA_CORE_HOME).toBe(
      resolveInstancePath('test-results/stage1/unit', String(process.pid), 'oria-core')
    );
    expect(env.ORIA_CORE_GATEWAY_LOCK_DIR).toBe(
      resolveInstancePath(
        'test-results/stage1/unit',
        String(process.pid),
        'oria-core-control/gateway-locks'
      )
    );
    expect(env.VIRTUAL_ENV).toBeUndefined();
    expect(env.CONDA_PREFIX).toBeUndefined();
    expect(env.KEEP_ME).toBe('yes');
    expect(env.PYTHONDONTWRITEBYTECODE).toBe('1');
    expect(env.PYTHONNOUSERSITE).toBe('1');
  });

  it('keeps packaged desktop OAuth IDs pinned across REST restarts', async () => {
    const packaged = ('0-packaged.' + 'apps.googleusercontent.com');
    vi.stubGlobal('__ORIA_DESKTOP_CLIENT_IDS__', { ORIA_GOOGLE_DESKTOP_CLIENT_ID: packaged });
    const environments: NodeJS.ProcessEnv[] = [];
    let child!: FakeChild;
    const sidecar = new OriaCoreRestSidecar({
      instance: resolveOriaCoreInstance({
        userDataPath: resolveInstancePath('test-results/stage1/unit', String(process.pid)),
      }),
      paths,
      isPackaged: true,
      processFactory: {
        spawn(_command, _args, options) {
          environments.push(options.env!);
          child = new FakeChild();
          return child as never;
        },
      },
      environment: {
        ORIA_GOOGLE_DESKTOP_CLIENT_ID: ('0-host.' + 'apps.googleusercontent.com'),
        ORIA_MICROSOFT_DESKTOP_CLIENT_ID: '00000000-0000-4000-8000-000000000000',
      },
    });
    try {
      for (let i = 0; i < 2; i++) {
        const endpoint = sidecar.getEndpoint();
        const env = environments[i];
        expect(env.ORIA_GOOGLE_DESKTOP_CLIENT_ID).toBe(packaged);
        expect(env.ORIA_MICROSOFT_DESKTOP_CLIENT_ID).toBeUndefined();
        child.stdout.emit('data', Buffer.from('ORIA_CORE_BACKEND_READY port=42000\n'));
        await endpoint;
        await sidecar.stop();
      }
    } finally {
      vi.unstubAllGlobals();
      await sidecar.close();
    }
  });

  it('arms the official parent-death watchdog identity (PID-only) on every spawn', async () => {
    const child = new FakeChild();
    const { processFactory, calls } = factory(child);
    const sidecar = new OriaCoreRestSidecar({
      instance: resolveOriaCoreInstance({
        userDataPath: resolveInstancePath('test-results/stage1/unit', String(process.pid)),
      }),
      paths,
      processFactory,
      environment: {},
    });

    void sidecar.getEndpoint().catch(() => undefined);
    const env = calls[0].options.env as Record<string, string | undefined>;
    // ORIA_CORE_PARENT_PID must be the spawning process, never the child.
    expect(env.ORIA_CORE_PARENT_PID).toBe(String(process.pid));
    expect(env.ORIA_CORE_SPAWN).toBe(`v1:-:serve:${process.pid}:-`);
    // vitest runs in plain Node (no process.getCreationTime), so the official
    // helper degrades to its PID-only identity: no marker and no nonce — the
    // keys must be absent, not empty (R13-D01 F1).
    expect('ORIA_CORE_PARENT_START_MARKER' in env).toBe(false);
    expect('ORIA_CORE_PARENT_NONCE' in env).toBe(false);
    await sidecar.close();
  });

  it('never inherits a stale or half-specified watchdog identity from the environment', async () => {
    const child = new FakeChild();
    const { processFactory, calls } = factory(child);
    const sidecar = new OriaCoreRestSidecar({
      instance: resolveOriaCoreInstance({
        userDataPath: resolveInstancePath('test-results/stage1/unit', String(process.pid)),
      }),
      paths,
      processFactory,
      environment: {
        ORIA_CORE_PARENT_PID: '999999',
        ORIA_CORE_PARENT_START_MARKER: 'linux:stale',
        ORIA_CORE_PARENT_NONCE: 'stale-nonce',
        ORIA_CORE_SPAWN: 'v1:-:serve:999999:-',
      },
    });

    void sidecar.getEndpoint().catch(() => undefined);
    const env = calls[0].options.env as Record<string, string | undefined>;
    expect(env.ORIA_CORE_PARENT_PID).toBe(String(process.pid));
    expect(env.ORIA_CORE_SPAWN).toBe(`v1:-:serve:${process.pid}:-`);
    expect('ORIA_CORE_PARENT_START_MARKER' in env).toBe(false);
    expect('ORIA_CORE_PARENT_NONCE' in env).toBe(false);
    await sidecar.close();
  });

  it('stop() during a start kills the spawned child without waiting for READY', async () => {
    const child = new FakeChild(41234567);
    const { processFactory, calls } = factory(child);
    const sidecar = new OriaCoreRestSidecar({
      instance: resolveOriaCoreInstance({
        userDataPath: resolveInstancePath('test-results/stage1/unit', String(process.pid)),
      }),
      paths,
      processFactory,
      environment: {},
    });

    const guarded = sidecar.getEndpoint().then(
      () => 'resolved',
      () => 'rejected'
    );
    expect(listOriaCoreSidecarPids()).toContain(41234567);
    // READY never arrives; stop() must own the in-flight child immediately.
    await sidecar.stop();
    expect(child.killed).toBe(true);
    expect(await guarded).toBe('rejected');
    expect(calls).toHaveLength(1);
    // No leftover recorded child once the start settled.
    expect(listOriaCoreSidecarPids()).not.toContain(41234567);
  });

  it('stop() before the child is assigned still ends with no live child once the start settles', async () => {
    const child = new FakeChild();
    let sidecar!: OriaCoreRestSidecar;
    const calls: unknown[] = [];
    const processFactory: OriaCoreProcessFactory = {
      spawn(command, args, options) {
        calls.push({ command, args, options });
        // stop() re-enters while spawn is still on the stack — before start()
        // assigns this.child (the pre-assignment window of R13-D01).
        void sidecar.stop();
        return child as never;
      },
    };
    sidecar = new OriaCoreRestSidecar({
      instance: resolveOriaCoreInstance({
        userDataPath: resolveInstancePath('test-results/stage1/unit', String(process.pid)),
      }),
      paths,
      processFactory,
      environment: {},
    });

    const guarded = sidecar.getEndpoint().then(
      () => 'resolved',
      () => 'rejected'
    );
    expect(await guarded).toBe('rejected');
    expect(child.killed).toBe(true);
    expect(calls).toHaveLength(1);
  });

  it('does not spawn a second child while a stop() is still in progress', async () => {
    const child = new SlowExitChild();
    const { processFactory, calls } = factory(child);
    const sidecar = new OriaCoreRestSidecar({
      instance: resolveOriaCoreInstance({
        userDataPath: resolveInstancePath('test-results/stage1/unit', String(process.pid)),
      }),
      paths,
      processFactory,
      environment: {},
    });

    void sidecar.getEndpoint().catch(() => undefined);
    const stopping = sidecar.stop();
    const late = sidecar.getEndpoint().then(
      () => 'resolved',
      () => 'rejected'
    );
    // The stop holds the child's exit open: a late pull must neither resolve
    // nor spawn a replacement.
    expect(await late).toBe('rejected');
    expect(calls).toHaveLength(1);
    child.emit('exit', 0);
    await stopping;
    expect(calls).toHaveLength(1);
  });

  it('refuses to spawn after close() even though the endpoint is gone', async () => {
    const child = new FakeChild();
    const { processFactory, calls } = factory(child);
    const sidecar = new OriaCoreRestSidecar({
      instance: resolveOriaCoreInstance({
        userDataPath: resolveInstancePath('test-results/stage1/unit', String(process.pid)),
      }),
      paths,
      processFactory,
      environment: {},
    });

    const pending = sidecar.getEndpoint();
    child.stdout.emit('data', Buffer.from('ORIA_CORE_BACKEND_READY port=43000\n'));
    await pending;
    await sidecar.close();
    expect(child.killed).toBe(true);
    // Terminal: after close() the sidecar never respawns (app shutdown).
    await expect(sidecar.getEndpoint()).rejects.toThrow(/stopping/);
    expect(calls).toHaveLength(1);
  });

  it('stays resumable after a plain stop() so hub reads can pull the sidecar back up', async () => {
    // Import/restore maintenance stops the runtime and later hub reads must
    // still be able to respawn the sidecar — only close() is terminal.
    const first = new FakeChild();
    const second = new FakeChild();
    const children = [first, second];
    const calls: unknown[] = [];
    const processFactory: OriaCoreProcessFactory = {
      spawn(_command, _args, _options) {
        calls.push({});
        return children[calls.length - 1] as never;
      },
    };
    const sidecar = new OriaCoreRestSidecar({
      instance: resolveOriaCoreInstance({
        userDataPath: resolveInstancePath('test-results/stage1/unit', String(process.pid)),
      }),
      paths,
      processFactory,
      environment: {},
    });

    const before = sidecar.getEndpoint();
    first.stdout.emit('data', Buffer.from('ORIA_CORE_BACKEND_READY port=44000\n'));
    await before;
    await sidecar.stop();
    expect(first.killed).toBe(true);

    const after = sidecar.getEndpoint();
    expect(calls).toHaveLength(2);
    second.stdout.emit('data', Buffer.from('ORIA_CORE_BACKEND_READY port=44001\n'));
    await expect(after).resolves.toMatchObject({ baseUrl: 'http://127.0.0.1:44001' });
    await sidecar.close();
  });
});

describe('capability hub inventory reconnection', () => {
  it.each([
    '/api/cron/jobs',
    '/api/tools/terminal/backends',
    '/api/skills',
    '/api/config?include_defaults=false',
    '/api/learning/graph',
    '/api/mcp/catalog',
    '/api/mcp/servers',
    '/api/memory',
    '/api/skills/hub/sources',
    '/api/tools/toolsets',
  ])('re-resolves a fresh ticket once for %s on a socket reset', async (path) => {
    const fetchImpl = vi
      .fn()
      .mockRejectedValueOnce(new TypeError('fetch failed', { cause: { code: 'ECONNRESET' } }))
      .mockResolvedValueOnce(Response.json({ ready: true }));
    let n = 0;
    const resolveEndpoint = vi.fn(async () => ({
      baseUrl: 'http://127.0.0.1:4444',
      token: 'ticket-' + ++n,
      tokenHeader: 'X-Oria-Core-Gateway-Ticket' as const,
      fetchImpl,
    }));
    const request = createOriaCoreHubRestRequest({ resolveEndpoint, stop: vi.fn() });
    await expect(request(path, { profile: 'research' })).resolves.toEqual({ ready: true });
    expect(resolveEndpoint.mock.calls).toEqual([['research'], ['research']]);
    expect(
      fetchImpl.mock.calls.map(([, options]) => options.headers['X-Oria-Core-Gateway-Ticket'])
    ).toEqual(['ticket-1', 'ticket-2']);
  });
  it('recovers an interrupted inventory body but never repeats a secret reveal or corrupt JSON', async () => {
    const interrupted = () => {
      const response = Response.json({});
      vi.spyOn(response, 'json').mockRejectedValue(
        new TypeError('terminated', { cause: { code: 'UND_ERR_SOCKET' } })
      );
      return response;
    };
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(interrupted())
      .mockResolvedValueOnce(Response.json({ ready: true }))
      .mockResolvedValueOnce(interrupted())
      .mockResolvedValueOnce(
        new Response('{', { headers: { 'content-type': 'application/json' } })
      );
    const request = createOriaCoreHubRestRequest({
      resolveEndpoint: async () => ({ baseUrl: 'http://127.0.0.1:4444', token: 't', fetchImpl }),
      stop: vi.fn(),
    });
    await expect(request('/api/memory')).resolves.toEqual({ ready: true });
    await expect(request('/api/env/reveal')).rejects.toMatchObject({ transientTransport: true });
    await expect(request('/api/memory')).rejects.toMatchObject({ name: 'SyntaxError' });
    expect(fetchImpl).toHaveBeenCalledTimes(4);
  });
  it.each(['POST', 'DELETE', 'GET'] as const)(
    'never retries a %s after an HTTP denial or mutation',
    async (method) => {
      const fetchImpl = vi.fn(async () => {
        if (method === 'GET') return Response.json({}, { status: 403 });
        throw new TypeError('fetch failed', { cause: { code: 'EPIPE' } });
      });
      const request = createOriaCoreHubRestRequest({
        resolveEndpoint: async () => ({
          baseUrl: 'http://127.0.0.1:4444',
          token: 'ticket',
          fetchImpl,
        }),
        stop: vi.fn(),
      });
      await expect(request('/api/cron/jobs', { method })).rejects.toMatchObject({
        status: method === 'GET' ? 403 : null,
      });
      expect(fetchImpl).toHaveBeenCalledTimes(1);
    }
  );
  it('stops after one reconnection and never loops on a missing service', async () => {
    const fetchImpl = vi
      .fn()
      .mockRejectedValue(new TypeError('fetch failed', { cause: { code: 'ECONNREFUSED' } }));
    const request = createOriaCoreHubRestRequest({
      resolveEndpoint: async () => ({ baseUrl: 'http://127.0.0.1:4444', token: 't', fetchImpl }),
      stop: vi.fn(),
    });
    await expect(request('/api/skills')).rejects.toMatchObject({ status: null });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });
});
