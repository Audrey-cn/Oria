import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { createSharedDesktopSandboxManager } from '@electron/modules/sandbox/desktop-sandbox';
import { SHARED_DESKTOP_IMAGE, SHARED_DESKTOP_NAME } from '@electron/shared/shared-desktop';

vi.mock('electron', () => ({ app: { isPackaged: false, getAppPath: () => process.cwd() } }));

const id = 'a'.repeat(64);
const priorPassword = 'a-prior-password';
const localSocket = 'unix:///var/run/docker.sock';

function managedContainer() {
  return {
    Id: id,
    NetworkSettings: { Ports: { '6080/tcp': [{ HostIp: '127.0.0.1', HostPort: '31234' }] } },
    Config: {
      Image: SHARED_DESKTOP_IMAGE,
      Env: ['VNC_PASSWORD=' + priorPassword, 'VNC_RESOLUTION=1280x800'],
      Labels: { 'org.oria.shared-desktop': '1' } as Record<string, string>,
    },
    State: { Running: true, Health: { Status: 'healthy' } },
  };
}

function missing(kind: 'image' | 'container') {
  return Object.assign(new Error('Inspect failed'), { stderr: `Error: No such ${kind}: expected` });
}

type Command = NonNullable<
  NonNullable<Parameters<typeof createSharedDesktopSandboxManager>[0]>['execFile']
>;

function setup(env: NodeJS.ProcessEnv = {}) {
  const engine = {
    container: null as ReturnType<typeof managedContainer> | null,
    image: true,
    host: localSocket,
    ports: '127.0.0.1:31234',
    afterRun: () => {},
  };
  const execFile = vi.fn<Command>(async (_file, args, options) => {
    switch (args[0]) {
      case 'context':
        return { stdout: engine.host };
      case 'info':
        return { stdout: '28.0' };
      case 'container': {
        if (!engine.container || ![engine.container.Id, SHARED_DESKTOP_NAME].includes(args[2]))
          throw missing('container');
        return { stdout: JSON.stringify([engine.container]) };
      }
      case 'image': {
        if (!engine.image) throw missing('image');
        return { stdout: 'sha256:abc' };
      }
      case 'build':
        engine.image = true;
        return { stdout: '' };
      case 'run': {
        if (engine.container) throw new Error('Container name is in use');
        const container = managedContainer();
        container.Config.Env = [
          `VNC_PASSWORD=${options.env.VNC_PASSWORD}`,
          args.find((arg) => arg.startsWith('VNC_RESOLUTION='))!,
        ];
        container.Config.Image = args.at(-1)!;
        for (const [index, arg] of args.entries()) {
          if (arg !== '--label') continue;
          const [key, value] = args[index + 1].split('=');
          container.Config.Labels[key] = value;
        }
        engine.container = container;
        engine.afterRun();
        return { stdout: container.Id + '\n' };
      }
      case 'port':
        return { stdout: engine.ports };
      case 'rm':
        if (engine.container?.Id !== args.at(-1)) throw missing('container');
        engine.container = null;
        return { stdout: args.at(-1)! };
      default:
        throw new Error('Unexpected Docker command ' + args[0]);
    }
  });
  return {
    engine,
    env,
    execFile,
    calls: (name: string) => execFile.mock.calls.filter(([, args]) => args[0] === name),
    manager: createSharedDesktopSandboxManager({ execFile, env }),
  };
}

describe('shared desktop image', () => {
  it('ships the display in the container environment and publishes only websockify', () => {
    const file = readFileSync(join(process.cwd(), 'docker/shared-desktop/Dockerfile'), 'utf8');
    expect(file).toContain('FROM debian:bookworm-slim');
    expect(file).toContain('ENV DISPLAY=:1 VNC_RESOLUTION=1280x800');
    expect(file.match(/^EXPOSE .+$/gm)).toEqual(['EXPOSE 6080/tcp']);
    expect(file).toContain('COPY start-desktop.sh');
  });

  it('stores the protected RFB password, authenticates on loopback and execs the WebSocket proxy', () => {
    const script = readFileSync(
      join(process.cwd(), 'docker/shared-desktop/start-desktop.sh'),
      'utf8'
    );
    expect(script).toContain('VNC_PASSWORD:?');
    expect(script).toContain('x11vnc -storepasswd /tmp/.vncpass >/dev/null 2>&1');
    expect(script).toContain('umask 077');
    expect(script).toContain('chmod 600 /tmp/.vncpass');
    expect(script).toMatch(
      /x11vnc -display[^\n]+-rfbport 5900 -localhost -forever -shared -rfbauth \/tmp\/\.vncpass/
    );
    expect(script).toContain('exec websockify 0.0.0.0:6080 127.0.0.1:5900');
  });
});

describe('shared desktop Docker manager', () => {
  it.each([
    { image: '--privileged' },
    { image: 'hello;id' },
    { image: 'a b' },
    { resolution: '640xabc' },
    { resolution: '9999x9999' },
  ])('rejects invalid options before running any process: %o', async (opts) => {
    const { manager, execFile } = setup();
    expect(await manager.start(opts)).toMatchObject({ state: 'error' });
    expect(execFile).not.toHaveBeenCalled();
  });

  it('reports a stopped desktop without building an image or creating a container', async () => {
    const { manager, calls, engine } = setup();
    engine.image = false;
    expect(await manager.status()).toEqual({ state: 'stopped' });
    expect(calls('info')).toHaveLength(1);
    expect(calls('build')).toHaveLength(0);
    expect(calls('run')).toHaveLength(0);
  });

  it('reports an unavailable daemon or CLI without disclosing its diagnostic', async () => {
    const { manager, execFile } = setup({ DOCKER_HOST: localSocket });
    execFile.mockRejectedValue(new Error('sensitive daemon error'));
    for (const action of [manager.status, manager.start, manager.stop]) {
      const result = await action();
      expect(result).toMatchObject({ state: 'unavailable' });
      expect(JSON.stringify(result)).not.toContain('sensitive');
    }
  });

  it.each(['ssh://remote', 'tcp://10.1.1.1:2375', 'npipe:////remote/pipe/docker_engine'])(
    'rejects remote contexts and host overrides: %s',
    async (host) => {
      for (const env of [
        {},
        { DOCKER_HOST: host },
        { DOCKER_CONTEXT: 'remote', DOCKER_HOST: localSocket },
      ]) {
        const { manager, engine, calls } = setup(env);
        engine.host = host;
        expect(await manager.start()).toMatchObject({ state: 'unavailable' });
        expect(calls('info')).toHaveLength(0);
        expect(calls('run')).toHaveLength(0);
      }
    }
  );

  it('builds the missing default image, pins the daemon and passes a new secret by environment', async () => {
    const { manager, engine, calls, execFile } = setup({ DOCKER_CONTEXT: 'desktop-linux' });
    engine.image = false;
    const result = await manager.start({ resolution: '1920x1080' });
    expect(calls('build')[0][1]).toEqual([
      'build',
      '-t',
      SHARED_DESKTOP_IMAGE,
      join(process.cwd(), 'docker', 'shared-desktop'),
    ]);
    expect(calls('run')).toHaveLength(1);
    expect(calls('port')[0][1]).toEqual(['port', SHARED_DESKTOP_NAME, '6080/tcp']);
    const [, args, options] = calls('run')[0];
    expect(args).toContain('127.0.0.1:0:6080');
    expect(args).toContain('VNC_PASSWORD');
    expect(args).toContain('VNC_RESOLUTION=1920x1080');
    expect(args).toContain(SHARED_DESKTOP_NAME);
    expect(options.env.DOCKER_HOST).toBe(localSocket);
    expect(options.env.DOCKER_CONTEXT).toBeUndefined();
    expect(result).toEqual({
      state: 'running',
      wsUrl: 'ws://127.0.0.1:31234',
      vncPassword: expect.stringMatching(/^[0-9a-f]{24}$/),
    });
    expect(
      execFile.mock.calls.every(
        ([file, argv, opts]) =>
          file === 'docker' &&
          opts.windowsHide &&
          !argv.join(' ').includes(options.env.VNC_PASSWORD!)
      )
    ).toBe(true);
    expect(await manager.status()).toEqual(result);
    expect(await manager.start()).toEqual(result);
    expect(calls('run')).toHaveLength(1);
    expect(await manager.stopIfStarted()).toEqual({ state: 'stopped' });
    expect(calls('rm')[0][1].at(-1)).toBe(id);
    const next = await manager.start();
    expect(next.state === 'running' && next.vncPassword).not.toBe(options.env.VNC_PASSWORD);
  });

  it('uses the supplied image directly and reports image changes for an already running desktop', async () => {
    const { manager, calls, engine } = setup();
    engine.image = false;
    expect(await manager.start({ image: 'example:beta' })).toMatchObject({ state: 'running' });
    expect(calls('build')).toHaveLength(0);
    expect(calls('run')[0][1].at(-1)).toBe('example:beta');
    expect(await manager.start({ image: 'example:new' })).toMatchObject({ state: 'error' });
    expect(calls('rm')).toHaveLength(0);
  });

  it('adopts a managed container and leaves it running on quit until explicitly stopped', async () => {
    const { manager, engine, calls } = setup();
    engine.container = managedContainer();
    expect(await manager.start()).toMatchObject({ state: 'running', vncPassword: priorPassword });
    await manager.stopIfStarted();
    expect(calls('rm')).toHaveLength(0);
    expect(await manager.stop()).toEqual({ state: 'stopped' });
    expect(await manager.stop()).toEqual({ state: 'stopped' });
    expect(calls('rm')).toHaveLength(1);
  });

  it.each([
    '0.0.0.0:31234',
    '127.0.0.1:31234\n[::]:31234',
    '127.0.0.1:31235',
    '127.0.0.1:65536',
    '127.0.0.1:0',
    '',
  ])('withholds credentials for unsafe or invalid port output: %s', async (ports) => {
    const { manager, engine, calls } = setup();
    engine.container = managedContainer();
    engine.ports = ports;
    for (const action of [manager.status, manager.start]) {
      const result = await action();
      expect(result.state).toBe('error');
      expect(JSON.stringify(result)).not.toContain(priorPassword);
    }
    expect(calls('rm')).toHaveLength(0);
  });

  it('rejects other published ports on public interfaces even when the WebSocket binding is safe', async () => {
    const { manager, engine } = setup();
    engine.container = managedContainer();
    Object.assign(engine.container.NetworkSettings.Ports, {
      '5900/tcp': [{ HostIp: '::', HostPort: '1099' }],
    });
    expect(await manager.status()).toMatchObject({ state: 'error' });
  });

  it('returns an actionable build error and strips the builder diagnostics', async () => {
    const { execFile, engine, calls, manager } = setup();
    engine.image = false;
    const execute = execFile.getMockImplementation()!;
    execFile.mockImplementation(async (file, args, opts) => {
      if (args[0] === 'build')
        throw Object.assign(new Error(priorPassword), { stderr: priorPassword });
      return execute(file, args, opts);
    });
    const result = await manager.start();
    expect(result).toMatchObject({ state: 'error', message: expect.stringContaining('build') });
    expect(JSON.stringify(result)).not.toContain(priorPassword);
    expect(calls('run')).toHaveLength(0);
  });

  it('reports a missing bundled Dockerfile before attempting a build', async () => {
    const { execFile, engine, calls } = setup();
    engine.image = false;
    const manager = createSharedDesktopSandboxManager({
      execFile,
      env: {},
      buildContext: () => '/missing-desktop-context',
    });
    expect(await manager.start()).toMatchObject({
      state: 'error',
      message: expect.stringContaining('Dockerfile'),
    });
    expect(calls('build')).toHaveLength(0);
  });

  it('withholds access when credentials are missing or the server is still starting', async () => {
    const { manager, engine } = setup();
    engine.container = managedContainer();
    engine.container.State.Health.Status = 'starting';
    expect(await manager.status()).toEqual({ state: 'starting' });
    engine.container.State.Health.Status = 'healthy';
    engine.container.Config.Env = [];
    expect(await manager.status()).toMatchObject({ state: 'error' });
  });

  it('keeps an unrelated container using the reserved name, even if already stopped', async () => {
    const { manager, engine, calls } = setup();
    engine.container = managedContainer();
    engine.container.Config.Labels = {};
    engine.container.State.Running = false;
    for (const action of [manager.status, manager.start, manager.stop]) {
      expect(await action()).toMatchObject({ state: 'error' });
    }
    expect(calls('rm')).toHaveLength(0);
    expect(calls('run')).toHaveLength(0);
  });

  it('replaces a stopped managed instance before starting the new image', async () => {
    const { manager, engine, calls } = setup();
    engine.container = managedContainer();
    engine.container.State.Running = false;
    expect(await manager.start()).toMatchObject({ state: 'running' });
    expect(calls('rm')).toHaveLength(1);
    expect(calls('run')).toHaveLength(1);
  });

  it('recovers a container created by a timed-out run and keeps diagnostic secrets out of the response', async () => {
    const { manager, engine, calls } = setup();
    engine.afterRun = () => {
      throw new Error(engine.container!.Config.Env[0]);
    };
    const status = await manager.start();
    expect(status).toMatchObject({ state: 'error' });
    expect(JSON.stringify(status)).not.toContain(calls('run')[0][2].env.VNC_PASSWORD);
    expect(calls('rm')).toHaveLength(1);
    expect(engine.container).toBeNull();
  });

  it('preserves a competing instance that took the name during a failed run', async () => {
    const { manager, engine, calls } = setup();
    engine.afterRun = () => {
      engine.container = managedContainer();
      throw new Error('Container name is in use');
    };
    expect(await manager.start()).toMatchObject({ state: 'error' });
    await manager.stopIfStarted();
    expect(calls('rm')).toHaveLength(0);
  });

  it('cleans up an unsafe newly launched desktop', async () => {
    const { manager, engine, calls } = setup();
    engine.ports = '[::]:4444';
    expect(await manager.start()).toMatchObject({ state: 'error' });
    expect(calls('rm')).toHaveLength(1);
  });

  it('coalesces matching starts and checks independently queued settings', async () => {
    const { manager, calls } = setup();
    const original = { image: 'example:one' };
    const first = manager.start(original);
    const duplicate = manager.start({ ...original });
    const different = manager.start({ image: 'example:two' });
    original.image = '--privileged';
    expect(await manager.status()).toEqual({ state: 'starting' });
    expect(await duplicate).toEqual(await first);
    expect(await different).toMatchObject({ state: 'error' });
    expect(calls('run')).toHaveLength(1);
    expect(calls('run')[0][1].at(-1)).toBe('example:one');
  });

  it('cancels queued starts on shutdown and permits a later restart', async () => {
    const { manager, calls } = setup();
    const first = manager.start();
    const stopped = manager.stopIfStarted();
    const restarted = manager.start();
    expect(await first).toEqual({ state: 'stopped' });
    expect(await stopped).toEqual({ state: 'stopped' });
    expect(await restarted).toMatchObject({ state: 'running' });
    expect(calls('run')).toHaveLength(1);
    expect(calls('rm')).toHaveLength(0);
  });

  it('interrupts a long image build so the app can exit before a desktop is created', async () => {
    const { manager, execFile, calls, engine } = setup();
    engine.image = false;
    const execute = execFile.getMockImplementation()!;
    let entered!: () => void;
    const building = new Promise<void>((resolve) => {
      entered = resolve;
    });
    execFile.mockImplementation(async (file, args, opts) => {
      if (args[0] !== 'build') return execute(file, args, opts);
      entered();
      return new Promise((_, reject) =>
        opts.signal!.addEventListener('abort', () => reject(new Error('aborted')))
      );
    });
    const start = manager.start();
    await building;
    expect(await manager.stopIfStarted()).toEqual({ state: 'stopped' });
    expect(await start).toEqual({ state: 'stopped' });
    expect(calls('run')).toHaveLength(0);
  });

  it('removes a newly created desktop if quit arrives during its readiness check', async () => {
    const { manager, engine, calls } = setup();
    let stopped!: Promise<unknown>;
    engine.afterRun = () => {
      stopped = manager.stopIfStarted();
    };
    expect(await manager.start()).toEqual({ state: 'stopped' });
    expect(await stopped).toEqual({ state: 'stopped' });
    expect(calls('rm')).toHaveLength(1);
    expect(engine.container).toBeNull();
  });

  it('pins shutdown to the original socket and ID if the user changes contexts', async () => {
    const { manager, engine, calls } = setup();
    await manager.start();
    engine.host = 'ssh://remote';
    engine.container = { ...managedContainer(), Id: 'b'.repeat(64) };
    await manager.stopIfStarted();
    expect(calls('rm')).toHaveLength(1);
    expect(calls('rm')[0][1]).toEqual(['rm', '-f', id]);
    expect(calls('rm')[0][2].env.DOCKER_HOST).toBe(localSocket);
    expect(engine.container?.Id).toBe('b'.repeat(64));
  });

  it('publishes the verified container ID to Bots, revalidates it on restart, and revokes it on stop', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'oria-desktop-target-'));
    const path = join(directory, 'target.json');
    const { engine, execFile, env } = setup();
    const deps = { execFile, env, targetFile: () => path };
    try {
      const manager = createSharedDesktopSandboxManager(deps);
      expect((await manager.start()).state).toBe('running');
      expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual({ host: localSocket, id });
      engine.host = 'ssh://unrelated-context';
      expect((await manager.status()).state).toBe('running');
      const reopened = createSharedDesktopSandboxManager(deps);
      await reopened.restoreTarget();
      expect(existsSync(path)).toBe(false);
      engine.host = localSocket;
      expect((await reopened.status()).state).toBe('running');
      expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual({ host: localSocket, id });
      expect((await reopened.stop()).state).toBe('stopped');
      expect(existsSync(path)).toBe(false);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
