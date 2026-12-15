import { execFile, spawn, type ChildProcess, type SpawnOptions } from 'node:child_process';
import { createConnection, createServer } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import type {
  CompanionBootstrapFailure,
  CompanionEndpoint,
  CompanionRemoteOs,
  CompanionScreenOptions,
  CompanionScreenStatus,
} from '../../shared/companion-screen';
import {
  companionEndpointKey,
  companionVncPort,
  managedVncPort,
} from '../../shared/companion-screen';
import { hostKeyOptions } from '../ssh/host-keys';
import { resolveSshRoute, wslCommand, type WslRoute } from '../ssh/target';
import { listLocalSshConfigHosts } from './companion-ssh-config';
import { companionScreenOptionsSchema, companionVncBootstrapSchema } from './ipc-schemas';
import { companionVncSetup } from './companion-vnc-setup';
import { createCompanionVncVault } from './companion-vnc-vault';
import {
  newRemoteVncCredential,
  readRemoteVncCredential,
  remoteVncCommand,
  type RemoteVncAction,
} from './companion-vnc-remote';
import { startRfbWsBridge } from './rfb-ws-bridge';

export { listLocalSshConfigHosts } from './companion-ssh-config';
export { companionEndpointSchema, companionScreenOptionsSchema } from './ipc-schemas';

type Bridge = Awaited<ReturnType<typeof startRfbWsBridge>>;
type Spawn = (file: string, args: string[], options: SpawnOptions) => ChildProcess;
interface CommandOptions {
  shell: false;
  windowsHide: true;
  timeout: number;
  maxBuffer: number;
  signal: AbortSignal;
  encoding: 'utf8';
  stdin?: string;
}
type Execute = (
  file: string,
  args: string[],
  options: CommandOptions
) => Promise<{ stdout: string }>;

const exec = promisify(execFile);
const nativeExec: Execute = (file, args, { stdin, ...options }) => {
  const task = exec(file, args, { ...options, killSignal: 'SIGKILL' });
  task.child.stdin?.on('error', () => {}); // The peer can exit before consuming input.
  task.child.stdin?.end(stdin);
  return task;
};

interface Dependencies {
  vault?: ReturnType<typeof createCompanionVncVault>;
  sshConfigHome?: string;
  spawn?: Spawn;
  execFile?: Execute;
  localPort?: () => Promise<number>;
  probeRfb?: (port: number, signal: AbortSignal) => Promise<boolean>;
  startBridge?: typeof startRfbWsBridge;
}

async function allocateLoopbackPort(): Promise<number> {
  const server = createServer();
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      server.close((error) => {
        if (error || !address || typeof address === 'string') reject(error ?? new Error('No port'));
        else resolve(address.port);
      });
    });
  });
}

function banner(port: number, signal: AbortSignal, timeout: number): Promise<boolean> {
  signal.throwIfAborted();
  return new Promise((resolve) => {
    const socket = createConnection({ host: '127.0.0.1', port, signal });
    const finish = (ok: boolean) => {
      clearTimeout(timer);
      socket.destroy();
      resolve(ok);
    };
    const timer = setTimeout(() => finish(false), timeout);
    const header = Buffer.alloc(12);
    let length = 0;
    socket.on('data', (bytes: Buffer) => {
      length += bytes.copy(header, length, 0, header.length - length);
      if (length === header.length) finish(/^RFB \d{3}\.\d{3}\n$/.test(header.toString('latin1')));
    });
    socket.once('error', () => finish(false));
    socket.once('close', () => finish(false));
  });
}

async function probeRfb(port: number, signal: AbortSignal): Promise<boolean> {
  const deadline = Date.now() + 3000;
  do {
    if (await banner(port, signal, Math.max(1, deadline - Date.now()))) return true;
    await delay(100, undefined, { signal });
  } while (Date.now() < deadline);
  return false;
}

function sshArgs(options: CompanionScreenOptions) {
  // Target-only args so `ssh -G` resolves the user's own known_hosts / StrictHostKeyChecking.
  const resolveArgs = [
    ...(options.port !== undefined ? ['-p', String(options.port)] : []),
    ...(options.keyPath ? ['-i', options.keyPath] : []),
    '--',
    options.user ? `${options.user}@${options.host}` : options.host,
  ];
  const args = [
    '-T',
    '-S',
    'none',
    '-o',
    'IgnoreUnknown=ForkAfterAuthentication',
    '-o',
    'ForkAfterAuthentication=no',
    '-o',
    'BatchMode=yes',
    ...hostKeyOptions(resolveArgs),
    '-o',
    'ConnectTimeout=10',
    '-o',
    'ServerAliveInterval=15',
    '-o',
    'ServerAliveCountMax=3',
    '-o',
    'PermitLocalCommand=no',
    '-o',
    'ForwardAgent=no',
    '-o',
    'ForwardX11=no',
    '-o',
    'RemoteCommand=none',
  ];
  if (options.port !== undefined) args.push('-p', String(options.port));
  if (options.keyPath) args.push('-i', options.keyPath);
  return args;
}

const tunnelError = 'The SSH tunnel closed. Check the companion address and SSH connection.';
const forwardingError =
  'SSH port forwarding was refused. Check the companion SSH server’s forwarding settings.';
function sshFailure(stderr: string): string {
  if (/tailscale ssh requires|login\.tailscale\.com\/a\//i.test(stderr))
    return 'Tailscale SSH requires a browser approval check. Switch the Tailscale ACL to accept, or connect via sshd on port 8022.';
  if (/permission denied|authentication failed|too many authentication failures/i.test(stderr))
    return 'SSH authentication failed. Check the SSH user, identity file and agent.';
  if (/remote host identification has changed|offending .* key/i.test(stderr))
    return 'SSH host key changed. The connection was refused because the companion host may have been replaced or intercepted. Verify the host key with your SSH client.';
  if (/host key verification failed/i.test(stderr))
    return 'SSH host key is not trusted yet. Confirm its fingerprint in Settings → Workspace & Development → SSH remote host management, then retry.';
  if (
    /address already in use|cannot listen to port|could not request local forwarding/i.test(stderr)
  )
    return 'SSH could not bind the local tunnel port. Reconnect to select another port.';
  if (/connection refused/i.test(stderr))
    return 'SSH connection was refused. Check that sshd is running and the SSH port (22 or 8022) is correct.';
  if (/no route to host|network is unreachable|could not resolve hostname/i.test(stderr))
    return 'Could not reach the companion host. Check network or Tailscale connectivity and host address.';
  if (/operation timed out|connection timed out/i.test(stderr))
    return 'SSH connection timed out. Check that the companion host is online and reachable.';
  return tunnelError;
}

function openTunnel(
  launch: Spawn,
  args: string[],
  port: number,
  signal: AbortSignal,
  onFailure: (message: string) => void,
  onDrop: (message: string) => void
) {
  const child = launch('ssh', args, {
    shell: false,
    windowsHide: true,
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  let stderr = '';
  let expectedListener = false;
  let windowsServer = false;
  let exited = false;
  let forceStop: ReturnType<typeof setTimeout> | undefined;
  const stop = () => {
    if (exited) return;
    child.kill();
    forceStop = setTimeout(() => {
      if (!exited) child.kill('SIGKILL');
    }, 750);
    forceStop.unref?.();
  };
  signal.addEventListener('abort', stop, { once: true });
  const closed = new Promise<void>((resolve) => {
    child.once('close', () => {
      exited = true;
      clearTimeout(forceStop);
      signal.removeEventListener('abort', stop);
      resolve();
      if (!signal.aborted) onDrop(sshFailure(stderr));
    });
  });
  child.once('error', (error: NodeJS.ErrnoException) => {
    if (!signal.aborted)
      onDrop(error.code === 'ENOENT' ? 'OpenSSH was not found on this device.' : tunnelError);
  });
  const ready = new Promise<boolean>((resolve, reject) => {
    const abort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(
      () => onFailure('Timed out waiting for the SSH tunnel to open.'),
      12_000
    );
    signal.addEventListener('abort', abort, { once: true });
    child.stderr?.on('data', (bytes: Buffer) => {
      const output = stderr + bytes.toString();
      stderr = output.slice(-8192);
      // With ProxyJump, the destination's banner follows the jump host's banner.
      const banners = output.matchAll(
        /^debug1: Remote protocol version 2\.0, remote software version (.+)\r?\n/gm
      );
      for (const banner of banners) windowsServer = /^OpenSSH_for_Windows/i.test(banner[1]);
      expectedListener ||= output.includes(
        `debug1: Local forwarding listening on 127.0.0.1 port ${port}.`
      );
      // OpenSSH enters its client loop after authentication and the local forward bind.
      // A TCP listener alone could belong to another process racing the ephemeral port.
      if (/(?:^|\n)debug1: Entering interactive session\.\r?(?:\n|$)/.test(output)) {
        if (!expectedListener) {
          onFailure(
            'OpenSSH did not start the requested loopback forward. Check the SSH host configuration.'
          );
          return;
        }
        clearTimeout(timer);
        signal.removeEventListener('abort', abort);
        resolve(windowsServer);
      }
      if (!signal.aborted && /open failed: administratively prohibited/i.test(stderr))
        onFailure(forwardingError);
    });
  });
  return {
    ready,
    closed,
    alive: () => !exited && !child.killed && child.exitCode == null && child.signalCode == null,
  };
}

type RemoteResult = { output: string; failure?: CompanionBootstrapFailure };

function remoteReader(execute: Execute, args: string[], destination: string, signal: AbortSignal) {
  return async (command: string[], timeout = 12_000, stdin?: string): Promise<RemoteResult> => {
    signal.throwIfAborted();
    try {
      const { stdout } = await execute(
        'ssh',
        [...args, '-o', 'ClearAllForwardings=yes', '--', destination, ...command],
        {
          shell: false,
          windowsHide: true,
          timeout,
          maxBuffer: 64 * 1024,
          signal,
          encoding: 'utf8',
          ...(stdin !== undefined ? { stdin } : {}),
        }
      );
      return { output: stdout.trim() };
    } catch (error) {
      signal.throwIfAborted();
      const { stderr, killed } = (error ?? {}) as { stderr?: string; killed?: boolean };
      // Classify expected failures without exposing remote output or command arguments.
      const detail = stderr ?? '';
      if (killed || /ORIA_VNC_FAILURE=timeout|timed? out|timeout/i.test(detail))
        return { output: '', failure: 'timeout' };
      if (
        /ORIA_VNC_FAILURE=permission|permission denied|access is denied|sudo:.*(?:password|required|not allowed)/i.test(
          detail
        )
      )
        return { output: '', failure: 'permission' };
      if (/ORIA_VNC_FAILURE=download|failed to fetch|could not resolve/i.test(detail))
        return { output: '', failure: 'download' };
      if (/ORIA_VNC_FAILURE=desktop/i.test(detail)) return { output: '', failure: 'desktop' };
      return { output: '', failure: 'install' };
    }
  };
}

async function remoteOs(
  read: ReturnType<typeof remoteReader>,
  windowsServer: boolean,
  distro?: string
): Promise<CompanionRemoteOs> {
  if (distro !== undefined) return 'linux';
  if (windowsServer) return 'windows';
  const { output: uname } = await read(['uname', '-s']);
  if (/^Linux\s*$/im.test(uname)) return 'linux';
  if (/^Darwin\s*$/im.test(uname)) return 'darwin';
  if (/^(MINGW|MSYS|CYGWIN)/im.test(uname)) return 'windows';
  const { output: windows } = await read(['cmd.exe', '/d', '/c', 'ver']);
  return /Microsoft Windows/i.test(windows) ? 'windows' : 'unknown';
}

interface Session {
  controller: AbortController;
  providedPassword?: string;
  managedCredentialCleared?: boolean;
  tunnelAlive?: () => boolean;
  task?: Promise<void>;
  tunnelClosed?: Promise<void>;
  bridge?: Bridge;
  closing?: Promise<void>;
}

function closeSession(session: Session): Promise<void> {
  session.controller.abort();
  // An in-flight bridge may finish listening after cancellation. Wait for acquisition
  // before releasing it so disconnect resolves after every owned resource is closed.
  return (session.closing ??= (async () => {
    await session.task;
    await Promise.all([session.tunnelClosed, session.bridge?.close()]);
    session.bridge = undefined;
  })());
}

export function createCompanionScreenManager(deps: Dependencies = {}) {
  const vault = deps.vault ?? createCompanionVncVault();
  const manualPasswords = new Map<string, string>();
  let active: Session | undefined;
  let cached:
    | { key: string; bindingKey: string; os: CompanionRemoteOs; managedPassword?: string }
    | undefined;
  let snapshot: CompanionScreenStatus = { state: 'disconnected' };
  let drained: Promise<void> = Promise.resolve();

  async function open(
    input: CompanionScreenOptions,
    setup?: Extract<CompanionScreenStatus, { state: 'needs_vnc_setup' }>,
    recovering = false
  ): Promise<CompanionScreenStatus> {
    const parsed = companionScreenOptionsSchema.safeParse(input);
    if (!parsed.success) throw new Error('Invalid companion screen options.');
    const { vncPassword, ...requested } = parsed.data;
    const bindingKey = companionEndpointKey(requested);
    let endpoint: CompanionEndpoint & { bindingKey?: string } = requested;
    // An omitted SSH port honors the alias's config, even if its public binding defaults to 22.
    const sameEndpoint =
      snapshot.state !== 'disconnected' &&
      companionEndpointKey(snapshot) === bindingKey &&
      snapshot.port === requested.port;
    if (!sameEndpoint) cached = undefined;
    if (!recovering && !setup && sameEndpoint && active && !active.controller.signal.aborted) {
      if (snapshot.state === 'connected' && active.tunnelAlive?.() && active.bridge) {
        if (vncPassword && vncPassword !== snapshot.vncPassword) {
          active.providedPassword = vncPassword;
          snapshot = { ...snapshot, vncPassword };
        }
        return snapshot;
      }
      if (
        snapshot.state === 'connecting' &&
        (!vncPassword || vncPassword === active.providedPassword)
      )
        return finishOpen(active);
    }
    const prior = active ? closeSession(active) : drained;
    const session: Session = { controller: new AbortController(), providedPassword: vncPassword };
    const signal = session.controller.signal;
    active = session;
    snapshot = { state: 'connecting', ...endpoint };
    const fail = (message: string) => {
      if (active !== session || signal.aborted) return;
      cached = undefined;
      snapshot = { state: 'error', ...endpoint, message };
      void closeSession(session);
    };
    session.task = (async () => {
      try {
        await prior;
        signal.throwIfAborted();
        let distro = setup?.wslDistro ?? requested.wslDistro;
        let route: WslRoute | undefined;
        if (deps.sshConfigHome === undefined) {
          const destination = requested.user
            ? `${requested.user}@${requested.host}`
            : requested.host;
          const flags = sshArgs(requested);
          flags.splice(flags.indexOf('RemoteCommand=none') - 1, 2);
          route = await resolveSshRoute([...flags, '--', destination], signal);
          if (distro !== undefined && route && distro !== route.distro) {
            fail('The SSH alias now points to another WSL distribution. Check the device binding.');
            return;
          }
          distro ??= route?.distro;
        } else if (!setup && distro === undefined) {
          const hosts = await listLocalSshConfigHosts(deps.sshConfigHome, [
            {
              alias: requested.host,
              host: requested.host,
              user: requested.user ?? '',
              port: requested.port ?? 22,
              keyPath: requested.keyPath ?? '',
            },
          ]);
          distro = hosts.find(
            ({ alias }) => alias.toLowerCase() === requested.host.toLowerCase()
          )?.wslDistro;
        }
        signal.throwIfAborted();
        const port = companionVncPort({ ...requested, wslDistro: distro });
        if (distro !== undefined) {
          endpoint = { ...requested, wslDistro: distro, remoteVncPort: port };
          // A saved Windows-default binding must still own its resolved WSL tunnel.
          if (requested.wslDistro === undefined) endpoint.bindingKey = bindingKey;
          snapshot = { state: 'connecting', ...endpoint };
        }
        const localPort = await (deps.localPort ?? allocateLoopbackPort)();
        signal.throwIfAborted();
        const destination = endpoint.user ? `${endpoint.user}@${endpoint.host}` : endpoint.host;
        const args = sshArgs(endpoint);
        const tunnel = openTunnel(
          deps.spawn ?? spawn,
          [
            ...args,
            '-N',
            '-v',
            '-o',
            'ExitOnForwardFailure=yes',
            '-o',
            'GatewayPorts=no',
            '-L',
            `127.0.0.1:${localPort}:127.0.0.1:${port}`,
            '--',
            destination,
          ],
          localPort,
          signal,
          fail,
          (message) => {
            if (active !== session || signal.aborted) return;
            if (snapshot.state === 'connected' && !recovering) {
              void open({ ...requested, vncPassword: session.providedPassword }, undefined, true);
            } else {
              fail(message);
            }
          }
        );
        session.tunnelClosed = tunnel.closed;
        session.tunnelAlive = tunnel.alive;
        const windowsServer = await tunnel.ready;
        signal.throwIfAborted();
        const read = remoteReader(deps.execFile ?? nativeExec, args, destination, signal);
        const probe = () => (deps.probeRfb ?? probeRfb)(localPort, signal);
        if (distro !== undefined) {
          const check = wslCommand(route ?? { distro, cwd: '~' }, 'echo ORIA_WSL_VERIFIED');
          const verified = await read([check]);
          if (verified.output !== 'ORIA_WSL_VERIFIED') {
            fail(
              'Could not verify the Linux system, WSL distribution and working directory. Check the SSH alias.'
            );
            return;
          }
        }
        // An SSH alias can resolve to a different WSL distro on the next handshake.
        const key = companionEndpointKey({ ...requested, wslDistro: distro });
        if (cached?.key !== key) cached = undefined;
        const [initiallyAvailable, os] = await Promise.all([
          probe(),
          cached?.os ?? remoteOs(read, windowsServer, distro),
        ]);
        signal.throwIfAborted();
        if (!cached && os !== 'unknown') cached = { key, bindingKey, os };
        let available = initiallyAvailable;
        let managedPassword = cached?.managedPassword;
        let bootstrapFailure: CompanionBootstrapFailure | undefined;
        const runRemote = async (
          action: RemoteVncAction,
          timeout?: number,
          input?: string
        ): Promise<RemoteResult> => {
          const command = remoteVncCommand(os, action, input, port, distro);
          return command ? read(command.args, timeout, command.stdin) : { output: '' };
        };
        signal.throwIfAborted();
        if (!available && managedVncPort(os, port)) {
          if (setup && (os === 'linux' || os === 'windows')) {
            if (cached) cached.managedPassword = undefined;
            snapshot = { state: 'connecting', ...endpoint, phase: 'deploying' };
            const generated = newRemoteVncCredential();
            const { output, failure } = await runRemote(
              'bootstrap',
              60_000,
              os === 'windows' ? generated.encoded : generated.password
            );
            if (/(?:^|\n)ORIA_VNC_READY\r?(?:\n|$)/.test(output)) {
              available = await probe();
              signal.throwIfAborted();
              if (available) managedPassword = generated.password;
            }
            if (!available) bootstrapFailure = failure ?? 'desktop';
          } else if (!setup && os !== 'unknown') {
            snapshot = { state: 'connecting', ...endpoint, phase: 'waking' };
            await runRemote('wake');
            available = await probe();
          } else {
            if (setup) bootstrapFailure = 'install';
          }
        }
        signal.throwIfAborted();
        if (!available) {
          snapshot = {
            state: 'needs_vnc_setup',
            ...endpoint,
            remoteOs: os,
            setupGuide: companionVncSetup(os, port, distro),
            ...(bootstrapFailure ? { bootstrapFailed: true, bootstrapFailure } : {}),
          };
          return;
        }
        if (
          !session.providedPassword &&
          !managedPassword &&
          !session.managedCredentialCleared &&
          managedVncPort(os, port) &&
          (os === 'linux' || os === 'windows')
        ) {
          let credential = await runRemote('credential', 20_000);
          if (credential.failure !== undefined) {
            await delay(400, undefined, { signal });
            credential = await runRemote('credential', 20_000);
          }
          managedPassword =
            os === 'windows'
              ? readRemoteVncCredential(credential.output)
              : /^ORIA_VNC_PASSWORD=([A-Za-z0-9_-]{8})\r?$/m.exec(credential.output)?.[1];
          signal.throwIfAborted();
        }
        signal.throwIfAborted();
        const startBridgeFn = deps.startBridge ?? startRfbWsBridge;
        const [bridge] = await Promise.all([
          os === 'darwin'
            ? startBridgeFn(localPort, { singleClient: true })
            : startBridgeFn(localPort),
          os === 'darwin'
            ? read(['caffeinate -u -t 2 >/dev/null 2>&1 || true'], 2_000).catch(() => undefined)
            : Promise.resolve(undefined),
        ]);
        session.bridge = bridge;
        signal.throwIfAborted();
        if (session.managedCredentialCleared) managedPassword = undefined;
        if (cached && managedPassword) cached.managedPassword = managedPassword;
        const password =
          session.providedPassword ||
          managedPassword ||
          (manualPasswords.get(bindingKey) ?? vault.get(bindingKey));
        snapshot = {
          state: 'connected',
          ...endpoint,
          remoteOs: os,
          wsUrl: session.bridge.wsUrl,
          vncPassword: password ?? null,
        };
      } catch {
        fail('Could not open the local companion screen connection. Check SSH and reconnect.');
      }
    })();
    return finishOpen(session);
  }

  async function finishOpen(session: Session): Promise<CompanionScreenStatus> {
    await session.task;
    const result = currentStatus();
    if (active !== session || result.state !== 'connected') await closeSession(session);
    return active === session ? currentStatus() : { state: 'disconnected' };
  }

  async function bootstrapRemoteVnc(endpoint: CompanionEndpoint): Promise<CompanionScreenStatus> {
    const parsed = companionVncBootstrapSchema.safeParse(endpoint);
    if (!parsed.success) throw new Error('Invalid companion endpoint.');
    if (
      snapshot.state !== 'needs_vnc_setup' ||
      (snapshot.remoteOs !== 'linux' && snapshot.remoteOs !== 'windows') ||
      !managedVncPort(snapshot.remoteOs, companionVncPort(snapshot)) ||
      companionEndpointKey(snapshot) !== companionEndpointKey(parsed.data)
    )
      throw new Error('Connect to the companion over SSH before deploying screen sharing.');
    return open(parsed.data, snapshot);
  }

  function currentStatus(): CompanionScreenStatus {
    return snapshot;
  }

  function matchesSnapshotEndpoint(
    current: Exclude<CompanionScreenStatus, { state: 'disconnected' }>,
    endpoint: CompanionEndpoint
  ): boolean {
    const requestedKey = companionEndpointKey(endpoint);
    if (companionEndpointKey(current) === requestedKey) return true;
    const resolvedKey = companionEndpointKey({
      host: current.host,
      user: current.user,
      port: current.port,
      keyPath: current.keyPath,
      remoteVncPort: current.remoteVncPort,
      wslDistro: current.wslDistro,
    });
    return resolvedKey === requestedKey;
  }

  function saveCredential(
    endpoint: CompanionEndpoint,
    password: string,
    remember: boolean
  ): boolean {
    const matchesActive =
      !!active && snapshot.state === 'connected' && matchesSnapshotEndpoint(snapshot, endpoint);
    const key =
      matchesActive && snapshot.state === 'connected'
        ? companionEndpointKey(snapshot)
        : companionEndpointKey(endpoint);
    manualPasswords.set(key, password);
    if (matchesActive && active && snapshot.state === 'connected') {
      active.providedPassword = password;
      snapshot = { ...snapshot, vncPassword: password };
    }
    return !remember || vault.set(key, password);
  }

  function clearCredential(endpoint: CompanionEndpoint): boolean {
    const matchesActive =
      !!active && snapshot.state !== 'disconnected' && matchesSnapshotEndpoint(snapshot, endpoint);
    const key =
      matchesActive && snapshot.state !== 'disconnected'
        ? companionEndpointKey(snapshot)
        : companionEndpointKey(endpoint);
    manualPasswords.delete(key);
    if (cached?.bindingKey === key) cached.managedPassword = undefined;
    if (matchesActive && active && snapshot.state !== 'disconnected') {
      active.providedPassword = undefined;
      active.managedCredentialCleared = true;
      if (snapshot.state === 'connected') snapshot = { ...snapshot, vncPassword: null };
    }
    try {
      vault.delete(key);
      return true;
    } catch {
      return false;
    }
  }

  async function disconnect(expected?: CompanionEndpoint): Promise<CompanionScreenStatus> {
    // A stale drawer may be removing its binding after another host acquired the tunnel.
    const ownsEndpoint = () =>
      !expected ||
      snapshot.state === 'disconnected' ||
      companionEndpointKey(snapshot) === companionEndpointKey(expected);
    if (!ownsEndpoint()) return { state: 'disconnected' };
    const session = active;
    active = undefined;
    cached = undefined;
    snapshot = { state: 'disconnected' };
    if (session) drained = closeSession(session);
    await drained;
    return ownsEndpoint() ? currentStatus() : { state: 'disconnected' };
  }

  return {
    status: currentStatus,
    connect: (input: CompanionScreenOptions) => open(input),
    disconnect,
    bootstrapRemoteVnc,
    saveCredential,
    clearCredential,
  };
}

export const companionScreenManager = createCompanionScreenManager();
