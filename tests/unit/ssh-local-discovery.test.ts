import { promisify } from 'node:util';
import { execFile } from 'node:child_process';
import { describe, expect, it, vi } from 'vitest';
import { parseSshConfig, discoverTailscaleHosts } from '@electron/modules/ssh/discovery';

describe('local SSH config discovery', () => {
  it('reads explicit aliases and supported directives without expanding patterns or commands', () => {
    expect(
      parseSshConfig(`
      Host *
        User default
      Host *.corp !private
        ProxyJump shared
      Host=dev "build" *.internal
        HostName = example.test # description
        User deploy
        PORT 2202
        IdentityFile "~/.ssh/dev # key"
        ProxyJump bastion
        ProxyCommand ignored
      Match all
        Port 2222
      Host dev
        User ignored
      Host backup
        Port invalid
    `)
    ).toEqual([
      {
        alias: 'dev',
        hostName: 'example.test',
        user: 'deploy',
        port: 2202,
        identityFile: '~/.ssh/dev # key',
        proxyJump: 'bastion',
      },
      {
        alias: 'build',
        hostName: 'example.test',
        user: 'deploy',
        port: 2202,
        identityFile: '~/.ssh/dev # key',
        proxyJump: 'bastion',
      },
      { alias: 'backup' },
    ]);
  });

  it('does not attribute options in wildcard or Match blocks to an adjacent alias', () => {
    expect(
      parseSshConfig(
        'Host dev\nMatch all\n User other\nHost server?\n Port 25\nHost next\n Port 70000'
      )
    ).toEqual([{ alias: 'dev' }, { alias: 'next' }]);
  });
});

describe('Tailscale discovery', () => {
  const _probe = promisify(execFile);

  it('lists peer addresses with a safe, bounded status probe', async () => {
    const run = vi.fn<typeof _probe>().mockResolvedValue({
      stdout: JSON.stringify({
        Self: { DNSName: 'self.tail.test.' },
        Peer: {
          first: { HostName: 'build', DNSName: 'build.tail.test.', TailscaleIPs: ['100.100.0.1'] },
          second: { HostName: 'backup', TailscaleIPs: ['fd7a:115c:a1e0::2'] },
          invalid: { HostName: 'missing', TailscaleIPs: ['not an IP'] },
        },
      }),
      stderr: '',
    });
    await expect(discoverTailscaleHosts(run)).resolves.toEqual([
      { name: 'build', host: '100.100.0.1' },
      { name: 'backup', host: 'fd7a:115c:a1e0::2' },
    ]);
    expect(run).toHaveBeenCalledWith(
      'tailscale',
      ['status', '--json'],
      expect.objectContaining({
        timeout: 2000,
        shell: false,
        windowsHide: true,
      })
    );
  });

  it.each(['ENOENT', 'ETIMEDOUT', 'EACCES'])(
    'silently skips a probe failure (%s)',
    async (code) => {
      const run = vi
        .fn<typeof _probe>()
        .mockRejectedValue(Object.assign(new Error(code), { code }));
      await expect(discoverTailscaleHosts(run)).resolves.toEqual([]);
    }
  );

  it('silently skips malformed status output', async () => {
    const run = vi.fn<typeof _probe>().mockResolvedValue({ stdout: 'not JSON', stderr: '' });
    await expect(discoverTailscaleHosts(run)).resolves.toEqual([]);
  });
});
