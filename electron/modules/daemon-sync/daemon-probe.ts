import { randomUUID } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  readFileSync,
  renameSync,
  realpathSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fsyncDirectorySync, fsyncFileSync } from '../../shared/durable-fs';

export interface DaemonDescriptor {
  pid: number;
  instanceDir: string;
  engineVersion: string;
  wsUrl: string;
  apiOrigin: string;
  instanceId: string;
  controlSocketPath: string;
  startedAt: number;
  /** OS process start fingerprint, in the gateway status module's native units. */
  startTime?: number;
  /** Host boot time in Unix seconds. */
  bootEpoch?: number;
  codeSha?: string;
}

const ENGINE_VERSION_PATTERN = /^\d+(\.\d+){0,3}([+-][0-9A-Za-z.-]+)?$/;

function requireRecord(raw: unknown): Record<string, unknown> {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw))
    throw new Error('Daemon descriptor must be an object');
  return raw as Record<string, unknown>;
}

function requireNonEmptyString(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim() === '')
    throw new Error(`Daemon descriptor ${field} must be a non-empty string`);
  return value;
}

/** Loopback-only URL gate, mirroring the gateway handshake (gateway-websocket.ts). */
function parseLoopbackUrl(value: string, field: string, protocols: readonly string[]): URL {
  if (!URL.canParse(value)) throw new Error(`Daemon descriptor ${field} must be a valid URL`);
  const url = new URL(value);
  if (
    !protocols.includes(url.protocol) ||
    !(url.hostname === '127.0.0.1' || url.hostname === '[::1]') ||
    url.username !== '' ||
    url.password !== ''
  )
    throw new Error(`Daemon descriptor ${field} must be a credential-free loopback URL`);
  return url;
}

export function parseDaemonDescriptor(raw: unknown): DaemonDescriptor {
  const data = requireRecord(raw);
  const pid = data.pid;
  if (typeof pid !== 'number' || !Number.isSafeInteger(pid) || pid <= 0)
    throw new Error('Daemon descriptor pid must be a positive integer');
  const instanceDir = requireNonEmptyString(data.instanceDir, 'instanceDir');
  if (!isAbsolute(instanceDir))
    throw new Error('Daemon descriptor instanceDir must be an absolute path');
  const engineVersion = requireNonEmptyString(data.engineVersion, 'engineVersion');
  if (!ENGINE_VERSION_PATTERN.test(engineVersion))
    throw new Error('Daemon descriptor engineVersion must be a semantic version');
  const startedAt = data.startedAt;
  if (typeof startedAt !== 'number' || !Number.isFinite(startedAt))
    throw new Error('Daemon descriptor startedAt must be a finite number');
  // Both endpoints must address the same loopback listener (ws<->http, wss<->https).
  const wsUrl = requireNonEmptyString(data.wsUrl, 'wsUrl');
  const apiOrigin = requireNonEmptyString(data.apiOrigin, 'apiOrigin');
  if (
    parseLoopbackUrl(wsUrl, 'wsUrl', ['ws:', 'wss:']).origin.replace(/^ws/, 'http') !==
    parseLoopbackUrl(apiOrigin, 'apiOrigin', ['http:', 'https:']).origin
  )
    throw new Error('Daemon descriptor wsUrl and apiOrigin must share one loopback host:port');
  for (const field of ['startTime', 'bootEpoch'] as const) {
    const value = data[field];
    if (value !== undefined && (typeof value !== 'number' || !Number.isFinite(value) || value < 0))
      throw new Error(`Daemon descriptor ${field} must be a non-negative finite number`);
  }
  return {
    pid,
    instanceDir,
    engineVersion,
    wsUrl,
    apiOrigin,
    instanceId: requireNonEmptyString(data.instanceId, 'instanceId'),
    controlSocketPath: requireNonEmptyString(data.controlSocketPath, 'controlSocketPath'),
    startedAt,
    ...(typeof data.startTime === 'number' ? { startTime: data.startTime } : {}),
    ...(typeof data.bootEpoch === 'number' ? { bootEpoch: data.bootEpoch } : {}),
    ...(data.codeSha !== undefined
      ? { codeSha: requireNonEmptyString(data.codeSha, 'codeSha') }
      : {}),
  };
}

export function writeDaemonDescriptor(filePath: string, descriptor: DaemonDescriptor): void {
  const temporary = join(dirname(filePath), `.${randomUUID()}.daemon-descriptor.tmp`);
  try {
    writeFileSync(temporary, `${JSON.stringify(descriptor)}\n`, { mode: 0o600, flag: 'wx' });
    chmodSync(temporary, 0o600);
    fsyncFileSync(temporary);
    renameSync(temporary, filePath);
    fsyncDirectorySync(dirname(filePath));
  } finally {
    if (existsSync(temporary)) unlinkSync(temporary);
  }
}

export function readDaemonDescriptor(filePath: string): DaemonDescriptor | null {
  try {
    return parseDaemonDescriptor(JSON.parse(readFileSync(filePath, 'utf8')));
  } catch {
    return null;
  }
}

function realpathOrResolve(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}

// shortcut: prerelease/build tags are ignored in ordering, upgrade when engine ships them
function compareVersions(left: string, right: string): number {
  const parse = (version: string) => version.split(/[+-]/, 1)[0].split('.').map(Number);
  const a = parse(left);
  const b = parse(right);
  for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
    const delta = (a[index] ?? 0) - (b[index] ?? 0);
    if (delta !== 0) return delta < 0 ? -1 : 1;
  }
  return 0;
}

export type GatewayStartupDecision =
  | { mode: 'attach'; descriptor: DaemonDescriptor }
  | {
      mode: 'drain-and-restart';
      descriptor: DaemonDescriptor;
      reason: 'version-upgrade' | 'code-drift';
    }
  | {
      mode: 'embedded-fallback';
      reason: 'no-descriptor' | 'instance-mismatch' | 'stale-pid' | 'unhealthy';
    };

export interface GatewayStartupProbe {
  expectedInstanceDir: string;
  appEngineVersion: string;
  appCodeSha?: string;
  processIdentity?: (pid: number) => Promise<DaemonProcessIdentity>;
  descriptorPath: string;
  isPidAlive: (pid: number) => boolean | Promise<boolean>;
  isHealthOk: (descriptor: DaemonDescriptor) => boolean | Promise<boolean>;
}

export async function decideGatewayStartupMode(
  probe: GatewayStartupProbe
): Promise<GatewayStartupDecision> {
  const descriptor = readDaemonDescriptor(probe.descriptorPath);
  if (!descriptor) return { mode: 'embedded-fallback', reason: 'no-descriptor' };
  if (realpathOrResolve(descriptor.instanceDir) !== realpathOrResolve(probe.expectedInstanceDir))
    return { mode: 'embedded-fallback', reason: 'instance-mismatch' };
  if (!(await probe.isPidAlive(descriptor.pid)))
    return { mode: 'embedded-fallback', reason: 'stale-pid' };
  if (
    (descriptor.startTime !== undefined || descriptor.bootEpoch !== undefined) &&
    probe.processIdentity &&
    daemonPidWasReused(descriptor, await probe.processIdentity(descriptor.pid))
  )
    return { mode: 'embedded-fallback', reason: 'stale-pid' };
  if (!(await probe.isHealthOk(descriptor)))
    return { mode: 'embedded-fallback', reason: 'unhealthy' };
  const version = compareVersions(descriptor.engineVersion, probe.appEngineVersion);
  if (version === 0 && daemonCodeHasDrifted(descriptor.codeSha, probe.appCodeSha))
    return { mode: 'drain-and-restart', descriptor, reason: 'code-drift' };
  return version >= 0
    ? { mode: 'attach', descriptor }
    : { mode: 'drain-and-restart', descriptor, reason: 'version-upgrade' };
}

export interface DaemonProcessIdentity {
  startTime?: number | null;
  bootEpoch?: number | null;
}

export function daemonPidWasReused(
  recorded: DaemonProcessIdentity,
  live: DaemonProcessIdentity
): boolean {
  return (
    (recorded.startTime != null &&
      live.startTime != null &&
      recorded.startTime !== live.startTime) ||
    (recorded.bootEpoch != null && live.bootEpoch != null && recorded.bootEpoch !== live.bootEpoch)
  );
}

export function daemonCodeHasDrifted(recorded?: string, expected?: string): boolean {
  return Boolean(recorded && expected && recorded.toLowerCase() !== expected.toLowerCase());
}
