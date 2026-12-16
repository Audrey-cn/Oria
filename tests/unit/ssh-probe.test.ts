import { EventEmitter } from 'node:events';
import { setSshConfigDumpForTests } from '../../electron/modules/ssh/host-keys';

import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseWslRoute } from '../../electron/modules/ssh/target';
vi.mock('../../electron/modules/ssh/target', async (original) => ({
  ...(await original<typeof import('../../electron/modules/ssh/target')>()),
  resolveSshRoute: async () => undefined,
}));

import {
  buildProbeArgs,
  classifySshFailure,
  probeSshConnection,
} from '../../electron/modules/ssh/probe';

class FakeSshChild extends EventEmitter {
  readonly stderr = new EventEmitter();
  killed = false;

  kill(): boolean {
    this.killed = true;
    return true;
  }
}

interface ProbeScenario {
  exitCode: number | null;
  stderr?: string;
  spawnError?: string;
}

function spawnFactory(scenario: ProbeScenario) {
  const calls: Array<{ command: string; args: string[] }> = [];
  const spawn = vi.fn((command: string, args: string[]) => {
    calls.push({ command, args });
    const child = new FakeSshChild();
    setImmediate(() => {
      if (scenario.spawnError) {
        child.emit('error', new Error(scenario.spawnError));
        return;
      }
      if (scenario.stderr) child.stderr.emit('data', Buffer.from(scenario.stderr));
      child.emit('exit', scenario.exitCode);
    });
    return child as never;
  });
  return { spawn, calls };
}

const KEY_TARGET = {
  host: 'box.example',
  port: 2222,
  username: 'deploy',
  authMethod: 'key' as const,
  keyPath: '/home/u/.ssh/id_ed25519',
};

beforeEach(() => setSshConfigDumpForTests(() => undefined));
afterAll(() => setSshConfigDumpForTests());

describe('buildProbeArgs', () => {
  it('builds a non-interactive one-shot probe with TOFU host keys', () => {
    const args = buildProbeArgs(KEY_TARGET);
    expect(args).toContain('BatchMode=yes');
    expect(args).toContain('ConnectTimeout=10');
    expect(args).toContain('StrictHostKeyChecking=yes');
    expect(args).not.toContain('StrictHostKeyChecking=accept-new');
    expect(args).toContain('UserKnownHostsFile="~/.ssh/known_hosts" "~/.ssh/known_hosts2"');
    expect(args).toEqual(expect.arrayContaining(['-p', '2222', '-i', '/home/u/.ssh/id_ed25519']));
    expect(args.slice(-3)).toEqual(['deploy@box.example', 'exit', '0']);
  });

  it('keeps a destination starting with a hyphen in the operand position', () => {
    expect(buildProbeArgs({ ...KEY_TARGET, username: '-user' }).slice(-4)).toEqual([
      '--',
      '-user@box.example',
      'exit',
      '0',
    ]);
  });

  it('leaves connection options to OpenSSH for discovered config aliases', () => {
    const args = buildProbeArgs({ ...KEY_TARGET, host: 'build', useSshConfig: true });
    expect(args).not.toContain('-p');
    expect(args).not.toContain('-i');
    expect(args.slice(-4)).toEqual(['--', 'build', 'exit', '0']);
  });

  it('omits -p for port 22 and -i for non-key auth', () => {
    const args = buildProbeArgs({
      host: 'h',
      port: 22,
      username: 'u',
      authMethod: 'agent',
    });
    expect(args).not.toContain('-p');
    expect(args).not.toContain('-i');
    expect(args.slice(-3)).toEqual(['u@h', 'exit', '0']);
  });
});

describe('classifySshFailure', () => {
  it('prefers the explicit timeout context over stderr content', () => {
    expect(classifySshFailure('', { timedOut: true })).toBe('timeout');
  });

  it.each([
    ['WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED!', 'host-key-changed'],
    ['Offending ECDSA key in /Users/u/.ssh/known_hosts:3', 'host-key-changed'],
    ['Host key verification failed.', 'host-key-unknown'],
    ['deploy@box.example: Permission denied (publickey).', 'auth-failed'],
    ['ssh: connect to host box.example port 2222: Connection refused', 'unreachable'],
    ['ssh: connect to host box.example port 22: No route to host', 'unreachable'],
    ['ssh: Could not resolve hostname box.example', 'unreachable'],
    ['ssh: connect to host box.example port 22: Operation timed out', 'timeout'],
    ['ssh: connect to host box.example port 22: Connection timed out', 'timeout'],
    // Q4 design decision: pre-identification closes are unreachable; auth/kex
    // progress keeps closes unknown (Mac verification + design §1.3).
    ['Connection closed by 192.0.2.10 port 1', 'unreachable'],
    ['Connection closed by remote host', 'unreachable'],
    [
      'Authenticated to example.com ([192.0.2.10]:22).\nConnection closed by 192.0.2.10 port 22',
      'unknown',
    ],
    ['authentication succeeded\nConnection closed by remote host', 'unknown'],
    ['debug1: SSH2_MSG_NEWKEYS received\nConnection closed by remote host', 'unknown'],
    ['Entering interactive session\nConnection closed by remote host', 'unknown'],
    [
      'debug1: Authentications that can continue: publickey\nConnection closed by remote host',
      'unknown',
    ],
    ['Permission denied (publickey).\nConnection closed by 192.0.2.10 port 22', 'auth-failed'],
    ['kex_exchange_identification: Connection closed by remote host', 'unreachable'],
    ['some novel failure', 'unknown'],
    ['', 'unknown'],
  ])('classifies %s → %s', (stderr, expected) => {
    expect(classifySshFailure(stderr)).toBe(expected);
  });
});

describe('real OpenSSH 10.0p2 (Linux) samples', () => {
  // Verbatim stderr fixtures captured 2026-11-14 on the box with
  // OpenSSH_10.0p2 Debian (safe options; ~/.ssh untouched). Assert the CURRENT
  // classifier output; samples are never reclassified here without a design
  // decision (docs/oria-core/p5-remote-and-forensics-design.md §1.3 taxonomy).
  it.each([
    {
      label: 'exit 255 → "ssh: connect to host 127.0.0.1 port 1: Connection refused"',
      stderr: 'ssh: connect to host 127.0.0.1 port 1: Connection refused',
      expected: 'unreachable',
    },
    {
      label: 'exit 255 → "ssh: connect to host 10.255.255.1 port 22: Connection timed out"',
      stderr: 'ssh: connect to host 10.255.255.1 port 22: Connection timed out',
      expected: 'timeout',
    },
    {
      // Q4 design decision (2026-11-15, Mac OpenSSH 10.5p1 verification):
      // the box DNS-proxy accepts TCP then closes before identification.
      // Same bare-close pattern as macOS; §1.3 now classifies it unreachable.
      label: 'exit 255 → "Connection closed by 198.18.0.1 port 22" (box DNS-proxy artifact)',
      stderr: 'Connection closed by 198.18.0.1 port 22',
      expected: 'unreachable',
    },
  ])('$label classifies to $expected', ({ stderr, expected }) => {
    expect(classifySshFailure(stderr)).toBe(expected);
  });
});

describe('probeSshConnection', () => {
  it('fails closed for password auth without spawning ssh', async () => {
    const { spawn, calls } = spawnFactory({ exitCode: 0 });
    const result = await probeSshConnection(
      { host: 'h', port: 22, username: 'u', authMethod: 'password' },
      { spawn: spawn as never }
    );
    expect(result).toMatchObject({ ok: false, errorClass: 'auth-failed' });
    expect(calls).toHaveLength(0);
  });

  it('reports ok on exit 0', async () => {
    const { spawn } = spawnFactory({ exitCode: 0 });
    await expect(probeSshConnection(KEY_TARGET, { spawn: spawn as never })).resolves.toEqual({
      ok: true,
    });
    expect(spawn).toHaveBeenCalledWith(
      'ssh',
      expect.any(Array),
      expect.objectContaining({
        stdio: ['ignore', 'ignore', process.platform === 'win32' ? 'overlapped' : 'pipe'],
        shell: false,
      })
    );
  });

  it('classifies auth failures from stderr', async () => {
    const { spawn } = spawnFactory({
      exitCode: 255,
      stderr: 'deploy@box.example: Permission denied (publickey).\n',
    });
    const result = await probeSshConnection(KEY_TARGET, { spawn: spawn as never });
    expect(result).toMatchObject({ ok: false, errorClass: 'auth-failed' });
    if (!result.ok) expect(result.message).toContain('Authentication failed');
  });

  it('classifies host-key changes from stderr', async () => {
    const { spawn } = spawnFactory({
      exitCode: 255,
      stderr: 'WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED!\n',
    });
    const result = await probeSshConnection(KEY_TARGET, { spawn: spawn as never });
    expect(result).toMatchObject({ ok: false, errorClass: 'host-key-changed' });
  });

  it('keeps every user-configured known_hosts file after the Oria one', () => {
    setSshConfigDumpForTests(
      () => 'userknownhostsfile /home/u/.ssh/known_hosts "/home/u/My Hosts/kh" /home/u/.ssh/known_hosts\n'
    );
    expect(buildProbeArgs(KEY_TARGET)).toContain(
      'UserKnownHostsFile="/home/u/.ssh/known_hosts" "/home/u/My Hosts/kh"'
    );
  });

  it('leaves a user-configured StrictHostKeyChecking no alone and flags it on success', async () => {
    setSshConfigDumpForTests(() => 'stricthostkeychecking false\n');
    const args = buildProbeArgs(KEY_TARGET);
    expect(args.some((arg) => arg.startsWith('StrictHostKeyChecking'))).toBe(false);
    expect(args.some((arg) => arg.startsWith('UserKnownHostsFile'))).toBe(false);
    const { spawn } = spawnFactory({ exitCode: 0 });
    expect(await probeSshConnection(KEY_TARGET, { spawn: spawn as never })).toEqual({
      ok: true,
      hostKeyWarning: true,
    });
  });

  it('reports an unknown host key with its fingerprint instead of failing generically', async () => {
    const { spawn } = spawnFactory({ exitCode: 255, stderr: 'Host key verification failed.\n' });
    const hostKey = {
      host: 'box.example',
      port: 2222,
      keyType: 'ssh-ed25519',
      fingerprint: 'SHA256:LNpZcwbOQU4d0OLCQOQ929uBmlUSSzDSMn05GPNhVqg',
      keys: [{ keyType: 'ssh-ed25519', fingerprint: 'SHA256:LNpZcwbOQU4d0OLCQOQ929uBmlUSSzDSMn05GPNhVqg' }],
    };
    const result = await probeSshConnection(KEY_TARGET, {
      spawn: spawn as never,
      discoverHostKey: async () => hostKey,
    });
    expect(result).toMatchObject({ ok: false, errorClass: 'host-key-unknown', hostKey });
  });

  it('still reports an unknown key when the fingerprint cannot be read', async () => {
    const { spawn } = spawnFactory({ exitCode: 255, stderr: 'Host key verification failed.\n' });
    const result = await probeSshConnection(KEY_TARGET, {
      spawn: spawn as never,
      discoverHostKey: async () => undefined,
    });
    expect(result).toMatchObject({ ok: false, errorClass: 'host-key-unknown' });
    expect(result).not.toHaveProperty('hostKey');
  });

  it('never offers a fingerprint for a changed key and warns strongly', async () => {
    const { spawn } = spawnFactory({
      exitCode: 255,
      stderr: 'WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED!\nHost key verification failed.\n',
    });
    let scanned = false;
    const result = await probeSshConnection(KEY_TARGET, {
      spawn: spawn as never,
      discoverHostKey: async () => {
        scanned = true;
        return undefined;
      },
    });
    expect(result).toMatchObject({ ok: false, errorClass: 'host-key-changed' });
    expect(result).not.toHaveProperty('hostKey');
    expect(scanned).toBe(false);
    if (!result.ok) expect(result.message).toMatch(/WARNING.*intercepted/);
  });

  it('classifies unreachable hosts from stderr', async () => {
    const { spawn } = spawnFactory({
      exitCode: 255,
      stderr: 'ssh: connect to host box.example port 2222: Connection refused\n',
    });
    const result = await probeSshConnection(KEY_TARGET, { spawn: spawn as never });
    expect(result).toMatchObject({ ok: false, errorClass: 'unreachable' });
  });

  it('kills an outstanding probe when cancelled', async () => {
    const child = new FakeSshChild();
    const controller = new AbortController();
    const spawn = vi.fn(() => child as never);
    const pending = probeSshConnection(KEY_TARGET, { spawn, signal: controller.signal });
    await Promise.resolve();
    controller.abort();

    await expect(pending).resolves.toMatchObject({
      ok: false,
      message: 'Connection check cancelled.',
    });
    expect(child.killed).toBe(true);
  });

  it('kills the child and reports timeout at the deadline', async () => {
    const child = new FakeSshChild();
    const spawn = vi.fn(() => child as never);
    const probe = probeSshConnection(KEY_TARGET, {
      spawn: spawn as never,
      timeoutMs: 10,
    });
    const result = await probe;
    expect(result).toMatchObject({ ok: false, errorClass: 'timeout' });
    expect(child.killed).toBe(true);
  });

  it('reports unknown when the ssh binary itself fails to launch', async () => {
    const { spawn } = spawnFactory({ exitCode: null, spawnError: 'spawn ssh ENOENT' });
    const result = await probeSshConnection(KEY_TARGET, { spawn: spawn as never });
    expect(result).toMatchObject({ ok: false, errorClass: 'unknown' });
    if (!result.ok) expect(result.message).toContain('ENOENT');
  });
});

it('pins the WSL distro and working directory and blocks mismatched probes', async () => {
  const route = parseWslRoute(String.raw`& 'C:\Program Files\WSL\wsl.exe' -d Ubuntu-24.04 --cd ~`);
  expect(route).toEqual({ distro: 'Ubuntu-24.04', cwd: '~' });
  const { spawn, calls } = spawnFactory({ exitCode: 125 });
  const result = await probeSshConnection(KEY_TARGET, {
    spawn: spawn as never,
    resolveRoute: async () => route,
  });
  expect(result).toMatchObject({ ok: false, message: expect.stringContaining('WSL') });
  expect(calls[0].args).toContain('RemoteCommand=none');
  expect(calls[0].args.at(-1)).toContain('wsl.exe -d "Ubuntu-24.04" --cd ~');
  for (const cmd of ['wsl', 'wsl -d bad;run', 'wsl -d Ubuntu -- whoami', 'echo wsl']) {
    expect(() => parseWslRoute(cmd)).toThrow('Unsupported');
  }
});
