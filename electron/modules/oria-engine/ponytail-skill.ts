import { createHash, randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';

function statIfPresent(file: string) {
  try {
    return lstatSync(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return undefined;
  }
}

export function publishPonytailSkill(packageDir: string, home: string): void {
  const lock = JSON.parse(readFileSync(path.join(packageDir, 'lock.json'), 'utf8')) as {
    sha256: string;
    replaces: string[];
  };
  const digest = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
  const content = readFileSync(path.join(packageDir, 'SKILL.md'));
  if (digest(content) !== lock.sha256) throw new Error('Ponytail release digest mismatch');

  const skills = path.join(home, 'skills');
  const directory = path.join(skills, 'ponytail');
  for (const parent of [skills, directory]) {
    const info = statIfPresent(parent);
    if (info && !info.isDirectory()) return;
    if (!info) mkdirSync(parent, { mode: 0o700 });
  }
  const file = path.join(directory, 'SKILL.md');
  const existing = statIfPresent(file);
  if (existing) {
    if (!existing.isFile() || existing.size > 64 * 1024) return;
    const current = digest(readFileSync(file));
    // Only replace a release the project previously distributed.
    if (current === lock.sha256 || !lock.replaces.includes(current)) return;
  }
  const temporary = path.join(directory, `.${randomUUID()}.tmp`);
  try {
    writeFileSync(temporary, content, { flag: 'wx', mode: 0o600 });
    renameSync(temporary, file);
  } finally {
    if (statIfPresent(temporary)) unlinkSync(temporary);
  }
}
