import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  decideGatewayStartupMode,
  parseDaemonDescriptor,
  readDaemonDescriptor,
  writeDaemonDescriptor,
  type DaemonDescriptor,
  type GatewayStartupProbe,
} from '../../electron/modules/daemon-sync/daemon-probe';

const tempDirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'daemon-probe-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

function makeDescriptor(overrides: Partial<DaemonDescriptor> = {}): DaemonDescriptor {
  return {
    pid: 4242,
    instanceDir: '/tmp/oria-instance',
    engineVersion: '1.2.0',
    wsUrl: 'ws://127.0.0.1:9229/api/ws',
    apiOrigin: 'http://127.0.0.1:9229',
    instanceId: 'inst-1',
    controlSocketPath: '/tmp/oria-instance/control.sock',
    startedAt: 1_733_000_000_000,
    ...overrides,
  };
}

function probeFor(
  descriptorPath: string,
  instanceDir: string,
  overrides: Partial<GatewayStartupProbe> = {}
): GatewayStartupProbe {
  return {
    expectedInstanceDir: instanceDir,
    appEngineVersion: '1.2.0',
    descriptorPath,
    isPidAlive: () => true,
    isHealthOk: () => true,
    ...overrides,
  };
}

describe('parseDaemonDescriptor loopback security', () => {
  it('rejects wsUrl bound to 0.0.0.0', () => {
    expect(() =>
      parseDaemonDescriptor(makeDescriptor({ wsUrl: 'ws://0.0.0.0:9229/api/ws' }))
    ).toThrow();
  });

  it('rejects wsUrl pointing at evil.com', () => {
    expect(() =>
      parseDaemonDescriptor(makeDescriptor({ wsUrl: 'ws://evil.com:9229/api/ws' }))
    ).toThrow();
  });

  it('rejects non-loopback apiOrigin', () => {
    expect(() =>
      parseDaemonDescriptor(makeDescriptor({ apiOrigin: 'http://evil.com:9229' }))
    ).toThrow();
    expect(() =>
      parseDaemonDescriptor(makeDescriptor({ apiOrigin: 'http://0.0.0.0:9229' }))
    ).toThrow();
  });

  it('rejects URLs carrying credentials', () => {
    expect(() =>
      parseDaemonDescriptor(makeDescriptor({ wsUrl: 'ws://user:pass@127.0.0.1:9229/api/ws' }))
    ).toThrow();
    expect(() =>
      parseDaemonDescriptor(makeDescriptor({ apiOrigin: 'https://user:pass@[::1]:9229' }))
    ).toThrow();
  });

  it('rejects wsUrl and apiOrigin that disagree on host:port', () => {
    expect(() =>
      parseDaemonDescriptor(makeDescriptor({ apiOrigin: 'http://127.0.0.1:9999' }))
    ).toThrow();
  });

  it('rejects malformed fields', () => {
    const bad: Array<Partial<DaemonDescriptor>> = [
      { pid: 0 },
      { pid: -1 },
      { pid: 1.5 },
      { instanceDir: 'relative/dir' },
      { instanceDir: '' },
      { engineVersion: 'not-a-version' },
      { engineVersion: '' },
      { instanceId: '' },
      { controlSocketPath: '' },
    ];
    for (const overrides of bad)
      expect(() => parseDaemonDescriptor(makeDescriptor(overrides))).toThrow();
    expect(() => parseDaemonDescriptor(null)).toThrow();
    expect(() => parseDaemonDescriptor('nope')).toThrow();
  });

  it('accepts a loopback [::1] descriptor', () => {
    const descriptor = makeDescriptor({
      wsUrl: 'ws://[::1]:9229/api/ws',
      apiOrigin: 'http://[::1]:9229',
    });
    expect(parseDaemonDescriptor(descriptor)).toMatchObject({ instanceId: 'inst-1' });
  });
});

describe('descriptor file roundtrip', () => {
  it('writes atomically with 0600 and reads back', () => {
    const dir = tempDir();
    const filePath = join(dir, 'daemon.json');
    const descriptor = makeDescriptor();
    writeDaemonDescriptor(filePath, descriptor);
    if (process.platform !== 'win32') {
      expect(statSync(filePath).mode & 0o777).toBe(0o600);
    }
    expect(readDaemonDescriptor(filePath)).toEqual(descriptor);
  });

  it('returns null for missing, corrupt, or invalid descriptor files', () => {
    const dir = tempDir();
    expect(readDaemonDescriptor(join(dir, 'absent.json'))).toBeNull();
    const corrupt = join(dir, 'corrupt.json');
    writeFileSync(corrupt, '{not json');
    expect(readDaemonDescriptor(corrupt)).toBeNull();
    const invalid = join(dir, 'invalid.json');
    writeFileSync(invalid, JSON.stringify(makeDescriptor({ pid: -1 })));
    expect(readDaemonDescriptor(invalid)).toBeNull();
  });
});

describe('decideGatewayStartupMode', () => {
  it('attaches when the daemon is healthy, same instance, and version is equal or newer', async () => {
    const dir = tempDir();
    const descriptor = makeDescriptor({ instanceDir: dir, engineVersion: '1.2.0' });
    const descriptorPath = join(dir, 'daemon.json');
    writeDaemonDescriptor(descriptorPath, descriptor);

    const equal = await decideGatewayStartupMode(probeFor(descriptorPath, dir));
    expect(equal).toEqual({ mode: 'attach', descriptor });

    const newer = makeDescriptor({ instanceDir: dir, engineVersion: '1.3.0' });
    writeDaemonDescriptor(descriptorPath, newer);
    expect(await decideGatewayStartupMode(probeFor(descriptorPath, dir))).toEqual({
      mode: 'attach',
      descriptor: newer,
    });
  });

  it('drains and restarts on engine version upgrade', async () => {
    const dir = tempDir();
    const descriptor = makeDescriptor({ instanceDir: dir, engineVersion: '1.1.0' });
    const descriptorPath = join(dir, 'daemon.json');
    writeDaemonDescriptor(descriptorPath, descriptor);

    expect(await decideGatewayStartupMode(probeFor(descriptorPath, dir))).toEqual({
      mode: 'drain-and-restart',
      descriptor,
      reason: 'version-upgrade',
    });
  });

  it('falls back to embedded on a stale PID', async () => {
    const dir = tempDir();
    const descriptorPath = join(dir, 'daemon.json');
    writeDaemonDescriptor(descriptorPath, makeDescriptor({ instanceDir: dir }));

    expect(
      await decideGatewayStartupMode(probeFor(descriptorPath, dir, { isPidAlive: () => false }))
    ).toEqual({ mode: 'embedded-fallback', reason: 'stale-pid' });
  });

  it('falls back to embedded on an instanceDir mismatch', async () => {
    const dirA = tempDir();
    const dirB = tempDir();
    const descriptorPath = join(dirA, 'daemon.json');
    writeDaemonDescriptor(descriptorPath, makeDescriptor({ instanceDir: dirB }));

    expect(await decideGatewayStartupMode(probeFor(descriptorPath, dirA))).toEqual({
      mode: 'embedded-fallback',
      reason: 'instance-mismatch',
    });
  });

  it('falls back to embedded when health check fails or no descriptor exists', async () => {
    const dir = tempDir();
    const descriptorPath = join(dir, 'daemon.json');
    writeDaemonDescriptor(descriptorPath, makeDescriptor({ instanceDir: dir }));

    expect(
      await decideGatewayStartupMode(probeFor(descriptorPath, dir, { isHealthOk: () => false }))
    ).toEqual({ mode: 'embedded-fallback', reason: 'unhealthy' });

    expect(await decideGatewayStartupMode(probeFor(join(dir, 'absent.json'), dir))).toEqual({
      mode: 'embedded-fallback',
      reason: 'no-descriptor',
    });
  });
});

describe('daemon process and code identity', () => {
  it('rejects a reused PID before checking HTTP and detects drift at the same version', async () => {
    const dir = tempDir();
    const descriptorPath = join(dir, 'daemon.json');
    const descriptor = makeDescriptor({
      instanceDir: dir,
      startTime: 123,
      bootEpoch: 456,
      codeSha: 'abc',
    });
    writeDaemonDescriptor(descriptorPath, descriptor);
    expect(readDaemonDescriptor(descriptorPath)).toEqual(descriptor);
    const unexpectedHealth = () => {
      throw new Error('reused PID must not reach HTTP');
    };
    expect(
      await decideGatewayStartupMode(
        probeFor(descriptorPath, dir, {
          processIdentity: async () => ({ startTime: 124, bootEpoch: 456 }),
          isHealthOk: unexpectedHealth,
        })
      )
    ).toEqual({ mode: 'embedded-fallback', reason: 'stale-pid' });
    expect(
      await decideGatewayStartupMode(
        probeFor(descriptorPath, dir, {
          processIdentity: async () => ({ startTime: 123, bootEpoch: 457 }),
          isHealthOk: unexpectedHealth,
        })
      )
    ).toEqual({ mode: 'embedded-fallback', reason: 'stale-pid' });
    expect(
      await decideGatewayStartupMode(
        probeFor(descriptorPath, dir, {
          processIdentity: async () => ({ startTime: 123, bootEpoch: 456 }),
          appCodeSha: 'def',
        })
      )
    ).toEqual({ mode: 'drain-and-restart', descriptor, reason: 'code-drift' });
    expect(
      await decideGatewayStartupMode(probeFor(descriptorPath, dir, { appCodeSha: 'ABC' }))
    ).toEqual({ mode: 'attach', descriptor });
  });
});
