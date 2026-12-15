// @vitest-environment node
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

const publicIds = {
  ORIA_GOOGLE_DESKTOP_CLIENT_ID: ('0-testonly.' + 'apps.googleusercontent.com'),
  ORIA_GOOGLE_DESKTOP_CLIENT_SECRET: ('GOCSPX-' + 'abcdefghijklmnopqrstuvwxyz_-'),
  ORIA_MICROSOFT_DESKTOP_CLIENT_ID: '00000000-0000-4000-8000-000000000000',
  ORIA_GITHUB_DESKTOP_CLIENT_ID: 'Ov23liAbCdEf01234567',
};
const verifier = 'tools/verify-desktop-logins.mjs';

function verifyInputs(env: Record<string, string>, builtRoot?: string) {
  // Never inherit a developer's login or build configuration.
  const result = spawnSync(
    process.execPath,
    [resolve(verifier), ...(builtRoot ? ['--built'] : [])],
    {
      cwd: builtRoot,
      env,
      encoding: 'utf8',
      timeout: 10_000,
    }
  );
  if (result.error) throw result.error;
  return { status: result.status, output: result.stdout + result.stderr };
}

describe('desktop login release wiring', () => {
  it('rejects stale IDs, incomplete bundles and leakage outside main without echoing IDs', () => {
    const root = mkdtempSync(join(tmpdir(), 'oria-release-check-'));
    const bundle = (target: string, code: string) => {
      const dir = join(root, 'out', target, 'chunks');
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'index.mjs'), code);
    };
    try {
      for (const target of ['main', 'preload', 'renderer']) bundle(target, 'export default {};');
      expect(verifyInputs({}, root).status).toBe(0);
      expect(verifyInputs(publicIds, root).status).toBe(1);
      bundle('main', 'export default ' + JSON.stringify(publicIds));
      expect(verifyInputs(publicIds, root).status).toBe(0);
      const stale = verifyInputs({}, root);
      expect(stale.status).toBe(1);
      expect(stale.output).toContain('Unexpected desktop login assignment');
      expect(stale.output).not.toContain(publicIds.ORIA_GOOGLE_DESKTOP_CLIENT_ID);
      bundle('renderer', JSON.stringify(publicIds.ORIA_GITHUB_DESKTOP_CLIENT_ID));
      expect(verifyInputs(publicIds, root).status).toBe(1);
      bundle('renderer', JSON.stringify(publicIds.ORIA_GOOGLE_DESKTOP_CLIENT_SECRET));
      const leaked = verifyInputs(publicIds, root);
      expect(leaked.status).toBe(1);
      expect(leaked.output).not.toContain(publicIds.ORIA_GOOGLE_DESKTOP_CLIENT_SECRET);
      bundle('renderer', 'export default {};');
      bundle('preload', JSON.stringify(publicIds.ORIA_GOOGLE_DESKTOP_CLIENT_SECRET));
      expect(verifyInputs(publicIds, root).status).toBe(1);
      bundle('preload', JSON.stringify(publicIds));
      expect(verifyInputs(publicIds, root).status).toBe(1);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 30000);
  it('passes only public Actions variables to each platform build before packaging', () => {
    type Step = { run?: string; env?: Record<string, string>; 'continue-on-error'?: boolean };
    const workflow = parse(readFileSync('.github/workflows/release.yml', 'utf8')) as {
      jobs: Record<string, { steps: Step[] }>;
    };
    const variables = Object.fromEntries(
      Object.keys(publicIds).map((name) => [name, '${{ vars.' + name + ' }}'])
    );
    const releaseJobs = Object.entries(workflow.jobs).filter(([, job]) =>
      job.steps.some((step) =>
        /^(npm run build:release|npx electron-builder)\b/.test(step.run ?? '')
      )
    );
    expect(releaseJobs.map(([name]) => name).sort()).toEqual([
      'release-linux',
      'release-mac',
      'release-win',
    ]);
    for (const [name, { steps }] of releaseJobs) {
      const builds = steps.filter((step) => /npm run build\b/.test(step.run ?? ''));
      expect(builds).toHaveLength(1);
      const [build] = builds;
      expect(build.run).toBe('npm run build:release');
      expect(build.env).toEqual(variables);
      expect(build['continue-on-error'] ?? false).toBe(false);
      expect(JSON.stringify(build)).not.toMatch(/\bsecrets\b/i);
      const platform = name.slice('release-'.length);
      const packaging = steps.findIndex((step) =>
        step.run?.startsWith('npx electron-builder --' + platform)
      );
      expect(packaging).toBeGreaterThan(steps.indexOf(build));

      // Remove the verified assignments so we can check all remaining scopes, including publication.
      delete build.env;
    }
    expect(JSON.stringify(workflow)).not.toMatch(/ORIA_\w+_DESKTOP_CLIENT_/i);
  });

  it('checks inputs before building and checks the resulting bundles before returning', () => {
    const { scripts } = JSON.parse(readFileSync('package.json', 'utf8'));
    expect(scripts['verify:desktop-logins']).toBe('node ' + verifier);
    expect(scripts['build:release'].split(/\s*&&\s*/)).toEqual([
      'npm run verify:desktop-logins',
      'npm run build',
      'npm run verify:desktop-logins -- --built',
    ]);
  });
});

describe('desktop login release input verification', () => {
  it.each([
    ['unset', {}],
    ['empty', Object.fromEntries(Object.keys(publicIds).map((name) => [name, '']))],
  ] as const)('keeps fallback available when Actions variables are %s', (_, env) => {
    const { status, output } = verifyInputs(env);
    expect(status, output).toBe(0);
    expect(output).toContain('Configured: none. Fallback: GOOGLE, MICROSOFT, GITHUB, X.');
  });

  it.each(Object.keys(publicIds))('rejects malformed %s without printing its value', (name) => {
    const malformed = 'invalid/synthetic-private-value';
    const { status, output } = verifyInputs({ ...publicIds, [name]: malformed });
    expect(status).toBe(1);
    expect(output).toContain('Invalid ' + name);
    expect(output).not.toContain(malformed);
  });

  it('treats the Google desktop secret as optional and only valid with its client ID', () => {
    const { ORIA_GOOGLE_DESKTOP_CLIENT_SECRET: secret, ...withoutSecret } = publicIds;
    expect(verifyInputs(withoutSecret).status).toBe(0);
    expect(verifyInputs({ ...withoutSecret, ORIA_GOOGLE_DESKTOP_CLIENT_SECRET: '' }).status).toBe(
      0
    );
    const { ORIA_GOOGLE_DESKTOP_CLIENT_ID: _id, ...noId } = publicIds;
    const orphan = verifyInputs(noId);
    expect(orphan.status).toBe(1);
    expect(orphan.output).not.toContain(secret);
  });

  it('accepts the three release IDs and leaves X on fallback', () => {
    const { status, output } = verifyInputs(publicIds);
    expect(status, output).toBe(0);
    expect(output).toContain('Configured: GOOGLE, MICROSOFT, GITHUB. Fallback: X.');
    for (const id of Object.values(publicIds)) expect(output).not.toContain(id);
  });
});
