import { resolveOriaCoreInstance } from '../../electron/modules/oria-engine/instance';
import { resolve as resolveInstancePath } from 'node:path';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import type { OriaCoreServerRequest } from '../../electron/modules/oria-engine/json-rpc-client';
import type { OriaCoreRuntimePaths } from '../../electron/modules/oria-engine';
import {
  OriaCoreRuntimeSupervisor,
  type OriaCoreProcessFactory,
} from '../../electron/modules/oria-engine/supervisor';

const paths: OriaCoreRuntimePaths = {
  manifestPath: '/runtime/engine-manifest.json',
  sourceRoot: '/runtime/oria-engine',
  pythonExecutable: '/runtime/python/bin/python3.13',
  workingDirectory: '/runtime/oria-engine',
};

const identity = { version: 'fixture-version', commit: 'fixture-commit' };

function fixtureFactory(mode = 'ready') {
  const calls: Array<{ command: string; args: string[]; options: unknown }> = [];
  const factory: OriaCoreProcessFactory = {
    spawn(command, args, options) {
      calls.push({ command, args, options });
      return spawn(
        process.execPath,
        [path.resolve('tests/fixtures/oria-core/fake-tui-gateway.mjs')],
        {
          stdio: ['pipe', 'pipe', 'pipe'],
          env: { ...process.env, FAKE_ORIA_CORE_MODE: mode },
        }
      );
    },
  };
  return { factory, calls };
}

describe('OriaCoreRuntimeSupervisor', () => {
  it('negotiates per gateway and clears capabilities when the process stops', async () => {
    const { factory } = fixtureFactory('capabilities');
    const supervisor = new OriaCoreRuntimeSupervisor({
      instance: resolveOriaCoreInstance({
        userDataPath: resolveInstancePath('test-results/stage1/unit', String(process.pid)),
      }),
      paths,
      identity,
      processFactory: factory,
    });
    const states: string[] = [];
    supervisor.onStatus(({ state }) => states.push(state));
    try {
      await supervisor.start();
      await vi.waitFor(() =>
        expect(supervisor.getStatus().capabilities).toEqual({
          perSessionExclusiveSubmit: true,
          declinesNotShown: true,
          canonicalClarifyBatch: true,
        })
      );
      expect(states).toEqual(['starting', 'ready']);
    } finally {
      await supervisor.stop();
    }
    expect(supervisor.getStatus().capabilities).toBeUndefined();
  });

  it('waits for gateway.ready and uses the pinned executable without a shell', async () => {
    const { factory, calls } = fixtureFactory();
    const supervisor = new OriaCoreRuntimeSupervisor({
      instance: resolveOriaCoreInstance({
        userDataPath: resolveInstancePath('test-results/stage1/unit', String(process.pid)),
      }),
      paths,
      identity,
      processFactory: factory,
      environment: { ...process.env, NEW_CC_ORIA_CORE_GATEWAY_TRANSPORT: 'stdio' },
    });
    const states: string[] = [];
    const statuses: Array<{ version: string; commit: string }> = [];
    supervisor.onStatus((status) => {
      states.push(status.state);
      statuses.push(status);
    });

    expect(supervisor.getStatus()).toMatchObject({ state: 'stopped', ...identity });
    await expect(supervisor.start()).resolves.toMatchObject({ state: 'ready', ...identity });
    await expect(supervisor.request('session.list', {})).resolves.toEqual({ sessions: [] });
    expect(states).toEqual(['starting', 'ready']);
    expect(calls[0]).toMatchObject({
      command: paths.pythonExecutable,
      options: { cwd: paths.workingDirectory, shell: false },
    });
    expect(calls[0]?.args).toEqual(['-I', '-m', 'oria_desktop_gateway', '--stdio']);
    await supervisor.stop({ graceMs: 200 });
    expect(supervisor.getStatus().state).toBe('stopped');
    expect(
      statuses.every(
        ({ version, commit }) => version === identity.version && commit === identity.commit
      )
    ).toBe(true);
  });

  it('authenticates the private vault methods on the dedicated legacy stdio pipe', async () => {
    const { factory, calls } = fixtureFactory();
    let child!: ChildProcessWithoutNullStreams;
    const supervisor = new OriaCoreRuntimeSupervisor({
      instance: resolveOriaCoreInstance({
        userDataPath: resolveInstancePath('test-results/stage1/unit', String(process.pid)),
      }),
      paths,
      identity,
      environment: {
        NEW_CC_ORIA_CORE_GATEWAY_TRANSPORT: 'stdio',
        ORIA_PRIVATE_STDIO_VAULT: 'inherited',
      },
      processFactory: {
        spawn(...args) {
          return (child = factory.spawn(...args));
        },
      },
    });
    const handler = vi.fn((request: OriaCoreServerRequest) => request.respond({ env: {} }));
    supervisor.onServerRequest(handler);
    try {
      await supervisor.start();
      const token = (calls[0]?.options as { env: NodeJS.ProcessEnv }).env.ORIA_PRIVATE_STDIO_VAULT;
      expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
      const writes = vi.spyOn(child.stdin, 'write').mockReturnValue(true);
      const send = (method: string, proof: string | undefined) =>
        child.stdout.emit(
          'data',
          Buffer.from(
            JSON.stringify({
              jsonrpc: '2.0',
              id: 'srq-abc123abc123',
              method,
              params: { session_id: 's1', stdio_token: proof },
            }) + '\n'
          )
        );
      send('oria.vault.execution', 'inherited');
      send('oria.vault.redact', undefined);
      send('secret', token);
      send('oria.vault.execution.release', 'inherited');
      send('oria.vault.stream.open', undefined);
      send('oria.vault.stream.push', 'inherited');
      send('oria.vault.stream.close', undefined);
      send('oria.vault.stream.other', token);
      expect(handler).not.toHaveBeenCalled();
      expect(writes.mock.calls.map(([line]) => JSON.parse(String(line)).error?.code)).toEqual(
        Array(8).fill(-32601)
      );
      send('oria.vault.execution', token);
      send('oria.vault.redact', token);
      send('oria.vault.execution.release', token);
      send('oria.vault.stream.open', token);
      send('oria.vault.stream.push', token);
      send('oria.vault.stream.close', token);
      expect(handler).toHaveBeenCalledTimes(6);
      expect(handler.mock.lastCall?.[0].params).toEqual({ session_id: 's1' });
      writes.mockRestore();
    } finally {
      await supervisor.stop({ graceMs: 200 });
    }
  });

  it('enters invalid when readiness times out', async () => {
    const { factory } = fixtureFactory('no-ready');
    const supervisor = new OriaCoreRuntimeSupervisor({
      instance: resolveOriaCoreInstance({
        userDataPath: resolveInstancePath('test-results/stage1/unit', String(process.pid)),
      }),
      paths,
      identity,
      processFactory: factory,
      readinessTimeoutMs: 30,
    });

    await expect(supervisor.start()).rejects.toThrow(/ready.*timed out/i);
    expect(supervisor.getStatus()).toMatchObject({ state: 'invalid' });
  });

  it('records bounded stderr and exit code on an unexpected crash', async () => {
    const { factory } = fixtureFactory('crash-after-ready');
    // Restart ladder disabled: this test pins the raw crash-evidence path.
    const supervisor = new OriaCoreRuntimeSupervisor({
      instance: resolveOriaCoreInstance({
        userDataPath: resolveInstancePath('test-results/stage1/unit', String(process.pid)),
      }),
      paths,
      identity,
      processFactory: factory,
      autoRestart: false,
    });
    await supervisor.start();
    await vi.waitFor(() => expect(supervisor.getStatus().state).toBe('crashed'));

    expect(supervisor.getStatus()).toMatchObject({
      state: 'crashed',
      failure: { exitCode: 9, message: expect.stringContaining('fixture crash evidence') },
    });
  });

  it('removes Python environment contamination before spawning', async () => {
    const { factory, calls } = fixtureFactory();
    const supervisor = new OriaCoreRuntimeSupervisor({
      instance: resolveOriaCoreInstance({
        userDataPath: resolveInstancePath('test-results/stage1/unit', String(process.pid)),
      }),
      paths,
      identity,
      processFactory: factory,
      environment: {
        ...process.env,
        PYTHONHOME: '/bad',
        PYTHONPATH: '/bad',
        ORIA_CORE_HOME: '/native-sentinel',
        ORIA_CORE_GATEWAY_LOCK_DIR: '/native-sentinel/locks',
        ORIA_MICROSOFT_DESKTOP_CLIENT_ID: '00000000-0000-4000-8000-000000000000',
        ORIA_GOOGLE_DESKTOP_CLIENT_ID: '/unused/file.json',
        oria_google_desktop_client_secret: 'synthetic',
        VIRTUAL_ENV: '/bad',
        CONDA_PREFIX: '/bad',
      },
    });
    await supervisor.start();
    const env = (calls[0]?.options as { env: NodeJS.ProcessEnv }).env;
    expect(env.PYTHONHOME).toBeUndefined();
    expect(env.PYTHONPATH).toBeUndefined();
    expect(env.ORIA_MICROSOFT_DESKTOP_CLIENT_ID).toBe('00000000-0000-4000-8000-000000000000');
    expect(env.ORIA_GOOGLE_DESKTOP_CLIENT_ID).toBeUndefined();
    expect(env.oria_google_desktop_client_secret).toBeUndefined();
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
    await supervisor.stop({ graceMs: 200 });
  });

  it('pins the bundled gateway to the checked-out Hermes source root', async () => {
    const { factory, calls } = fixtureFactory();
    const supervisor = new OriaCoreRuntimeSupervisor({
      instance: resolveOriaCoreInstance({
        userDataPath: resolveInstancePath('test-results/stage1/unit', String(process.pid)),
      }),
      paths,
      identity,
      processFactory: factory,
    });

    await supervisor.start();

    const env = (calls[0]?.options as { env: NodeJS.ProcessEnv }).env;
    expect(env.ORIA_CORE_PYTHON_SRC_ROOT).toBe(paths.sourceRoot);

    await supervisor.stop({ graceMs: 200 });
  });

  it('mints a main-owned managed-worktree authorization bound to canonical inputs', async () => {
    const { factory, calls } = fixtureFactory();
    const supervisor = new OriaCoreRuntimeSupervisor({
      instance: resolveOriaCoreInstance({
        userDataPath: resolveInstancePath('test-results/stage1/unit', String(process.pid)),
      }),
      paths,
      identity,
      processFactory: factory,
    });
    await supervisor.start();

    const canonicalRoot = await realpath(process.cwd());
    const authorization = await supervisor.authorizeManagedWorktree({
      cwd: process.cwd(),
      gitCommonDir: process.cwd(),
      profile: 'Work',
      projectId: 'p_repo',
    });
    const env = (calls[0]?.options as { env: NodeJS.ProcessEnv }).env;
    const secret = env.ORIA_CORE_DESKTOP_WORKTREE_SECRET;
    expect(secret).toMatch(/^[A-Za-z0-9_-]{40,}$/);
    expect(authorization).toMatchObject({
      version: 1,
      profile: 'work',
      projectId: 'p_repo',
      cwd: canonicalRoot,
      gitCommonDir: canonicalRoot,
    });
    const { signature, ...payload } = authorization;
    expect(signature).toBe(
      createHmac('sha256', secret!).update(JSON.stringify(payload)).digest('base64url')
    );
    await expect(
      supervisor.authorizeManagedWorktree({
        cwd: process.cwd(),
        gitCommonDir: process.cwd(),
        profile: null,
        projectId: 'p_repo',
      })
    ).resolves.toMatchObject({ profile: null });

    await supervisor.stop({ graceMs: 200 });
  });
  it('keeps the managed-worktree key across bridge restarts within one instance', async () => {
    const userDataPath = await mkdtemp(path.join(tmpdir(), 'newcc-worktree-key-'));
    const instance = resolveOriaCoreInstance({ userDataPath });
    const { factory, calls } = fixtureFactory();
    const create = () =>
      new OriaCoreRuntimeSupervisor({
        instance,
        paths,
        identity,
        processFactory: factory,
        environment: {},
      });
    const first = create();
    const second = create();
    try {
      await first.start();
      await first.stop();
      await second.start();
      const secrets = calls.map(
        (call) => (call.options as { env: NodeJS.ProcessEnv }).env.ORIA_CORE_DESKTOP_WORKTREE_SECRET
      );
      expect(secrets).toHaveLength(2);
      expect(secrets[0]).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(secrets[1]).toBe(secrets[0]);
    } finally {
      await first.stop();
      await second.stop();
      await rm(userDataPath, { recursive: true, force: true });
    }
  });
});
