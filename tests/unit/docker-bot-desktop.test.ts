import { afterEach, describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  HOST_PROBE_COMMAND,
  parseHostCapabilities,
  computeAdaptiveContainerSpec,
  buildDockerDeployPlan,
  DEFAULT_BOT_DESKTOP_IMAGE,
  type RemoteHostCapabilities,
} from '../../electron/modules/sandbox/docker-bot-desktop';

const host = (overrides: Partial<RemoteHostCapabilities> = {}): RemoteHostCapabilities => ({
  os: 'linux',
  arch: 'amd64',
  cpuCores: 8,
  ramTotalMB: 8192,
  diskFreeGB: 30,
  dockerInstalled: true,
  dockerDaemonReady: true,
  isAndroidOmarchy: false,
  ...overrides,
});
const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));
function fixture(files: Record<string, string>) {
  const dir = mkdtempSync(join(tmpdir(), 'oria-docker-test-'));
  dirs.push(dir);
  for (const [name, content] of Object.entries(files))
    writeFileSync(join(dir, name), content, { mode: 0o755 });
  return dir;
}

describe('host capability parser', () => {
  it.each([
    ['Linux', 'x86_64', 'linux', 'amd64'],
    ['Linux Microsoft WSL2', 'aarch64', 'linux', 'arm64'],
    ['Darwin', 'arm64', 'darwin', 'arm64'],
    ['MINGW64_NT-10.0', 'AMD64', 'windows', 'amd64'],
    ['CYGWIN_NT-10.0', 'x86_64', 'windows', 'amd64'],
    ['MSYS_NT-10.0', 'arm64', 'windows', 'arm64'],
  ])('normalizes %s / %s', (os, arch, expectedOS, expectedArch) => {
    expect(
      parseHostCapabilities(
        `OS=${os}\r\nARCH=${arch}\nCPU_CORES=8\nRAM_TOTAL_MB=8192\nDISK_FREE_GB=20.5\nDOCKER_VERSION=Docker version 27.1.0, build abc\nDOCKER_READY=1`
      )
    ).toEqual({
      os: expectedOS,
      arch: expectedArch,
      cpuCores: 8,
      ramTotalMB: 8192,
      diskFreeGB: 20.5,
      dockerInstalled: true,
      dockerDaemonReady: true,
      isAndroidOmarchy: false,
      dockerVersion: 'Docker version 27.1.0, build abc',
    });
  });
  it('defaults unknown and malformed fields conservatively', () => {
    expect(parseHostCapabilities('')).toEqual({
      os: 'unknown',
      arch: 'unknown',
      cpuCores: 1,
      ramTotalMB: 0,
      diskFreeGB: 0,
      dockerInstalled: false,
      dockerDaemonReady: false,
      isAndroidOmarchy: false,
    });
    expect(
      parseHostCapabilities(
        'OS=plan9\nARCH=sparc\nCPU_CORES=-2\nRAM_TOTAL_MB=Infinity\nDISK_FREE_GB=4oops\nDOCKER_READY=true'
      )
    ).toMatchObject({
      os: 'unknown',
      arch: 'unknown',
      cpuCores: 1,
      ramTotalMB: 0,
      diskFreeGB: 0,
      dockerDaemonReady: false,
    });
  });
  it.each([
    ['Linux', 'x86_64', 'linux', 'amd64'],
    ['MINGW64_NT-10.0', 'AMD64', 'windows', 'amd64'],
  ])(
    'executes the %s probe branch with a ready Docker daemon',
    (os, arch, expectedOS, expectedArch) => {
      const dir = fixture({
        uname: `#!/bin/sh\ncase "$1" in -s) echo ${os};; -m) echo ${arch};; esac`,
        nproc: '#!/bin/sh\necho 12',
        'powershell.exe': '#!/bin/sh\necho 16384',
        awk: '#!/bin/sh\ncase "$*" in */proc/meminfo*) printf 16384;; *) exec /usr/bin/awk "$@";; esac',
        df: '#!/bin/sh\nprintf "Filesystem 1024-blocks Used Available Capacity Mounted\\n/dev/a 99999999 100 31457280 1%% /\\n"',
        docker:
          '#!/bin/sh\ncase "$1" in --version) echo "Docker version 27.1.0, build abc";; info) exit 0;; *) exit 1;; esac',
      });
      const output = execFileSync('/bin/sh', ['-c', HOST_PROBE_COMMAND], {
        env: { PATH: dir, NUMBER_OF_PROCESSORS: '12' },
        encoding: 'utf8',
      });
      expect(parseHostCapabilities(output)).toMatchObject({
        os: expectedOS,
        arch: expectedArch,
        cpuCores: 12,
        ramTotalMB: 16384,
        diskFreeGB: 30,
        dockerInstalled: true,
        dockerDaemonReady: true,
      });
    }
  );
  it.each(['Linux', 'unknown', 'Android'])('recognizes Android Omarchy on %s', (os) => {
    expect(
      parseHostCapabilities(
        `OS=${os}\nARCH=aarch64\nANDROID_OMARCHY=1\nTAILSCALE_IP=100.101.102.103`
      )
    ).toMatchObject({
      os: 'android',
      arch: 'arm64',
      isAndroidOmarchy: true,
      tailscaleIp: '100.101.102.103',
    });
  });
  it.each(['Darwin', 'Windows'])('preserves %s with an Android marker', (os) => {
    expect(parseHostCapabilities(`OS=${os}\nANDROID_OMARCHY=1`).os).toBe(os.toLowerCase());
  });
  it.each(['100.64.0.1', '192.168.1.20', '0.0.0.0', '255.255.255.255'])(
    'accepts reported IPv4 %s',
    (ip) => {
      expect(parseHostCapabilities(`TAILSCALE_IP=${ip}`).tailscaleIp).toBe(ip);
    }
  );
  it.each([
    '',
    '100.256.0.1',
    '100.1.2',
    '100.1.2.3.4',
    '100.1.2.-1',
    '100.01.2.3',
    '::1',
    'garbage',
    '100.1.2.3;id',
  ])('ignores malformed IPv4 %j', (ip) => {
    expect(parseHostCapabilities(`TAILSCALE_IP=${ip}`).tailscaleIp).toBeUndefined();
  });
  it('requires an exact Android marker', () => {
    expect(parseHostCapabilities('OS=Linux\nANDROID_OMARCHY=true')).toMatchObject({
      os: 'linux',
      isAndroidOmarchy: false,
    });
  });
  it.each(['prefix', 'launcher'])(
    'detects Android using %s and reports the first Tailscale IPv4',
    (signal) => {
      const dir = fixture({
        uname: '#!/bin/sh\ncase "$1" in -s) echo Linux;; -m) echo aarch64;; esac',
        tailscale: '#!/bin/sh\nprintf "100.101.102.103\\n100.101.102.104\\n"',
        head: '#!/bin/sh\nIFS= read -r first; printf "%s\\n" "$first"',
        ...(signal === 'launcher' ? { 'omarchy-launch': '#!/bin/sh\nexit 0' } : {}),
      });
      const output = execFileSync('/bin/sh', ['-c', HOST_PROBE_COMMAND], {
        env: { PATH: dir, PREFIX: signal === 'prefix' ? '/data/data/com.termux/files/usr' : '' },
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      expect(parseHostCapabilities(output)).toMatchObject({
        os: 'android',
        isAndroidOmarchy: true,
        tailscaleIp: '100.101.102.103',
        dockerInstalled: false,
      });
    }
  );
  it('succeeds when all external probe tools are missing', () => {
    const output = execFileSync('/bin/sh', ['-c', HOST_PROBE_COMMAND], {
      env: { PATH: fixture({}) },
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    expect(parseHostCapabilities(output)).toMatchObject({ os: 'unknown', isAndroidOmarchy: false });
    expect(parseHostCapabilities(output).tailscaleIp).toBeUndefined();
  });
  it('distinguishes a stopped daemon from missing Docker', () => {
    expect(parseHostCapabilities('DOCKER_VERSION=27.1\nDOCKER_READY=0')).toMatchObject({
      dockerInstalled: true,
      dockerDaemonReady: false,
    });
  });
  it('runs the one-line POSIX probe on macOS without Docker', () => {
    const dir = fixture({
      uname: '#!/bin/sh\ncase "$1" in -s) echo Darwin;; -m) echo arm64;; esac',
      sysctl: '#!/bin/sh\ncase "$2" in hw.ncpu) echo 8;; hw.memsize) echo 8589934592;; esac',
      df: '#!/bin/sh\nprintf "Filesystem 1024-blocks Used Available Capacity Mounted\\n/dev/a 99999999 100 20971520 1%% /\\n"',
      awk: `#!/bin/sh\nexec /usr/bin/awk "$@"`,
    });
    expect(HOST_PROBE_COMMAND).not.toMatch(/[\r\n]/);
    const output = execFileSync('/bin/sh', ['-c', HOST_PROBE_COMMAND], {
      env: { PATH: dir },
      encoding: 'utf8',
    });
    expect(
      output
        .trim()
        .split('\n')
        .map((line) => line.split('=')[0])
    ).toEqual([
      'OS',
      'ARCH',
      'CPU_CORES',
      'RAM_TOTAL_MB',
      'DISK_FREE_GB',
      'DOCKER_VERSION',
      'DOCKER_READY',
      'ANDROID_OMARCHY',
      'TAILSCALE_IP',
    ]);
    expect(parseHostCapabilities(output)).toMatchObject({
      os: 'darwin',
      arch: 'arm64',
      cpuCores: 8,
      ramTotalMB: 8192,
      diskFreeGB: 20,
      dockerInstalled: false,
    });
  });
});

describe('adaptive resources', () => {
  it.each([false, true])(
    'recommends direct Android access even with Docker installed=%s',
    (dockerInstalled) => {
      const spec = computeAdaptiveContainerSpec(
        host({
          os: 'android',
          isAndroidOmarchy: true,
          dockerInstalled,
          dockerDaemonReady: false,
          diskFreeGB: 1,
        })
      );
      expect(spec.recommendedTransport).toBe('android-omarchy-direct');
      expect(spec.blockedReason).toBe(
        'Android Omarchy pocket server detected — Docker is not required. Connect directly over SSH and loopback VNC (127.0.0.1:5901) via LAN or Tailscale.'
      );
      expect(() => buildDockerDeployPlan(spec)).toThrow(spec.blockedReason);
    }
  );
  it('recommends Docker for ordinary hosts', () => {
    expect(computeAdaptiveContainerSpec(host()).recommendedTransport).toBe('docker');
  });
  it.each([
    [2048, 1024],
    [8192, 2816],
    [32768, 8192],
  ])('allocates memory on a %i MB host', (ramTotalMB, memoryMB) => {
    expect(computeAdaptiveContainerSpec(host({ ramTotalMB }))).toMatchObject({
      memoryMB,
      cpus: 4,
      shmSizeMB: 256,
      style: 'gnome-clean',
      profiles: [],
      resolution: '1440x900',
      restartPolicy: 'no',
    });
  });
  it('enables browser resources and always-on restart with deduplicated profiles', () => {
    expect(
      computeAdaptiveContainerSpec(host(), {
        style: 'omarchy',
        profiles: ['browser', 'always-on', 'browser', 'devtools', 'docs-rpe'],
      })
    ).toMatchObject({
      memoryMB: 3328,
      shmSizeMB: 1024,
      restartPolicy: 'unless-stopped',
      style: 'omarchy',
      profiles: ['browser', 'always-on', 'devtools', 'docs-rpe'],
    });
  });
  it.each([
    [1, 1],
    [3, 1],
    [6, 3],
    [32, 4],
    [NaN, 1],
  ])('caps CPU allocation for %s cores', (cpuCores, cpus) => {
    expect(computeAdaptiveContainerSpec(host({ cpuCores })).cpus).toBe(cpus);
  });
  it('warns on low RAM and disk, while allowing unknown disk capacity', () => {
    const spec = computeAdaptiveContainerSpec(host({ ramTotalMB: 2048, diskFreeGB: 4 }));
    expect(spec.warnings.join(' ')).toMatch(/RAM/);
    expect(spec.warnings.join(' ')).toMatch(/disk/i);
    expect(spec.blockedReason).toBeUndefined();
    expect(computeAdaptiveContainerSpec(host({ diskFreeGB: 0 })).blockedReason).toBeUndefined();
  });
  it.each([
    [{ diskFreeGB: 3.9 }, /4 GB/],
    [{ dockerInstalled: false }, /Docker.*install/i],
    [{ dockerDaemonReady: false }, /daemon/i],
  ] as const)('blocks unavailable hosts %j', (overrides, reason) => {
    const spec = computeAdaptiveContainerSpec(host(overrides));
    expect(spec.blockedReason).toMatch(reason);
    expect(() => buildDockerDeployPlan(spec)).toThrow();
  });
  it.each(['099x900', '1440x90', '10000x900', '1440x900;id', '1440x900\n'])(
    'rejects resolution %j',
    (resolution) => {
      expect(() => computeAdaptiveContainerSpec(host(), { resolution })).toThrow(/resolution/i);
    }
  );
  it('rejects unknown style and profiles', () => {
    expect(() => computeAdaptiveContainerSpec(host(), { style: 'evil' as never })).toThrow(
      /style/i
    );
    expect(() => computeAdaptiveContainerSpec(host(), { profiles: ['evil' as never] })).toThrow(
      /profile/i
    );
  });
});

describe('deploy planner', () => {
  it.each(['gnome-clean', 'omarchy'] as const)(
    'passes %s and adaptive flags without exposing public ports',
    (style) => {
      const plan = buildDockerDeployPlan(
        computeAdaptiveContainerSpec(host(), { style, profiles: ['browser'] })
      );
      expect(plan.imageRef).toBe(DEFAULT_BOT_DESKTOP_IMAGE);
      expect(plan.dockerRunArgs).toEqual(
        expect.arrayContaining([
          '--memory',
          '3328m',
          '--cpus',
          '4',
          '--shm-size',
          '1024m',
          '--restart',
          'no',
          `ORIA_DESKTOP_STYLE=${style}`,
          'ORIA_PROFILES=browser',
          'VNC_RESOLUTION=1440x900',
          'VNC_PASSWORD',
          '127.0.0.1:5901:5901',
          '127.0.0.1:6080:6080',
        ])
      );
      expect(plan.dockerRunArgs.filter((_, i, args) => args[i - 1] === '-p')).toEqual([
        '127.0.0.1:5901:5901',
        '127.0.0.1:6080:6080',
      ]);
      expect(plan.deployScript).not.toContain('.ssh');
      expect(plan.deployScript).not.toContain('.gitconfig');
      expect(plan.deployScript).not.toContain('SSH_AUTH_SOCK');
    }
  );
  it.each(['bad;id', 'bad\nname', '-option', 'a'.repeat(65)])(
    'rejects container names %j',
    (containerName) => {
      expect(() =>
        buildDockerDeployPlan(computeAdaptiveContainerSpec(host()), { containerName })
      ).toThrow();
    }
  );
  it.each(['img;id', '$(id)', '-image', 'repo:tag\n', 'repo name', 'https://ghcr.io/a/b'])(
    'rejects images %j',
    (imageRef) => {
      expect(() =>
        buildDockerDeployPlan(computeAdaptiveContainerSpec(host()), { imageRef })
      ).toThrow();
    }
  );
  it.each([0, 1023, 65536, 1234.5, NaN])('rejects invalid port %s', (port) => {
    for (const key of ['vncPort', 'wsPort'])
      expect(() =>
        buildDockerDeployPlan(computeAdaptiveContainerSpec(host()), { [key]: port })
      ).toThrow();
  });
  it.each([
    '/tmp/a;id',
    '/tmp/$(id)',
    '/tmp/a\nb',
    '/tmp/`id`',
    '/tmp/a,b',
    '/home/user/.ssh',
    '~/.ssh',
  ])('rejects unsafe workspace %j', (workspaceHostPath) => {
    expect(() =>
      buildDockerDeployPlan(computeAdaptiveContainerSpec(host(), { workspaceHostPath }))
    ).toThrow();
  });
  it.each([
    'registry.example:5000/team/desktop:v1',
    `ghcr.io/team/desktop@sha256:${'a'.repeat(64)}`,
  ])('accepts Docker reference %s', (imageRef) => {
    expect(
      buildDockerDeployPlan(computeAdaptiveContainerSpec(host()), { imageRef }).dockerRunArgs.at(-1)
    ).toBe(imageRef);
  });
  it('supports Windows workspace paths and rejects injection through a caller-provided spec', () => {
    const spec = computeAdaptiveContainerSpec(host(), {
      workspaceHostPath: 'C:\\Users\\Developer\\My Project',
    });
    expect(buildDockerDeployPlan(spec).dockerRunArgs).toContain(
      'C:\\Users\\Developer\\My Project:/workspace'
    );
    expect(() => buildDockerDeployPlan({ ...spec, resolution: '1440x900;id' })).toThrow();
    expect(() => buildDockerDeployPlan({ ...spec, memoryMB: '1024;id' as never })).toThrow();
    expect(() => buildDockerDeployPlan({ ...spec, restartPolicy: 'no;id' as never })).toThrow();
  });
  it('rejects unsafe build context and colliding ports', () => {
    expect(() =>
      buildDockerDeployPlan(computeAdaptiveContainerSpec(host()), {
        fallbackContextDir: '/tmp/$(id)',
      })
    ).toThrow();
    expect(() =>
      buildDockerDeployPlan(computeAdaptiveContainerSpec(host()), { vncPort: 6080 })
    ).toThrow();
  });

  function execute(
    pullFails: boolean,
    fallback: boolean,
    buildFails = false,
    password = 'secret $not-a-command',
    mounts = false
  ) {
    const dir = fixture({
      docker: `#!/bin/sh\nprintf '%s\\n' "$1" >> "$LOG"
if [ "$1" = run ]; then printf '%s\\n' "$@" > "$ARGS"; printf '%s' "$VNC_PASSWORD" > "$SECRET"; fi
case "$1" in pull) exit ${pullFails ? 1 : 0};; build) exit ${buildFails ? 1 : 0};; rm) exit 1;; esac\n`,
    });
    const plan = buildDockerDeployPlan(
      computeAdaptiveContainerSpec(host(), {
        mountGitConfig: mounts,
        forwardSshAgent: mounts,
        workspaceHostPath: mounts ? '/tmp/my project' : undefined,
      }),
      { fallbackContextDir: fallback ? '/tmp/build context' : undefined }
    );
    const result = spawnSync('/bin/sh', ['-c', plan.deployScript], {
      encoding: 'utf8',
      env: {
        PATH: dir,
        LOG: join(dir, 'log'),
        ARGS: join(dir, 'args'),
        SECRET: join(dir, 'secret'),
        HOME: '/tmp/test home',
        SSH_AUTH_SOCK: '/tmp/my agent.sock',
        VNC_PASSWORD: password,
      },
    });
    return { result, dir };
  }
  it.each([
    [false, true, 'pull\nrm\nrun\n'],
    [true, true, 'pull\nbuild\nrm\nrun\n'],
  ] as const)(
    'executes pull/build fallback in order (pullFails=%s)',
    (pullFails, fallback, log) => {
      const { result, dir } = execute(pullFails, fallback);
      expect(result.status, result.stderr).toBe(0);
      expect(readFileSync(join(dir, 'log'), 'utf8')).toBe(log);
      expect(readFileSync(join(dir, 'secret'), 'utf8')).toBe('secret $not-a-command');
    }
  );
  it.each([
    [true, false, false, 'pull\n'],
    [true, true, true, 'pull\nbuild\n'],
  ] as const)(
    'does not remove the old container when image preparation fails',
    (pullFails, fallback, buildFails, log) => {
      const { result, dir } = execute(pullFails, fallback, buildFails);
      expect(result.status).not.toBe(0);
      expect(readFileSync(join(dir, 'log'), 'utf8')).toBe(log);
    }
  );
  it('fails before Docker operations without a password', () => {
    expect(execute(false, true, false, '').result.status).not.toBe(0);
  });
  it('expands only explicitly requested mounts and preserves spaces', () => {
    const { result, dir } = execute(false, false, false, 'secret', true);
    expect(result.status, result.stderr).toBe(0);
    const args = readFileSync(join(dir, 'args'), 'utf8');
    expect(args).toContain('/tmp/test home/.gitconfig:/root/.gitconfig:ro\n');
    expect(args).toContain('/tmp/my agent.sock:/run/host-ssh-agent\n');
    expect(args).toContain('SSH_AUTH_SOCK=/run/host-ssh-agent\n');
    expect(args).toContain('/tmp/my project:/workspace\n');
    expect(args).not.toContain('.ssh');
  });
});
