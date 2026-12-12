import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = resolve(import.meta.dirname, '../..');

describe('real Electron primary-instance verifier contract', () => {
  it('runs a two-process collision and hard-kill relaunch against one userData directory', () => {
    const packageJson = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8')) as {
      scripts: Record<string, string>;
    };
    const verifier = readFileSync(resolve(root, 'tools/verify-primary-instance.mjs'), 'utf8');

    expect(packageJson.scripts['verify:primary-instance']).toBe(
      'node tools/verify-primary-instance.mjs'
    );
    expect(packageJson.scripts['verify:mainline-capabilities']).toContain(
      'npm run verify:primary-instance'
    );
    expect(verifier).toContain('launchSecondaryAndExpectExit');
    expect(verifier).toContain("kill('SIGKILL')");
    expect(verifier).toContain('relaunch');
    expect(verifier).toContain('userDataDir');
  });
});
