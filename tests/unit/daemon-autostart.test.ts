import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  buildLinuxSystemdUnit,
  buildMacOSDaemonPlist,
  createDaemonAutoStartManager,
} from '../../electron/modules/daemon-sync/daemon-autostart';

const paths = {
  executablePath: '/usr/local/bin/oria-daemon',
  instanceDir: '/data/oria instance',
  logDir: '/data/oria logs',
};

const escapedPlist = () =>
  buildMacOSDaemonPlist({
    executablePath: '/bin/Oria & <test> "daemon"\'s',
    instanceDir: '/data/a&b',
    logDir: '/logs/<oria>',
  });

let homeDirectory: string;

beforeEach(() => {
  homeDirectory = mkdtempSync(join(tmpdir(), 'oria-daemon-autostart-'));
});

afterEach(() => {
  rmSync(homeDirectory, { recursive: true, force: true });
});

describe('service definitions', () => {
  it('sets LaunchAgent options and encodes dynamic XML text', () => {
    const plist = escapedPlist();
    expect(plist).toMatch(/<key>Label<\/key>\s*<string>ai\.oria\.daemon<\/string>/);
    expect(plist).toMatch(
      /<key>ProgramArguments<\/key>\s*<array>\s*<string>\/bin\/Oria &amp; &lt;test&gt; &quot;daemon&quot;&apos;s<\/string>\s*<string>--instance-dir<\/string>\s*<string>\/data\/a&amp;b<\/string>\s*<\/array>/
    );
    expect(plist).toMatch(/<key>RunAtLoad<\/key>\s*<true\/>/);
    expect(plist).toMatch(
      /<key>KeepAlive<\/key>\s*<dict>\s*<key>SuccessfulExit<\/key>\s*<false\/>/
    );
    expect(plist).toMatch(/<key>ProcessType<\/key>\s*<string>Background<\/string>/);
    expect(plist).toMatch(/<key>Nice<\/key>\s*<integer>5<\/integer>/);
    expect(plist).toMatch(
      /<key>StandardOutPath<\/key>\s*<string>\/logs\/&lt;oria&gt;\/oria-daemon\.stdout\.log<\/string>/
    );
    expect(plist).toMatch(
      /<key>StandardErrorPath<\/key>\s*<string>\/logs\/&lt;oria&gt;\/oria-daemon\.stderr\.log<\/string>/
    );
  });

  it.skipIf(process.platform !== 'darwin')('passes plutil lint on macOS', () => {
    const plistPath = join(homeDirectory, 'ai.oria.daemon.plist');
    writeFileSync(plistPath, escapedPlist());
    expect(
      execFileSync('/usr/bin/plutil', ['-lint', '--', plistPath], { encoding: 'utf8' })
    ).toContain('OK');
  });

  it('sets systemd restart and install options and keeps paths literal', () => {
    const unit = buildLinuxSystemdUnit({
      executablePath: '/opt/Oria test/%i/oria-daemon',
      instanceDir: '/data/"test"\\dir/${HOME} $USER; $(id) %n',
    });
    expect(unit.trim().split('\n')).toEqual([
      '[Unit]',
      'Description=Oria daemon',
      '',
      '[Service]',
      'ExecStart=:"/opt/Oria test/%%i/oria-daemon" --instance-dir "/data/\\"test\\"\\\\dir/${HOME} $USER; $(id) %%n"',
      'Restart=on-failure',
      'RestartSec=3',
      '',
      '[Install]',
      'WantedBy=default.target',
    ]);
  });

  it.each([
    '/opt/Oria "test"/daemon',
    "/opt/Oria's daemon",
    '/opt/Oria\\daemon',
    '/opt/?/daemon',
    '/opt/oria/',
  ])('rejects executable path %j that systemd cannot run directly', (executablePath) => {
    expect(() => buildLinuxSystemdUnit({ ...paths, executablePath })).toThrow('executablePath');
  });

  it.each(['', 'bin/oria-daemon', '/bin/oria\ndaemon', '/bin/oria\rdaemon', '/bin/oria\0daemon'])(
    'rejects executable path %j in both builders',
    (executablePath) => {
      expect(() => buildMacOSDaemonPlist({ ...paths, executablePath })).toThrow('executablePath');
      expect(() => buildLinuxSystemdUnit({ ...paths, executablePath })).toThrow('executablePath');
    }
  );

  it.each(['/data/oria\n[Install]', '/data/oria\rpath', '/data/oria\0path'])(
    'rejects unsafe directory path %j',
    (directory) => {
      expect(() => buildMacOSDaemonPlist({ ...paths, instanceDir: directory })).toThrow(
        'instanceDir'
      );
      expect(() => buildLinuxSystemdUnit({ ...paths, instanceDir: directory })).toThrow(
        'instanceDir'
      );
      expect(() => buildMacOSDaemonPlist({ ...paths, logDir: directory })).toThrow('logDir');
    }
  );
});

describe('daemon auto-start manager', () => {
  it.each([
    ['darwin', 'Library/LaunchAgents/ai.oria.daemon.plist', '<key>RunAtLoad</key>'],
    ['linux', '.config/systemd/user/oria-daemon.service', 'WantedBy=default.target'],
  ] as const)(
    'installs and removes the %s service around its OS hooks',
    async (platform, relativePath, marker) => {
      const servicePath = join(homeDirectory, relativePath);
      const calls: string[] = [];
      const manager = createDaemonAutoStartManager({
        platform,
        homeDirectory,
        activate: async (service) => {
          expect(service).toEqual({ platform, servicePath });
          expect(readFileSync(servicePath, 'utf8')).toContain(marker);
          calls.push('activate');
        },
        deactivate: async (service) => {
          expect(service).toEqual({ platform, servicePath });
          expect(statSync(servicePath).isFile()).toBe(true);
          calls.push('deactivate');
        },
      });

      expect(manager.getStatus()).toEqual({
        supported: true,
        enabled: false,
        platform,
        servicePath,
      });
      await manager.disable();
      await manager.enable({ ...paths, logDir: join(homeDirectory, 'logs') });
      expect(manager.getStatus().enabled).toBe(true);
      expect(statSync(servicePath).mode & 0o777).toBe(0o644);
      expect(readdirSync(dirname(servicePath))).toEqual([relativePath.split('/').at(-1)]);
      await manager.disable();
      await manager.disable();
      expect(readdirSync(dirname(servicePath))).toEqual([]);
      expect(manager.getStatus().enabled).toBe(false);
      expect(calls).toEqual(['activate', 'deactivate']);
    }
  );

  it('does not create a definition or activate when validation fails', async () => {
    const manager = createDaemonAutoStartManager({
      platform: 'linux',
      homeDirectory,
      activate: () => {
        throw new Error('Unexpected activation');
      },
    });
    await expect(manager.enable({ ...paths, executablePath: 'oria-daemon' })).rejects.toThrow(
      'executablePath'
    );
    expect(manager.getStatus().enabled).toBe(false);
    expect(readdirSync(homeDirectory)).toEqual([]);
  });

  it('keeps the definition available when unloading fails and allows retry', async () => {
    let daemonBusy = true;
    const manager = createDaemonAutoStartManager({
      platform: 'linux',
      homeDirectory,
      deactivate: () => {
        if (daemonBusy) throw new Error('daemon busy');
      },
    });
    await manager.enable(paths);
    await expect(manager.disable()).rejects.toThrow('daemon busy');
    expect(manager.getStatus().enabled).toBe(true);
    daemonBusy = false;
    await manager.disable();
    expect(manager.getStatus().enabled).toBe(false);
  });

  it('orders a disable called during activation after the activation hook', async () => {
    let finishActivation!: () => void;
    const activation = new Promise<void>((resolve) => {
      finishActivation = resolve;
    });
    const calls: string[] = [];
    const manager = createDaemonAutoStartManager({
      platform: 'linux',
      homeDirectory,
      activate: async () => {
        await activation;
        calls.push('activate');
      },
      deactivate: () => {
        calls.push('deactivate');
      },
    });
    const enabling = manager.enable(paths);
    const disabling = manager.disable();
    finishActivation();
    await Promise.all([enabling, disabling]);
    expect(calls).toEqual(['activate', 'deactivate']);
    expect(manager.getStatus().enabled).toBe(false);
  });

  it('installs and removes a Windows Startup launcher cleanly', async () => {
    const calls: string[] = [];
    const manager = createDaemonAutoStartManager({
      platform: 'win32',
      homeDirectory,
      activate: () => {
        calls.push('activate');
      },
      deactivate: () => {
        calls.push('deactivate');
      },
    });
    expect(manager.getStatus().supported).toBe(true);
    expect(manager.getStatus().enabled).toBe(false);
    await manager.enable(paths);
    expect(manager.getStatus().enabled).toBe(true);
    expect(manager.getStatus().servicePath).toContain('OriaDaemon.cmd');
    await manager.disable();
    expect(calls).toEqual(['activate', 'deactivate']);
    expect(manager.getStatus().enabled).toBe(false);
  });

  it('reports unsupported platforms and leaves the home directory alone', async () => {
    const manager = createDaemonAutoStartManager({ platform: 'freebsd', homeDirectory });
    expect(manager.getStatus()).toEqual({
      supported: false,
      enabled: false,
      platform: 'freebsd',
      servicePath: null,
    });
    await expect(manager.enable(paths)).rejects.toThrow('freebsd');
    await manager.disable();
    expect(readdirSync(homeDirectory)).toEqual([]);
  });
});
