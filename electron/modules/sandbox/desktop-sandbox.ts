import { execFile } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { app } from 'electron';
import {
  SHARED_DESKTOP_IMAGE,
  SHARED_DESKTOP_IMAGE_PATTERN,
  SHARED_DESKTOP_NAME,
  SHARED_DESKTOP_RESOLUTION_PATTERN,
  SHARED_DESKTOP_TARGET_FILE,
  type SharedDesktopStartOptions,
  type SharedDesktopStatus,
} from '../../shared/shared-desktop';

const managedLabel = 'org.oria.shared-desktop';
const instanceLabel = 'org.oria.shared-desktop.instance';
const containerIdPattern = /^[0-9a-f]{64}$/;
const daemonUnavailable = 'Start Docker Desktop or the local Docker Engine, then try again.';

interface CommandOptions {
  windowsHide: true;
  timeout: number;
  maxBuffer: number;
  env: NodeJS.ProcessEnv;
  signal?: AbortSignal;
}

type Execute = (
  file: string,
  args: string[],
  options: CommandOptions
) => Promise<{ stdout: string }>;

interface Dependencies {
  execFile?: Execute;
  env?: NodeJS.ProcessEnv;
  buildContext?: () => string;
  targetFile?: () => string;
}

interface Container {
  Id: string;
  NetworkSettings: { Ports: Record<string, { HostIp: string; HostPort: string }[] | null> };
  Config: { Labels: Record<string, string>; Env: string[]; Image: string };
  State: { Running: boolean; Paused?: boolean; Restarting?: boolean; Health?: { Status: string } };
}

class DesktopError extends Error {
  constructor(
    message: string,
    readonly state: 'error' | 'unavailable' = 'error'
  ) {
    super(message);
  }
}

function failure(error: unknown): SharedDesktopStatus {
  return error instanceof DesktopError
    ? { state: error.state, message: error.message }
    : {
        state: 'error',
        message: 'Could not inspect the shared desktop. Check the local Docker Engine.',
      };
}

function missingResource(error: unknown, kind: 'container' | 'image'): boolean {
  if (!error || typeof error !== 'object' || !('stderr' in error)) return false;
  const stderr = String(error.stderr);
  return /no such object:/i.test(stderr) || stderr.toLowerCase().includes(`no such ${kind}:`);
}

function localEndpoint(host: string): boolean {
  return (
    /^unix:\/\/\/[^/]/.test(host) ||
    /^npipe:\/\/\/\/\.\/pipe\/[\w.-]+$/i.test(host) ||
    /^tcp:\/\/(?:127\.0\.0\.1|\[::1\]|localhost):\d{1,5}$/i.test(host)
  );
}

// Docker can print multiple bindings, including an extra public IPv6 binding.
function desktopUrl(output: string, published: Container['NetworkSettings']['Ports']): string {
  for (const bindings of Object.values(published)) {
    if (bindings?.some((binding) => binding.HostIp !== '127.0.0.1' && binding.HostIp !== '::1')) {
      throw new DesktopError('The shared desktop must publish its ports on loopback only.');
    }
  }
  let port: string | undefined;
  for (const line of output.trim().split(/\r?\n/)) {
    const match = /^(127\.0\.0\.1|\[::1\]):([1-9]\d{0,4})$/.exec(line.trim());
    if (!match || Number(match[2]) > 65535) {
      throw new DesktopError('The shared desktop needs a valid loopback binding for port 6080.');
    }
    if (match[1] === '127.0.0.1') port = match[2];
  }
  const agrees = published['6080/tcp']?.some(
    (binding) => binding.HostIp === '127.0.0.1' && binding.HostPort === port
  );
  if (!port || !agrees)
    throw new DesktopError('The desktop port mapping changed. Refresh its status and try again.');
  return `ws://127.0.0.1:${port}`;
}

export function createSharedDesktopSandboxManager(deps: Dependencies = {}) {
  const execute = deps.execFile ?? promisify(execFile);
  const baseEnv = deps.env ?? process.env;
  const buildContext =
    deps.buildContext ??
    (() =>
      join(app.isPackaged ? process.resourcesPath : app.getAppPath(), 'docker', 'shared-desktop'));
  const owned = new Map<string, { id: string; env: NodeJS.ProcessEnv }>();
  let attached: { host: string; id: string } | undefined;
  let sessionHost: string | undefined;
  let starts = new AbortController();
  let pending:
    | { kind: 'start' | 'stop' | 'shutdown'; key: string; task: Promise<SharedDesktopStatus> }
    | undefined;

  const docker = async (
    env: NodeJS.ProcessEnv,
    args: string[],
    timeout = 10_000,
    signal?: AbortSignal
  ) => {
    const result = await execute('docker', args, {
      windowsHide: true,
      signal,
      timeout,
      maxBuffer: 4 * 1024 * 1024,
      env,
    });
    return result.stdout.trim();
  };

  async function localDocker() {
    const env = { ...baseEnv };
    try {
      const host =
        sessionHost ??
        (env.DOCKER_HOST && !env.DOCKER_CONTEXT
          ? env.DOCKER_HOST
          : await docker(env, ['context', 'inspect', '--format', '{{.Endpoints.docker.Host}}']));
      if (!localEndpoint(host)) {
        throw new DesktopError(
          'Select a local Docker context to use the shared desktop.',
          'unavailable'
        );
      }
      // Pin all subsequent commands (including cleanup) to this exact local daemon.
      delete env.DOCKER_CONTEXT;
      env.DOCKER_HOST = host;
      await docker(env, ['info', '--format', '{{.ServerVersion}}']);
      return env;
    } catch (error) {
      if (error instanceof DesktopError) throw error;
      throw new DesktopError(daemonUnavailable, 'unavailable');
    }
  }

  async function inspect(
    env: NodeJS.ProcessEnv,
    ref = SHARED_DESKTOP_NAME
  ): Promise<Container | null> {
    let output: string;
    try {
      output = await docker(env, ['container', 'inspect', ref]);
    } catch (error) {
      if (missingResource(error, 'container')) return null;
      throw error;
    }
    const [container] = JSON.parse(output) as Container[];
    if (
      !container ||
      !containerIdPattern.test(container.Id) ||
      typeof container.State?.Running !== 'boolean'
    ) {
      throw new DesktopError('Docker returned incomplete information for the shared desktop.');
    }
    if (container.Config?.Labels?.[managedLabel] !== '1') {
      throw new DesktopError(
        'The shared desktop container name is already used by another container.'
      );
    }
    return container;
  }

  async function connection(
    env: NodeJS.ProcessEnv,
    container: Container | null
  ): Promise<SharedDesktopStatus> {
    if (!container || !container.State.Running) {
      revokeTarget();
      sessionHost = undefined;
      return { state: 'stopped' };
    }
    const wsUrl = desktopUrl(
      await docker(env, ['port', SHARED_DESKTOP_NAME, '6080/tcp']),
      container.NetworkSettings.Ports
    );
    const entry = container.Config.Env?.find((value) => value.startsWith('VNC_PASSWORD='));
    const vncPassword = entry?.slice('VNC_PASSWORD='.length);
    if (!vncPassword || /[\r\n\0]/.test(vncPassword)) {
      throw new DesktopError('The desktop has no usable VNC password. Stop it and start it again.');
    }
    if (container.State.Paused || container.State.Health?.Status === 'unhealthy') {
      throw new DesktopError(
        'The desktop server is paused or unhealthy. Check the container in Docker.'
      );
    }
    if (container.State.Restarting || container.State.Health?.Status === 'starting') {
      revokeTarget();
      return { state: 'starting' };
    }
    // Bot processes can outlive a Docker context change and can have different
    // inherited environments. Give them the exact validated target, without VNC credentials.
    const host = env.DOCKER_HOST!;
    if (attached?.host !== host || attached.id !== container.Id) {
      const target = { host, id: container.Id };
      const path = deps.targetFile?.();
      if (path) {
        const temp = `${path}.${randomUUID()}.tmp`;
        try {
          writeFileSync(temp, JSON.stringify(target), { mode: 0o600, flag: 'wx' });
          renameSync(temp, path);
        } finally {
          rmSync(temp, { force: true });
        }
      }
      attached = target;
    }
    sessionHost = host;
    return { state: 'running', wsUrl, vncPassword };
  }

  function revokeTarget() {
    const path = deps.targetFile?.();
    if (path) rmSync(path, { force: true });
    attached = undefined;
  }

  async function ensureImage(env: NodeJS.ProcessEnv, image: string, signal: AbortSignal) {
    if (image !== SHARED_DESKTOP_IMAGE) return;
    try {
      await docker(env, ['image', 'inspect', image, '--format', '{{.Id}}']);
      return;
    } catch (error) {
      if (!missingResource(error, 'image'))
        throw new DesktopError('Could not inspect the local desktop image.');
    }
    const context = buildContext();
    if (!existsSync(join(context, 'Dockerfile'))) {
      throw new DesktopError(
        'The shared desktop Dockerfile is missing. Restore docker/shared-desktop or reinstall the app.'
      );
    }
    try {
      await docker(env, ['build', '-t', image, context], 600_000, signal);
    } catch {
      throw new DesktopError(
        'Could not build the desktop image. Check Docker and its access to Debian packages.'
      );
    }
  }

  async function remove(env: NodeJS.ProcessEnv, id: string) {
    try {
      await docker(env, ['rm', '-f', id], 30_000);
    } catch (error) {
      if (!missingResource(error, 'container'))
        throw new DesktopError('Could not remove the shared desktop. Try stopping it again.');
    }
    if (owned.get(env.DOCKER_HOST!)?.id === id) owned.delete(env.DOCKER_HOST!);
    if (attached && attached.host === env.DOCKER_HOST && attached.id === id) revokeTarget();
    if (sessionHost === env.DOCKER_HOST && !attached) sessionHost = undefined;
  }

  async function startDesktop(
    opts: SharedDesktopStartOptions,
    signal: AbortSignal
  ): Promise<SharedDesktopStatus> {
    if (signal.aborted) return { state: 'stopped' };
    const env = await localDocker();
    const image = opts.image ?? SHARED_DESKTOP_IMAGE;
    const resolution = opts.resolution ?? '1280x800';
    const prior = await inspect(env);
    if (prior?.State.Running) {
      if (
        (opts.image && prior.Config.Image !== image) ||
        (opts.resolution && !prior.Config.Env?.includes(`VNC_RESOLUTION=${resolution}`))
      ) {
        throw new DesktopError('Stop the running desktop before changing its image or resolution.');
      }
      return connection(env, prior);
    }
    await ensureImage(env, image, signal);
    if (signal.aborted) return { state: 'stopped' };
    if (prior) await remove(env, prior.Id);

    const instance = randomUUID();
    let startedId: string | undefined;
    try {
      const id = await docker(
        { ...env, VNC_PASSWORD: randomBytes(12).toString('hex') },
        [
          'run',
          '-d',
          '--rm',
          '--name',
          SHARED_DESKTOP_NAME,
          '--label',
          `${managedLabel}=1`,
          '--label',
          `${instanceLabel}=${instance}`,
          '-p',
          '127.0.0.1:0:6080',
          '-e',
          'VNC_PASSWORD',
          '-e',
          `VNC_RESOLUTION=${resolution}`,
          image,
        ],
        180_000,
        signal
      );
      if (!containerIdPattern.test(id)) throw new Error('Invalid container ID');
      startedId = id;
      owned.set(env.DOCKER_HOST!, { env, id });
      const deadline = Date.now() + 25_000;
      for (;;) {
        signal.throwIfAborted();
        const current = await inspect(env, id);
        if (!current?.State.Running)
          throw new DesktopError(
            'The desktop exited during startup. Check its image and entrypoint.'
          );
        const state = await connection(env, current);
        if (state.state !== 'starting') return state;
        if (Date.now() >= deadline)
          throw new DesktopError(
            'The desktop server did not become ready. Check its image and restart it.'
          );
        await delay(500, undefined, { signal });
      }
    } catch (error) {
      // A timeout can occur after Docker creates the container but before it returns its ID.
      // The per-attempt label also prevents deleting a competing app's container on a name collision.
      if (startedId) {
        await remove(env, startedId);
      } else {
        const remaining = await inspect(env).catch(() => null);
        if (remaining?.Config.Labels[instanceLabel] === instance) {
          owned.set(env.DOCKER_HOST!, { env, id: remaining.Id });
          await remove(env, remaining.Id);
        }
      }
      if (error instanceof DesktopError) throw error;
      throw new DesktopError(
        'Could not start the shared desktop. Verify the image is available to Docker and try again.'
      );
    }
  }

  async function stopDesktop(): Promise<SharedDesktopStatus> {
    const env = await localDocker();
    const container = await inspect(env);
    if (container) await remove(env, container.Id);
    else owned.delete(env.DOCKER_HOST!);
    return { state: 'stopped' };
  }

  async function stopOwned(): Promise<SharedDesktopStatus> {
    // These immutable IDs were returned by run or recovered using its per-attempt label.
    const outcomes = await Promise.allSettled(
      [...owned.values()].map(({ env, id }) => remove(env, id))
    );
    for (const outcome of outcomes) if (outcome.status === 'rejected') throw outcome.reason;
    return { state: 'stopped' };
  }

  function schedule(
    kind: 'start' | 'stop' | 'shutdown',
    run: () => Promise<SharedDesktopStatus>,
    key: string = kind
  ) {
    if (pending?.key === key) return pending.task;
    if (kind !== 'start') {
      starts.abort();
      starts = new AbortController();
    }
    const task = (pending?.task ?? Promise.resolve()).then(run).catch(failure);
    pending = { kind, key, task };
    void task.then(() => {
      if (pending?.task === task) pending = undefined;
    });
    return task;
  }

  async function status(): Promise<SharedDesktopStatus> {
    if (pending?.kind === 'start') return { state: 'starting' };
    try {
      await pending?.task;
      const env = await localDocker();
      return await connection(env, await inspect(env));
    } catch (error) {
      revokeTarget();
      return failure(error);
    }
  }
  return {
    status,
    async restoreTarget() {
      const path = deps.targetFile?.();
      if (!path || !existsSync(path)) return;
      // Reauthorize a survivor of an app crash before the gateway can use it.
      revokeTarget();
      await status();
    },
    async start(opts: SharedDesktopStartOptions = {}): Promise<SharedDesktopStatus> {
      if (
        !opts ||
        typeof opts !== 'object' ||
        Array.isArray(opts) ||
        (opts.image !== undefined &&
          (typeof opts.image !== 'string' || !SHARED_DESKTOP_IMAGE_PATTERN.test(opts.image))) ||
        (opts.resolution !== undefined &&
          (typeof opts.resolution !== 'string' ||
            !SHARED_DESKTOP_RESOLUTION_PATTERN.test(opts.resolution)))
      ) {
        return { state: 'error', message: 'Enter a valid Docker image and desktop resolution.' };
      }
      const options = { image: opts.image, resolution: opts.resolution };
      const { signal } = starts;
      return schedule(
        'start',
        async () => {
          try {
            return await startDesktop(options, signal);
          } catch (error) {
            if (signal.aborted) return { state: 'stopped' };
            throw error;
          }
        },
        JSON.stringify([options.image, options.resolution])
      );
    },
    stop: () => schedule('stop', stopDesktop),
    stopIfStarted: () => schedule('shutdown', stopOwned),
  };
}

export const sharedDesktopSandbox = createSharedDesktopSandboxManager({
  targetFile: () => join(app.getPath('userData'), SHARED_DESKTOP_TARGET_FILE),
});
