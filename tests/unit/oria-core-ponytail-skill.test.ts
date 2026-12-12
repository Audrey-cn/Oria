import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { publishPonytailSkill } from '../../electron/modules/oria-engine/ponytail-skill';

it('installs the reviewed skill and updates approved bytes while preserving local edits', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'newcc-ponytail-unit-'));
  try {
    const release = path.join(root, 'release');
    const home = path.join(root, 'home');
    mkdirSync(release);
    mkdirSync(home);
    const installed = path.join(home, 'skills', 'ponytail', 'SKILL.md');
    const writeRelease = (content: string, replaces: string[] = []) => {
      const sha256 = createHash('sha256').update(content).digest('hex');
      writeFileSync(path.join(release, 'SKILL.md'), content);
      writeFileSync(path.join(release, 'lock.json'), JSON.stringify({ sha256, replaces }));
      return sha256;
    };

    const first = writeRelease('first release');
    publishPonytailSkill(release, home);
    expect(readFileSync(installed, 'utf8')).toBe('first release');

    writeRelease('second release', [first]);
    publishPonytailSkill(release, home);
    expect(readFileSync(installed, 'utf8')).toBe('second release');

    writeFileSync(installed, 'user edits');
    publishPonytailSkill(release, home);
    expect(readFileSync(installed, 'utf8')).toBe('user edits');

    writeFileSync(path.join(release, 'SKILL.md'), 'unreviewed');
    expect(() => publishPonytailSkill(release, home)).toThrow('release digest mismatch');
    expect(readFileSync(installed, 'utf8')).toBe('user edits');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
