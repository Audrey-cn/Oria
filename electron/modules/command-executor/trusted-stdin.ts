import type { AgentToolContext } from '@oria/agent-core';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';

declare const trustedCommandStdinBrand: unique symbol;

export type TrustedCommandStdin = Readonly<{ [trustedCommandStdinBrand]: true }>;

export const RESTRICTED_NODE_STDIN_COMMAND = 'node --permission -';
export const DARWIN_RESTRICTED_NODE_PROFILE =
  '(version 1) (allow default) (deny network*) (deny signal)';
export const RESTRICTED_NODE_STDIN_ENV = Object.freeze({
  ELECTRON_RUN_AS_NODE: '1',
  PATH: '/usr/bin:/bin',
});

const issued = new WeakMap<object, { command: string; bytes: Buffer }>();
const CONTEXT_TRUSTED_STDIN = Symbol('newcc.trusted-command-stdin');

type TrustedStdinToolContext = AgentToolContext & {
  [CONTEXT_TRUSTED_STDIN]?: TrustedCommandStdin;
};

let restrictedNodeStdinProbe: boolean | null = null;

/**
 * True only when a restricted `node --permission -` child can actually run
 * sandboxed on this host. `sandbox-exec` is deprecated on recent macOS
 * releases: the binary may still exist while `sandbox_apply` fails with
 * EPERM, so we probe once per process instead of trusting `existsSync`.
 */
export function restrictedNodeStdinAvailable(): boolean {
  if (
    process.platform !== 'darwin' ||
    !process.allowedNodeEnvironmentFlags.has('--permission') ||
    !existsSync('/usr/bin/sandbox-exec')
  ) {
    return false;
  }
  if (restrictedNodeStdinProbe === null) {
    const probe = spawnSync(
      '/usr/bin/sandbox-exec',
      ['-p', DARWIN_RESTRICTED_NODE_PROFILE, process.execPath, '--permission', '-e', '0'],
      { env: RESTRICTED_NODE_STDIN_ENV, stdio: 'ignore', timeout: 5_000 }
    );
    restrictedNodeStdinProbe = probe.status === 0;
  }
  return restrictedNodeStdinProbe;
}

/** Mint a process-local, one-use stdin capability. The bytes never enter tool input or logs. */
export function issueTrustedCommandStdin(
  command: typeof RESTRICTED_NODE_STDIN_COMMAND,
  bytes: Buffer
): TrustedCommandStdin {
  const handle = Object.freeze({}) as TrustedCommandStdin;
  issued.set(handle, { command, bytes: Buffer.from(bytes) });
  return handle;
}

export function withTrustedCommandStdin(
  context: AgentToolContext,
  handle: TrustedCommandStdin | undefined
): AgentToolContext {
  return handle ? Object.assign({}, context, { [CONTEXT_TRUSTED_STDIN]: handle }) : context;
}

export function trustedCommandStdinFromContext(
  context: AgentToolContext
): TrustedCommandStdin | undefined {
  return (context as TrustedStdinToolContext)[CONTEXT_TRUSTED_STDIN];
}

/** Consume once and only for the exact fixed command approved by Tool Registry. */
export function consumeTrustedCommandStdin(
  handle: TrustedCommandStdin | undefined,
  command: string
): Buffer | undefined {
  if (!handle || typeof handle !== 'object') return undefined;
  const value = issued.get(handle);
  if (!value || value.command !== command) return undefined;
  issued.delete(handle);
  return Buffer.from(value.bytes);
}
