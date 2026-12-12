/**
 * Stateless SSH connection probe — the truthful half of Track A (P5).
 *
 * New CC has no remote Oria Core backend yet, so `connect` cannot open a real
 * tunnel session; instead it performs one real system-ssh handshake probe
 * (`ssh … exit 0`, the equivalent of the official no-mux `isAlive()`) and
 * reports the truthful outcome with a 5-class error taxonomy mirroring the
 * official `SSH_ERROR` categories. No ControlMaster, no sshpass, no mux —
 * password auth is fail-closed under `-o BatchMode=yes` and the password
 * never crosses IPC.
 */

import { spawn } from 'node:child_process';

import { resolveSshRoute, wslCommand, type WslRoute } from './target';
import type { SshConnection, SshErrorClass } from './types';

export interface SshProbeTarget {
  host: string;
  port: number;
  username: string;
  authMethod: SshConnection['authMethod'];
  keyPath?: string;
  useSshConfig?: boolean;
}

export type SshProbeResult =
  { ok: true } | { ok: false; errorClass: SshErrorClass; message: string };

export interface SshProbeDeps {
  /** Injectable spawner (FakeChild in tests); defaults to node:child_process. */
  spawn?: typeof spawn;
  resolveRoute?: typeof resolveSshRoute;
  /** Probe wall-clock budget; kills the child at the deadline. */
  timeoutMs?: number;
  signal?: AbortSignal;
  /** Injectable clock for tests. */
  now?: () => number;
}

// Windows OpenSSH needs handles opened with FILE_FLAG_OVERLAPPED. Ordinary
// pipes can stall its handshake or prevent exit after the last reply.
export const sshPipe = process.platform === 'win32' ? 'overlapped' : 'pipe';

const PROBE_TIMEOUT_MS = 15_000;

export function buildSshDestinationArgs(
  target: SshProbeTarget,
  options: readonly string[] = []
): string[] {
  const args = [
    '-o',
    'BatchMode=yes',
    '-o',
    'ConnectTimeout=10',
    // TOFU: accept a never-seen host key once; a CHANGED key must fail.
    '-o',
    'StrictHostKeyChecking=accept-new',
  ];
  if (target.useSshConfig) {
    // OpenSSH resolves User, Port, IdentityFile, and ProxyJump for the alias.
    return [...args, ...options, '--', target.host];
  }
  if (target.port && target.port !== 22) {
    args.push('-p', String(target.port));
  }
  if (target.authMethod === 'key' && target.keyPath) {
    args.push('-i', target.keyPath);
  }
  return [...args, ...options, '--', `${target.username}@${target.host}`];
}

/** Build the argv for a one-shot non-interactive probe. */
export function buildProbeArgs(target: SshProbeTarget, route?: WslRoute): string[] {
  const args = buildSshDestinationArgs(target, [
    '-T',
    '-S',
    'none',
    '-o',
    'ClearAllForwardings=yes',
    '-o',
    'PermitLocalCommand=no',
    '-o',
    'ForwardAgent=no',
    '-o',
    'ForwardX11=no',
    '-o',
    'RemoteCommand=none',
  ]);
  return [...args, ...(route ? [wslCommand(route, 'exit 0')] : ['exit', '0'])];
}

/**
 * Classify stderr + exit context. Q4 decision (Mac OpenSSH 10.5p1 verification,
 * 2026-11-15; design §1.3): a bare "Connection closed by …" is unreachable
 * only without authentication-phase or completed-kex evidence. Permission denied
 * wins over closes. Authenticated / NEWKEYS / interactive-session closes remain
 * unknown. kex_exchange_identification is pre-identification, NOT auth evidence.
 * This also reclassifies the Linux box DNS-proxy close fixture as unreachable.
 */
export function classifySshFailure(
  stderr: string,
  context: { timedOut?: boolean } = {}
): SshErrorClass {
  if (context.timedOut) return 'timeout';
  const text = stderr.toLowerCase();
  if (
    text.includes('host identification has changed') ||
    text.includes('offending') ||
    text.includes('host key verification failed')
  ) {
    return 'host-key-changed';
  }
  if (text.includes('permission denied')) return 'auth-failed';
  if (
    text.includes('connection refused') ||
    text.includes('no route to host') ||
    text.includes('could not resolve hostname') ||
    text.includes('network is unreachable')
  ) {
    return 'unreachable';
  }
  const progressed =
    /authenticated|authentication succeeded|authenticating to|authentications that can continue|next authentication method|ssh2_msg_(?:newkeys|service_accept)|entering interactive session|send_pubkey_test|offering public key/i.test(
      text
    );
  if (/connection closed by (?:remote host|[^\r\n]+ port \d+)/i.test(text) && !progressed) {
    return 'unreachable';
  }
  if (text.includes('operation timed out') || text.includes('connection timed out')) {
    return 'timeout';
  }
  return 'unknown';
}

function failureMessage(errorClass: SshErrorClass, stderrTail: string): string {
  switch (errorClass) {
    case 'auth-failed':
      return 'Authentication failed. Use an SSH key or agent (password authentication does not support non-interactive probes).';
    case 'host-key-changed':
      return 'The host key differs from the known record. If you have verified the host was reinstalled, manually remove its old known_hosts entry.';
    case 'timeout':
      return 'Connection timed out. Check that the host is online and the port is correct.';
    case 'unreachable':
      return 'Cannot reach the host. Check the address, network and port.';
    default:
      return stderrTail || 'Connection failed for an unknown reason.';
  }
}

export async function probeSshConnection(
  target: SshProbeTarget,
  deps: SshProbeDeps = {}
): Promise<SshProbeResult> {
  const spawnFn = deps.spawn ?? spawn;
  const timeoutMs = deps.timeoutMs ?? PROBE_TIMEOUT_MS;
  const signal = deps.signal;
  const cancelled = {
    ok: false,
    errorClass: 'unknown',
    message: 'Connection check cancelled.',
  } as const;
  if (signal?.aborted) return cancelled;

  // Password auth cannot complete a non-interactive BatchMode handshake.
  // Fail closed with a truthful class instead of hanging or prompting.
  if (target.authMethod === 'password') {
    return {
      ok: false,
      errorClass: 'auth-failed',
      message:
        'Password authentication does not support non-interactive probes (BatchMode). Use an SSH key or agent. Passwords are not stored or transmitted.',
    };
  }

  let route: WslRoute | undefined;
  try {
    route = await (deps.resolveRoute ?? resolveSshRoute)(buildSshDestinationArgs(target), signal);
  } catch {
    if (signal?.aborted) return cancelled;
    return {
      ok: false,
      errorClass: 'unknown',
      message: 'Cannot verify the SSH target. Check the alias and named WSL distribution.',
    };
  }
  if (signal?.aborted) return cancelled;
  return new Promise<SshProbeResult>((resolve) => {
    const child = spawnFn('ssh', buildProbeArgs(target, route), {
      stdio: ['ignore', 'ignore', sshPipe],
      shell: false,
    });
    let stderr = '';
    let settled = false;

    const finish = (result: SshProbeResult): boolean => {
      if (settled) return false;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      resolve(result);
      return true;
    };
    const abort = () => {
      if (finish(cancelled)) child.kill('SIGKILL');
    };
    // Resolve at the deadline without waiting for the killed child's exit.
    const timer = setTimeout(() => {
      if (finish({ ok: false, errorClass: 'timeout', message: failureMessage('timeout', '') })) {
        child.kill('SIGKILL');
      }
    }, timeoutMs);
    timer.unref?.();

    child.stderr.on('data', (chunk: Buffer) => {
      stderr = `${stderr}${chunk.toString('utf8')}`.slice(-8 * 1024);
    });
    child.once('error', (error: Error) => {
      finish({
        ok: false,
        errorClass: 'unknown',
        message: `ssh unavailable: ${error.message}`,
      });
    });
    child.once('exit', (code: number | null) => {
      if (settled) return;
      if (code === 0) {
        finish({ ok: true });
        return;
      }
      if (route && code === 125) {
        finish({
          ok: false,
          errorClass: 'unknown',
          message: 'WSL distribution, system or working directory did not match.',
        });
        return;
      }
      const errorClass = classifySshFailure(stderr);
      const stderrTail = stderr.trim().split('\n').slice(-3).join(' | ').slice(0, 480);
      finish({ ok: false, errorClass, message: failureMessage(errorClass, stderrTail) });
    });
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) abort();
  });
}
