import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { parse } from 'yaml';
import { verifyLinuxPty } from '../../tools/rpe-preflight/linux-pty.mjs';
import { upgradeBaseline } from '../../tools/rpe-preflight/upgrade-baseline.mjs';

const probe = vi.hoisted(() => vi.fn());
vi.mock('node:child_process', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:child_process')>()),
  spawnSync: probe,
}));

const platforms = ['darwin', 'linux', 'win32'];

describe('installed desktop upgrade rehearsal', () => {
  it.each(platforms)('restores the Beta.16 offline copy on %s', (platform) => {
    const options = { legacy: false, beta15: false, beta16: true, direct: false, platform };
    expect(upgradeBaseline(options)).toMatchObject({
      previous: '1.0.0-beta.16',
      rpe: '2.5.0',
      schema: 1,
      offlineRestore: true,
    });
    for (const conflict of ['legacy', 'beta15', 'direct']) {
      expect(() => upgradeBaseline({ ...options, [conflict]: true })).toThrow();
    }
  });

  it.each(platforms)('restores the Beta.15 offline copy on %s', (platform) => {
    const plan = upgradeBaseline({ legacy: false, beta15: true, direct: false, platform });
    expect(plan).toMatchObject({
      previous: '1.0.0-beta.15',
      rpe: '2.5.0',
      schema: 1,
      offlineRestore: true,
    });
    expect(Object.keys(plan.checksums).sort()).toEqual([
      '-arm64.zip',
      '-x64.zip',
      '.AppImage',
      '.exe',
    ]);
    for (const pin of Object.values(plan.checksums)) expect(pin).toMatch(/^[a-f0-9]{64}$/);
  });

  it.each(platforms)('retains both 2.4.2 migration baselines on %s', (platform) => {
    for (const legacy of [true, false]) {
      const options = { platform, legacy, beta15: false, direct: false };
      expect(upgradeBaseline(options)).toMatchObject({
        previous: legacy ? '1.0.0-beta.12' : '1.0.0-beta.14',
        rpe: '2.4.2',
        schema: 0,
        offlineRestore: platform === 'win32',
      });
    }
  });

  it('rejects conflicting requests before installation and retains the old Windows diagnostic', () => {
    const options = { platform: 'win32', legacy: false, beta15: true, direct: false };
    expect(() => upgradeBaseline({ ...options, legacy: true })).toThrow();
    expect(() => upgradeBaseline({ ...options, direct: true })).toThrow();
    expect(upgradeBaseline({ ...options, beta15: false, direct: true }).offlineRestore).toBe(false);
  });

  it('checks the Linux release on 24.04 and runs older AppImages only on the newer host', () => {
    const flow = parse(readFileSync('.github/workflows/release.yml', 'utf8'));
    const linux = flow.jobs['release-linux'];
    expect(linux['runs-on']).toBe('${{ matrix.host }}');
    expect(linux.strategy.matrix.host).toBe(
      `\${{ fromJSON((inputs.verify_upgrade || inputs.beta15_baseline) && '["ubuntu-24.04","ubuntu-26.04"]' || '["ubuntu-24.04"]') }}`
    );
    const steps = linux.steps as { run?: string; uses?: string; if?: string }[];
    const build = steps.findIndex((step) => step.run?.startsWith('npx electron-builder --linux'));
    const smoke = steps.findIndex((step) => step.run?.includes('npm run verify:package-runtime'));
    const upload = steps.findIndex((step) => step.uses?.startsWith('actions/upload-artifact@'));
    expect(build).toBeGreaterThanOrEqual(0);
    expect(smoke).toBeGreaterThan(build);
    expect(steps[smoke].if).toBeUndefined();
    const script = steps[smoke].run;
    expect(script).toContain('test "${#images[@]}" = 1');
    expect(script).toContain('"${images[0]}" --appimage-extract >/dev/null');
    expect(script).toContain('app="$stage/squashfs-root"');
    expect(script).toContain('Exec=AppRun %U');
    expect(script).toContain('--executable "$app/oria" --resources "$app/resources"');
    expect(upload).toBeGreaterThan(smoke);
    expect(steps[upload].if).toContain("matrix.host == 'ubuntu-24.04'");
    const runs = steps.filter((step) => step.run?.includes('rehearse-desktop-upgrade.mjs'));
    expect(runs).toHaveLength(1);
    expect(runs[0].if).toContain("matrix.host == 'ubuntu-26.04'");
  });

  it('checks the extracted PTY before setting up the installed desktop', () => {
    const script = readFileSync('tools/rehearse-desktop-upgrade.mjs', 'utf8');
    expect(script).toContain('copyFileSync(file, image)');
    expect(script).toContain('chmodSync(image, 0o755)');
    expect(script).not.toContain('chmodSync(file,');
    const check = script.indexOf("verifyLinuxPty(join(stage, 'squashfs-root', 'oria'))");
    expect(check).toBeGreaterThan(script.indexOf('--appimage-extract'));
    expect(check).toBeLessThan(script.indexOf("run('sudo'"));
    probe.mockReturnValueOnce({ status: 0, stdout: 'ORIA_LINUX_PTY_LOADED\n' });
    verifyLinuxPty('/test app/oria');
    expect(probe).toHaveBeenCalledWith(
      '/test app/oria',
      ['-e', expect.stringContaining('node-pty/build/Release/pty.node')],
      expect.objectContaining({
        env: expect.objectContaining({ ELECTRON_RUN_AS_NODE: '1' }),
        timeout: 30_000,
      })
    );
  });

  it('preserves Linux loader errors and rejects a silent or failed probe', () => {
    probe.mockReturnValueOnce({ status: 1, stdout: '', stderr: 'GLIBC_2.42 not found' });
    expect(() => verifyLinuxPty('oria')).toThrow('GLIBC_2.42 not found');
    probe.mockReturnValueOnce({ status: 0, stdout: '' });
    expect(() => verifyLinuxPty('oria')).toThrow('No binding confirmation');
    probe.mockReturnValueOnce({ status: 1, stdout: 'ORIA_LINUX_PTY_LOADED\n' });
    expect(() => verifyLinuxPty('oria')).toThrow('status=1');
    probe.mockReturnValueOnce({ error: new Error('ETIMEDOUT') });
    expect(() => verifyLinuxPty('oria')).toThrow('ETIMEDOUT');
  });

  it('runs Beta.16 against built artifacts without drafting a release', () => {
    const flow = parse(readFileSync('.github/workflows/release.yml', 'utf8'));
    expect(flow.on.workflow_dispatch.inputs.beta16_baseline).toMatchObject({
      type: 'boolean',
      default: false,
    });
    expect(flow.env.ORIA_BETA16_BASELINE).toBe('${{ inputs.beta16_baseline }}');
    expect(flow.env.ORIA_INVALID_REHEARSAL).toContain('inputs.beta16_baseline');
    const job = flow.jobs['verify-beta16'];
    expect(job.if).toContain("github.event_name == 'workflow_dispatch' && inputs.beta16_baseline");
    expect(job.needs).toEqual(['release-mac', 'release-win', 'release-linux']);
    expect(job.strategy.matrix.include).toEqual([
      { host: 'macos-latest', artifact: 'oria-macos' },
      { host: 'macos-26-intel', artifact: 'oria-macos' },
      { host: 'windows-latest', artifact: 'oria-windows-x64' },
      { host: 'ubuntu-24.04', artifact: 'oria-linux-x64' },
      { host: 'ubuntu-26.04', artifact: 'oria-linux-x64' },
    ]);
    expect(job['runs-on']).toBe('${{ matrix.host }}');
    const steps = job.steps as { run?: string; uses?: string }[];
    const download = steps.findIndex((step) => step.uses?.startsWith('actions/download-artifact@'));
    const rehearsal = steps.findIndex((step) => step.run?.includes('rehearse-desktop-upgrade.mjs'));
    expect(download).toBeGreaterThanOrEqual(0);
    expect(rehearsal).toBeGreaterThan(download);
    expect(steps[download]).toMatchObject({
      with: { name: '${{ matrix.artifact }}', path: 'release-upload' },
    });
    expect(steps.slice(download + 1, rehearsal).map((step) => step.run)).toEqual([
      'shasum -a 256 -c SHA256SUMS-*.txt',
      'sha256sum -c SHA256SUMS-*.txt',
    ]);
    expect(flow.jobs['publish-draft-release'].if).toContain('!inputs.beta16_baseline');
  });

  it('keeps the older rehearsals separate from artifact uploads and draft releases', () => {
    const flow = parse(readFileSync('.github/workflows/release.yml', 'utf8'));
    expect(flow.on.workflow_dispatch.inputs.beta15_baseline).toMatchObject({
      type: 'boolean',
      default: false,
    });
    expect(flow.env.ORIA_BETA15_BASELINE).toBe('${{ inputs.beta15_baseline }}');
    for (const name of ['release-mac', 'release-win', 'release-linux']) {
      const steps = flow.jobs[name].steps as { run?: string; uses?: string; if?: string }[];
      expect(steps[0].if).toBe("env.ORIA_INVALID_REHEARSAL == 'true'");
      expect(steps[0].run).toContain('exit 1');
      const runs = steps.filter((step) => step.run?.includes('rehearse-desktop-upgrade.mjs'));
      expect(runs.length).toBeGreaterThan(0);
      for (const step of runs) {
        expect(step.if).toContain(
          "github.event_name == 'workflow_dispatch' && (inputs.verify_upgrade || inputs.beta15_baseline)"
        );
      }
      const uploads = steps.filter((step) => step.uses?.startsWith('actions/upload-artifact@'));
      expect(uploads).toHaveLength(1);
      for (const option of Object.keys(flow.on.workflow_dispatch.inputs)) {
        if (option === 'beta16_baseline') expect(uploads[0].if).not.toContain('!inputs.' + option);
        else expect(uploads[0].if).toContain('!inputs.' + option);
        expect(flow.jobs['publish-draft-release'].if).toContain('!inputs.' + option);
      }
    }
    expect(flow.jobs['publish-draft-release'].if).toContain(
      "startsWith(github.ref, 'refs/tags/v') && !inputs.verify_upgrade && !inputs.beta15_baseline"
    );
  });
});
