import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { discoverLocalSshHosts } from '@electron/modules/ssh/discovery';

const fixture = vi.hoisted(() => ({ home: '' }));
vi.mock('node:os', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:os')>()),
  homedir: () => fixture.home,
}));
// Keep discovery offline: only the optional Tailscale process probe is replaced.
vi.mock('node:child_process', () => ({
  execFile: (
    _command: string,
    _args: string[],
    _options: unknown,
    callback: (error: Error) => void
  ) => callback(new Error('Tailscale unavailable')),
}));

describe('SSH config Include discovery', () => {
  let ssh: string;

  beforeEach(async () => {
    fixture.home = await mkdtemp(join(await realpath(tmpdir()), 'oria-ssh-discovery-'));
    ssh = join(fixture.home, '.ssh');
    await mkdir(join(ssh, 'config.d'), { recursive: true });
  });

  afterEach(async () => {
    await rm(fixture.home, { recursive: true, force: true });
  });

  it('discovers config.d/*.conf in lexical order and deduplicates aliases case-insensitively', async () => {
    await writeFile(
      join(ssh, 'config'),
      'Host build\n User first\nInclude config.d/*.conf\nHost BUILD\n Port 2222'
    );
    await writeFile(
      join(ssh, 'config.d', '20-backup.conf'),
      'Host backup BUILD\n User ignored\n Port 2200'
    );
    await writeFile(
      join(ssh, 'config.d', '10-build.conf'),
      'Host BUILD\n HostName build.example.test\nHost dev\n User deploy'
    );
    await writeFile(join(ssh, 'config.d', 'ignored.txt'), 'Host ignored');

    expect(await discoverLocalSshHosts()).toEqual([
      {
        source: 'ssh-config',
        alias: 'build',
        name: 'build',
        host: 'build',
        hostName: 'build.example.test',
        user: 'first',
        username: 'first',
        port: 2200,
      },
      {
        source: 'ssh-config',
        alias: 'dev',
        name: 'dev',
        host: 'dev',
        user: 'deploy',
        username: 'deploy',
      },
      {
        source: 'ssh-config',
        alias: 'backup',
        name: 'backup',
        host: 'backup',
        user: 'ignored',
        username: 'ignored',
        port: 2200,
      },
    ]);
  });

  it('expands home and absolute paths, multiple quoted patterns, and inline Include options', async () => {
    await writeFile(
      join(ssh, 'config'),
      `Host inline\n Include "~/.ssh/options file"\nInclude "${join(ssh, 'absolute.conf')}" config.d/host?.conf # comment`
    );
    await writeFile(join(ssh, 'options file'), 'User deploy\nPort 2222');
    await writeFile(join(ssh, 'absolute.conf'), 'Host absolute');
    await writeFile(join(ssh, 'config.d', 'host1.conf'), 'Host globbed');

    const hosts = await discoverLocalSshHosts();
    expect(hosts.map((host) => host.alias)).toEqual(['inline', 'absolute', 'globbed']);
    expect(hosts[0]).toMatchObject({ username: 'deploy', port: 2222 });
  });

  it('ignores nested Includes, cycles, missing files, symlinks, directories, and oversized files', async () => {
    await writeFile(
      join(ssh, 'config'),
      'Include missing.conf config.d/*.conf linked/*.conf\nHost local'
    );
    await writeFile(
      join(ssh, 'config.d', 'valid.conf'),
      'Include ../config ../nested.conf\nHost valid'
    );
    await writeFile(join(ssh, 'nested.conf'), 'Host nested');
    await writeFile(join(ssh, 'outside.conf'), 'Host symlinked');
    await symlink(join(ssh, 'outside.conf'), join(ssh, 'config.d', 'link.conf'));
    await mkdir(join(ssh, 'config.d', 'directory.conf'));
    await mkdir(join(ssh, 'elsewhere'));
    await writeFile(join(ssh, 'elsewhere', 'host.conf'), 'Host symlinked-directory');
    await symlink(join(ssh, 'elsewhere'), join(ssh, 'linked'), 'dir');
    await writeFile(
      join(ssh, 'config.d', 'huge.conf'),
      'Host oversized\n' + '#'.repeat(1024 * 1024)
    );

    expect((await discoverLocalSshHosts()).map((host) => host.alias)).toEqual(['valid', 'local']);
  });

  it('ignores a missing, symlinked, or oversized root config', async () => {
    expect(await discoverLocalSshHosts()).toEqual([]);
    await writeFile(join(ssh, 'target'), 'Host hidden');
    await symlink(join(ssh, 'target'), join(ssh, 'config'));
    expect(await discoverLocalSshHosts()).toEqual([]);
    await rm(join(ssh, 'config'));
    await writeFile(join(ssh, 'config'), 'Host oversized\n' + '#'.repeat(1024 * 1024));
    expect(await discoverLocalSshHosts()).toEqual([]);
  });
});
