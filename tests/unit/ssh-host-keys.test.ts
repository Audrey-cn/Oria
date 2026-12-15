import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { sanitizeOriaCorePythonEnvironment } from '../../electron/modules/oria-engine/python-env';
import { resolveOriaCoreInstance } from '../../electron/modules/oria-engine/instance';

import {
  configureOriaKnownHosts,
  fingerprintOf,
  HostKeyTrustError,
  hostKeyOptions,
  isStrictCheckingDisabled,
  parseSshConfigDump,
  resolveSshEffectiveConfig,
  setSshConfigDumpForTests,
  splitSshPaths,
  knownHostsOption,
  parseKeyscan,
  resolveHostKeyLookup,
  trustHostKey,
  discoverHostKey,
  type CaptureFn,
} from '../../electron/modules/ssh/host-keys';

// Generated once with `ssh-keygen -t ed25519`; fingerprint from `ssh-keygen -lf`.
const BLOB = 'AAAAC3NzaC1lZDI1NTE5AAAAIH3XJ+Gc+wPrLEGA50rhCbZlzJNXqyKwNVITRHOXcNuU';
const FINGERPRINT = 'SHA256:LNpZcwbOQU4d0OLCQOQ929uBmlUSSzDSMn05GPNhVqg';
const OTHER_BLOB = 'AAAAC3NzaC1lZDI1NTE5AAAAIAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const RSA_BLOB = 'AAAAB3NzaC1yc2EAAAADAQABAAABAQC7';

const dirs: string[] = [];
function tmp() {
  const dir = mkdtempSync(path.join(tmpdir(), 'oria-hostkeys-'));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const scanOutput = (blob: string) =>
  `# box.example:22 SSH-2.0-OpenSSH\nbox.example ssh-rsa ${RSA_BLOB}\nbox.example ssh-ed25519 ${blob}\n`;
const capture =
  (stdout: string, code = 0): CaptureFn =>
  async () => ({ code, stdout, stderr: '' });

describe('host key parsing', () => {
  it('computes the OpenSSH SHA256 fingerprint', () => {
    expect(fingerprintOf(BLOB)).toBe(FINGERPRINT);
  });

  it('parses ssh-keyscan output, ignores comments and prefers ed25519', () => {
    const keys = parseKeyscan(scanOutput(BLOB));
    expect(keys.map((key) => key.keyType)).toEqual(['ssh-ed25519', 'ssh-rsa']);
    expect(keys[0].fingerprint).toBe(FINGERPRINT);
  });

  it('returns nothing for empty or malformed output', () => {
    expect(parseKeyscan('')).toEqual([]);
    expect(parseKeyscan('# only a comment\nhost bogus !!!\n')).toEqual([]);
  });
});

describe('ssh -G parsing', () => {
  it('splits quoted and multiple paths', () => {
    expect(splitSshPaths('/a/kh "/b c/kh" /d/kh2')).toEqual(['/a/kh', '/b c/kh', '/d/kh2']);
    expect(splitSshPaths('')).toEqual([]);
  });

  it('reads files, port, alias and strictness; first occurrence wins', () => {
    const config = parseSshConfigDump(
      'hostname build.example.test\nport 2222\nhostkeyalias pinned\nstricthostkeychecking ask\n' +
        'userknownhostsfile /a/kh "/b c/kh"\nuserknownhostsfile /ignored\n'
    );
    expect(config).toEqual({
      hostname: 'build.example.test',
      port: 2222,
      hostKeyAlias: 'pinned',
      strictHostKeyChecking: 'ask',
      userKnownHostsFiles: ['/a/kh', '/b c/kh'],
    });
  });

  it('treats false/no/off as a user opt-out', () => {
    for (const value of ['false', 'no', 'off'])
      expect(isStrictCheckingDisabled(parseSshConfigDump(`stricthostkeychecking ${value}\n`))).toBe(true);
    expect(isStrictCheckingDisabled(parseSshConfigDump('stricthostkeychecking accept-new\n'))).toBe(false);
    expect(isStrictCheckingDisabled(undefined)).toBe(false);
  });
});

describe('host key options per destination', () => {
  afterEach(() => setSshConfigDumpForTests());

  it('adds yes + every user file, caches per destination, and falls back when ssh -G fails', () => {
    let runs = 0;
    setSshConfigDumpForTests(() => {
      runs += 1;
      return 'userknownhostsfile /u/kh "/u/my hosts/kh"\n';
    });
    const args = ['--', 'u@build'];
    const options = hostKeyOptions(args);
    expect(options.slice(0, 3)).toEqual(['-o', 'StrictHostKeyChecking=yes', '-o']);
    expect(options[3]).toContain('"/u/kh" "/u/my hosts/kh"');
    hostKeyOptions(args);
    expect(runs).toBe(1);
    expect(resolveSshEffectiveConfig(args)?.userKnownHostsFiles).toHaveLength(2);

    setSshConfigDumpForTests(() => undefined);
    expect(hostKeyOptions(['--', 'x'])[3]).toBe(
      'UserKnownHostsFile="~/.ssh/known_hosts" "~/.ssh/known_hosts2"'
    );
  });

  it('uses ask for interactive terminals and nothing when the user disabled checking', () => {
    setSshConfigDumpForTests(() => 'userknownhostsfile /u/kh\n');
    expect(hostKeyOptions(['--', 'a'], 'ask')[1]).toBe('StrictHostKeyChecking=ask');
    setSshConfigDumpForTests(() => 'stricthostkeychecking no\nuserknownhostsfile /u/kh\n');
    expect(hostKeyOptions(['--', 'a'])).toEqual([]);
  });
});

describe('known_hosts option', () => {
  it('lists the Oria file first and the user default second, quoting spaces', () => {
    const env: NodeJS.ProcessEnv = {};
    const dir = tmp();
    const file = configureOriaKnownHosts(path.join(dir, 'App Support'), env);
    expect(env.ORIA_SSH_KNOWN_HOSTS_FILE).toBe(file);
    expect(knownHostsOption(['/h/a b/kh', '~/.ssh/known_hosts'], env)).toBe(
      `UserKnownHostsFile="${file.replaceAll('\\', '/')}" "/h/a b/kh" "~/.ssh/known_hosts"`
    );
  });

  it('falls back to the user file alone without a managed path', () => {
    expect(knownHostsOption(undefined, {})).toBe(
      'UserKnownHostsFile="~/.ssh/known_hosts" "~/.ssh/known_hosts2"'
    );
  });
});

describe('host key discovery', () => {
  it('resolves an alias through ssh -G and scans the real HostName and port', async () => {
    const calls: Array<[string, string[]]> = [];
    const run: CaptureFn = async (file, args) => {
      calls.push([file, args]);
      return file === 'ssh'
        ? { code: 0, stdout: 'user deploy\nhostname build.example.test\nport 2222\n', stderr: '' }
        : { code: 0, stdout: scanOutput(BLOB), stderr: '' };
    };
    const info = await discoverHostKey(['--', 'build'], { capture: run });
    expect(info).toMatchObject({
      host: 'build.example.test',
      port: 2222,
      keyType: 'ssh-ed25519',
      fingerprint: FINGERPRINT,
    });
    expect(calls[0]).toEqual(['ssh', ['-G', '--', 'build']]);
    expect(calls[1][1]).toEqual(['-T', '5', '-p', '2222', '--', 'build.example.test']);
  });

  it('keeps HostKeyAlias separate from the scanned name and yields undefined when unresolved or unreadable', async () => {
    const lookup = await resolveHostKeyLookup(['x'], {
      capture: capture('hostname a\nhostkeyalias pinned\nport 22\n'),
    });
    expect(lookup).toEqual({ lookupName: 'a', port: 22, hostKeyAlias: 'pinned' });
    expect(await discoverHostKey(['x'], { capture: capture('', 255) })).toBeUndefined();
    const failing: CaptureFn = async () => {
      throw new Error('spawn ssh ENOENT');
    };
    expect(await discoverHostKey(['x'], { capture: failing })).toBeUndefined();
  });
});

describe('trustHostKey', () => {
  it('writes only the confirmed keys, with a bracketed token for non-default ports', async () => {
    const file = path.join(tmp(), 'ssh', 'known_hosts');
    const result = await trustHostKey(
      { host: 'box.example', port: 2222, fingerprints: [FINGERPRINT] },
      { file, capture: capture(scanOutput(BLOB)) }
    );
    expect(result.written).toBe(1);
    expect(readFileSync(file, 'utf8')).toBe(`[box.example]:2222 ssh-ed25519 ${BLOB}\n`);
  });

  it('keys the entry by HostKeyAlias alone, even on a non-22 port', async () => {
    const file = path.join(tmp(), 'known_hosts');
    await trustHostKey(
      { host: 'box.example', port: 2222, hostKeyAlias: 'pinned', fingerprints: [FINGERPRINT] },
      { file, capture: capture(scanOutput(BLOB)) }
    );
    expect(readFileSync(file, 'utf8')).toBe(`pinned ssh-ed25519 ${BLOB}\n`);
  });

  it('scans the real HostName but reports the alias to be written', async () => {
    const run: CaptureFn = async (file) =>
      file === 'ssh'
        ? { code: 0, stdout: 'hostname box.example\nport 2222\nhostkeyalias pinned\n', stderr: '' }
        : { code: 0, stdout: scanOutput(BLOB), stderr: '' };
    expect(await discoverHostKey(['--', 'x'], { capture: run })).toMatchObject({
      host: 'box.example',
      port: 2222,
      hostKeyAlias: 'pinned',
    });
  });

  it('is idempotent and keeps pre-existing lines', async () => {
    const file = path.join(tmp(), 'known_hosts');
    writeFileSync(file, 'other ssh-ed25519 AAAA');
    const deps = { file, capture: capture(scanOutput(BLOB)) };
    const request = { host: 'box.example', port: 22, fingerprints: [FINGERPRINT] };
    await trustHostKey(request, deps);
    expect((await trustHostKey(request, deps)).written).toBe(0);
    expect(readFileSync(file, 'utf8')).toBe(`other ssh-ed25519 AAAA\nbox.example ssh-ed25519 ${BLOB}\n`);
  });

  it('refuses when the server key changed after the fingerprint was shown', async () => {
    const file = path.join(tmp(), 'known_hosts');
    await expect(
      trustHostKey(
        { host: 'box.example', port: 22, fingerprints: [FINGERPRINT] },
        { file, capture: capture(scanOutput(OTHER_BLOB)) }
      )
    ).rejects.toMatchObject({ reason: 'changed' });
    expect(() => readFileSync(file, 'utf8')).toThrow();
  });

  it('rejects malformed requests before touching the network', async () => {
    const never: CaptureFn = async () => {
      throw new Error('must not scan');
    };
    for (const request of [
      { host: '-oProxyCommand=x', port: 22, fingerprints: [FINGERPRINT] },
      { host: 'box.example', port: 0, fingerprints: [FINGERPRINT] },
      { host: 'box.example', port: 22, fingerprints: ['md5:aa'] },
      { host: 'box.example', port: 22, fingerprints: [] },
    ]) {
      await expect(
        trustHostKey(request, { file: path.join(tmp(), 'k'), capture: never })
      ).rejects.toBeInstanceOf(HostKeyTrustError);
    }
  });
});

describe('engine hand-off', () => {
  it('passes the Oria-managed known_hosts path to the Python engine', () => {
    const userDataPath = tmp();
    const instance = resolveOriaCoreInstance({ userDataPath, environment: {} });
    const env = sanitizeOriaCorePythonEnvironment({}, instance);
    expect(env.ORIA_SSH_KNOWN_HOSTS_FILE).toBe(path.join(userDataPath, 'ssh', 'known_hosts'));
  });
});
