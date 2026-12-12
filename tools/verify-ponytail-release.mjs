import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const packageDir =
  process.argv[2] ??
  fileURLToPath(new URL('../resources/oria-core-skills/ponytail/', import.meta.url));
const lock = JSON.parse(await readFile(path.join(packageDir, 'lock.json'), 'utf8'));
const skill = await readFile(path.join(packageDir, 'SKILL.md'));
const sha256 = createHash('sha256').update(skill).digest('hex');
if (
  lock.upstream !== 'https://github.com/DietrichGebert/ponytail' ||
  !/^[a-f0-9]{40}$/.test(lock.commit) ||
  !Number.isSafeInteger(lock.revision) ||
  lock.revision < 1 ||
  lock.sha256 !== sha256 ||
  !Array.isArray(lock.replaces) ||
  lock.replaces.some((hash) => typeof hash !== 'string' || !/^[a-f0-9]{64}$/.test(hash)) ||
  !skill.toString('utf8').includes(`Local revision ${lock.revision}, based on`) ||
  !skill.toString('utf8').includes(`${lock.upstream}/tree/${lock.commit}`)
) {
  throw new Error('Ponytail release lock does not match the reviewed package');
}
await readFile(path.join(packageDir, 'LICENSE'));
console.log(`Verified Ponytail ${lock.commit.slice(0, 7)} (local revision ${lock.revision})`);
