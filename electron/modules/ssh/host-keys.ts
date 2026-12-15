/**
 * SSH host-key trust (explicit TOFU).
 *
 * Every Oria-launched ssh (probe, workspace transport, engine, companion tunnel) runs with
 * `StrictHostKeyChecking=yes` and two known_hosts files: the Oria-managed file below, which
 * is written ONLY after the user confirms a fingerprint, then the user's own
 * `~/.ssh/known_hosts`, which is only ever read. Hosts the user (or an earlier
 * `accept-new` run) already trusted therefore keep working with no prompt.
 */

import { execFile, type ExecFileException } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

export const SSH_KNOWN_HOSTS_ENV = 'ORIA_SSH_KNOWN_HOSTS_FILE';

export interface HostKeyEntry {
  keyType: string;
  /** `SHA256:` + unpadded base64, the same form `ssh-keygen -lf` prints. */
  fingerprint: string;
}

export interface HostKeyInfo {
  /** Name the user recognises (resolved HostName). */
  host: string;
  port: number;
  /** Primary entry shown first (ed25519 preferred). */
  keyType: string;
  fingerprint: string;
  /** Every key the server offered; trusting writes exactly the confirmed ones. */
  keys: HostKeyEntry[];
}

export interface ScannedKey extends HostKeyEntry {
  blob: string;
}

export type CaptureFn = (
  file: string,
  args: string[],
  options: { timeoutMs: number; signal?: AbortSignal }
) => Promise<{ code: number; stdout: string; stderr: string }>;

const KEY_PREFERENCE = ['ssh-ed25519', 'ecdsa-sha2-nistp256', 'ecdsa-sha2-nistp384', 'ssh-rsa'];

export function oriaKnownHostsPathFor(userDataPath: string): string {
  return path.join(userDataPath, 'ssh', 'known_hosts');
}

/** Create the managed file's directory and publish its path to ssh callers and the engine. */
export function configureOriaKnownHosts(
  userDataPath: string,
  env: NodeJS.ProcessEnv = process.env
): string {
  const file = oriaKnownHostsPathFor(userDataPath);
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  env[SSH_KNOWN_HOSTS_ENV] = file;
  return file;
}

export function oriaKnownHostsFile(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const value = env[SSH_KNOWN_HOSTS_ENV]?.trim();
  return value && !value.includes('"') ? value : undefined;
}

/** The `UserKnownHostsFile=` option: Oria-managed file first, then the user's read-only default. */
export function knownHostsOption(env: NodeJS.ProcessEnv = process.env): string {
  const managed = oriaKnownHostsFile(env);
  const files = [...(managed ? [managed.replaceAll('\\', '/')] : []), '~/.ssh/known_hosts'];
  return `UserKnownHostsFile=${files.map((file) => `"${file}"`).join(' ')}`;
}

export function fingerprintOf(blobBase64: string): string {
  const digest = createHash('sha256').update(Buffer.from(blobBase64, 'base64')).digest('base64');
  return `SHA256:${digest.replace(/=+$/, '')}`;
}

/** Parse `ssh-keyscan` output (`host keytype base64` lines, `#` comments). */
export function parseKeyscan(stdout: string): ScannedKey[] {
  const found = new Map<string, ScannedKey>();
  for (const line of stdout.split(/\r?\n/)) {
    if (!line || line.startsWith('#')) continue;
    const [, keyType, blob] = line.trim().split(/\s+/);
    if (!keyType || !blob || !/^[A-Za-z0-9+/]+={0,2}$/.test(blob)) continue;
    if (!/^(ssh-|ecdsa-sha2-|sk-)/.test(keyType)) continue;
    found.set(`${keyType} ${blob}`, { keyType, blob, fingerprint: fingerprintOf(blob) });
  }
  const rank = (type: string) => {
    const index = KEY_PREFERENCE.indexOf(type);
    return index === -1 ? KEY_PREFERENCE.length : index;
  };
  return [...found.values()].sort((a, b) => rank(a.keyType) - rank(b.keyType));
}

export function toHostKeyInfo(host: string, port: number, keys: ScannedKey[]): HostKeyInfo {
  const [primary] = keys;
  return {
    host,
    port,
    keyType: primary.keyType,
    fingerprint: primary.fingerprint,
    keys: keys.map(({ keyType, fingerprint }) => ({ keyType, fingerprint })),
  };
}

export const defaultCapture: CaptureFn = (file, args, { timeoutMs, signal }) =>
  new Promise((resolve, reject) => {
    execFile(
      file,
      args,
      { timeout: timeoutMs, signal, windowsHide: true, maxBuffer: 1024 * 1024 },
      (error: ExecFileException | null, stdout, stderr) => {
        if (error && typeof error.code !== 'number') {
          reject(error);
          return;
        }
        resolve({ code: typeof error?.code === 'number' ? error.code : 0, stdout, stderr });
      }
    );
  });

export interface HostKeyLookup {
  /** Name OpenSSH stores/looks up in known_hosts (HostKeyAlias, else HostName). */
  lookupName: string;
  port: number;
}

/** Resolve the real HostName/Port/HostKeyAlias for a destination (alias-aware) via `ssh -G`. */
export async function resolveHostKeyLookup(
  destinationArgs: readonly string[],
  deps: { capture?: CaptureFn; signal?: AbortSignal } = {}
): Promise<HostKeyLookup | undefined> {
  const { code, stdout } = await (deps.capture ?? defaultCapture)(
    'ssh',
    ['-G', ...destinationArgs],
    { timeoutMs: 5_000, signal: deps.signal }
  );
  if (code !== 0) return undefined;
  const config = new Map<string, string>();
  for (const line of stdout.split(/\r?\n/)) {
    const space = line.indexOf(' ');
    if (space > 0 && !config.has(line.slice(0, space)))
      config.set(line.slice(0, space), line.slice(space + 1).trim());
  }
  const lookupName = config.get('hostkeyalias') || config.get('hostname');
  const port = Number(config.get('port') ?? 22);
  if (!lookupName || !Number.isInteger(port) || port < 1 || port > 65535) return undefined;
  return { lookupName, port };
}

export async function scanHostKeys(
  lookup: HostKeyLookup,
  deps: { capture?: CaptureFn; signal?: AbortSignal; timeoutMs?: number } = {}
): Promise<ScannedKey[]> {
  const { stdout } = await (deps.capture ?? defaultCapture)(
    'ssh-keyscan',
    ['-T', '5', '-p', String(lookup.port), '--', lookup.lookupName],
    { timeoutMs: deps.timeoutMs ?? 8_000, signal: deps.signal }
  );
  return parseKeyscan(stdout);
}

/** Look up and scan the key for an ssh destination; undefined when nothing could be read. */
export async function discoverHostKey(
  destinationArgs: readonly string[],
  deps: { capture?: CaptureFn; signal?: AbortSignal } = {}
): Promise<HostKeyInfo | undefined> {
  try {
    const lookup = await resolveHostKeyLookup(destinationArgs, deps);
    if (!lookup) return undefined;
    const keys = await scanHostKeys(lookup, deps);
    return keys.length ? toHostKeyInfo(lookup.lookupName, lookup.port, keys) : undefined;
  } catch {
    return undefined;
  }
}

export function knownHostsToken(host: string, port: number): string {
  return port === 22 ? host : `[${host}]:${port}`;
}

export class HostKeyTrustError extends Error {
  constructor(
    readonly reason: 'unavailable' | 'changed' | 'invalid',
    message: string
  ) {
    super(message);
    this.name = 'HostKeyTrustError';
  }
}

const HOST_PATTERN = /^[A-Za-z0-9._:-]{1,255}$/;
const FINGERPRINT_PATTERN = /^SHA256:[A-Za-z0-9+/]{43}$/;

/**
 * Persist the keys the user confirmed. The server is scanned again and every confirmed
 * fingerprint must still be offered, so a key swapped between "show" and "trust" is refused.
 */
export async function trustHostKey(
  request: { host: string; port: number; fingerprints: readonly string[] },
  deps: { file: string; capture?: CaptureFn; signal?: AbortSignal }
): Promise<{ written: number }> {
  const { host, port, fingerprints } = request;
  if (
    !HOST_PATTERN.test(host) ||
    host.startsWith('-') ||
    !Number.isInteger(port) ||
    port < 1 ||
    port > 65535 ||
    fingerprints.length === 0 ||
    !fingerprints.every((value) => FINGERPRINT_PATTERN.test(value))
  ) {
    throw new HostKeyTrustError('invalid', 'Invalid host key request.');
  }
  const scanned = await scanHostKeys({ lookupName: host, port }, deps).catch(() => []);
  const confirmed = scanned.filter((key) => fingerprints.includes(key.fingerprint));
  if (confirmed.length === 0 || fingerprints.some((fp) => !scanned.some((k) => k.fingerprint === fp)))
    throw new HostKeyTrustError(
      scanned.length ? 'changed' : 'unavailable',
      scanned.length
        ? 'The host key changed since it was shown. Nothing was trusted.'
        : 'Could not read the host key.'
    );
  const token = knownHostsToken(host, port);
  mkdirSync(path.dirname(deps.file), { recursive: true, mode: 0o700 });
  const existing = existsSync(deps.file) ? readFileSync(deps.file, 'utf8') : '';
  const lines = confirmed
    .map((key) => `${token} ${key.keyType} ${key.blob}`)
    .filter((line) => !existing.split(/\r?\n/).includes(line));
  if (lines.length) {
    const prefix = existing && !existing.endsWith('\n') ? '\n' : '';
    appendFileSync(deps.file, `${prefix}${lines.join('\n')}\n`, { mode: 0o600 });
  }
  return { written: lines.length };
}
