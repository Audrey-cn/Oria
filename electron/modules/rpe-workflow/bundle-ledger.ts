// A previous desktop must always find its original database, component
// selection and link index. Publish the new files as a single directory.
import {
  lstat,
  mkdir,
  mkdtemp,
  rename,
  readFile,
  readdir,
  writeFile,
  unlink,
  link,
  rm,
} from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { BUNDLED, LEGACY_BUNDLE, ComponentFailure, hash, sha } from './component-catalog';
import { checkGeneration, prepareLedger, snapshotRpeDatabase } from './component-sandbox';
import { createRpeWorkflowStore } from './store';

export const ledgerRef = z.strictObject({
  id: z.string().uuid(),
  basePresent: z.boolean(),
  build: sha,
});
const selection = z.strictObject({ ledger: ledgerRef.nullable() });
const marker = z.strictObject({ version: z.literal(1), source: z.string().max(1024) });
const stop = (): never => {
  throw new ComponentFailure('review-required');
};
async function fileInfo(file: string, directory = false) {
  const s = await lstat(file, { bigint: true }).catch((e: NodeJS.ErrnoException) => {
    if (e.code !== 'ENOENT') throw e;
  });
  if (s && (directory ? !s.isDirectory() : !s.isFile() || s.nlink !== 1n)) stop();
  return s;
}
async function read(file: string) {
  const s = await fileInfo(file);
  if (!s) return;
  if (s.size > 524288n) stop();
  return JSON.parse(await readFile(file, 'utf8')) as unknown;
}
type SourcePrefs = {
  active: string;
  pinned: boolean;
  ledger?: z.infer<typeof ledgerRef>;
  channel: string;
  autoCheck: boolean;
};
export async function migrateBundle(input: {
  previousDb: string;
  dbPath: string;
  python: string;
  parse: (data: unknown) => SourcePrefs;
  validateCache: (id: string) => void;
  savePreferences: (current?: SourcePrefs) => unknown;
  confirmResume: () => Promise<boolean>;
}) {
  const { previousDb, dbPath, python } = input;
  const base = path.dirname(previousDb),
    dest = path.dirname(dbPath),
    old = path.join(base, 'components'),
    priorIndex = path.join(base, 'state.json'),
    index = path.join(base, 'state-v1.json'),
    seed = path.join(dest, 'initial-index.json');
  await mkdir(base, { recursive: true, mode: 0o700 });
  await fileInfo(base, true);
  async function source() {
    await fileInfo(old, true);
    const raw = await read(path.join(old, 'settings.json'));
    const previous = raw === undefined ? undefined : input.parse(raw);
    const entry = previous?.ledger;
    const selected = await read(path.join(old, 'ledger-selection.json'));
    if (selected !== undefined) {
      const ref = selection.parse(selected).ledger;
      if (
        !previous ||
        ref?.build !== entry?.build ||
        ref?.id !== entry?.id ||
        ref?.basePresent !== entry?.basePresent
      )
        stop();
    } else if (
      entry ||
      (
        await readdir(old).catch((e: NodeJS.ErrnoException) => {
          if (e.code !== 'ENOENT') throw e;
          return [];
        })
      ).some((n) => /^ledger-.+\.sqlite$/.test(n))
    )
      stop();
    if (entry) {
      if (entry.build !== previous?.active) stop();
      if (!(await fileInfo(path.join(old, entry.build + '.oria-rpe')))) stop();
      input.validateCache(entry.build);
    } else if (
      previous &&
      previous.active !== LEGACY_BUNDLE.sha256 &&
      previous.active !== '90abb4bd58ae626da34706a9ce5f0288bf8ff9bbf6c0509bdc87fb175f332a52'
    )
      stop();
    const db = entry ? path.join(old, 'ledger-' + entry.id + '.sqlite') : previousDb;
    const info = await fileInfo(db),
      wal = await fileInfo(db + '-wal');
    if (!info && (entry || wal)) stop();
    if (await fileInfo(db + '-journal')) stop();
    // A change is a reason to ask, never a reason to replace a newer ledger.
    const previousIndex = (await fileInfo(priorIndex)) ? await readFile(priorIndex) : undefined;
    const ledgerStamp = [
      entry?.id,
      entry?.build,
      info?.ino.toString(),
      info?.mtimeNs.toString(),
      info?.size.toString(),
      wal?.size ? wal.mtimeNs.toString() : null,
      wal?.size ? wal.size.toString() : null,
    ];
    // Keep the v1 marker readable by Beta.15. A legacy owner may opt out
    // without touching SQLite, so identify the index by content as well.
    const legacyStamp = JSON.stringify(ledgerStamp);
    const stamp = previousIndex
      ? JSON.stringify([...ledgerStamp, hash(previousIndex)])
      : legacyStamp;
    return { previous, db, stamp, legacyStamp, previousIndex, isolated: !!entry, hasDb: !!info };
  }
  const origin = await source();
  if (origin.previous?.pinned && origin.previous.active !== BUNDLED.sha256) stop();
  async function assertUnchanged() {
    const last = await source();
    if (last.stamp !== origin.stamp || last.previous?.pinned !== origin.previous?.pinned) stop();
  }
  const bound = path.join(dest, 'origin.json');
  // Publish only after the directory commit. A crash can leave the seed
  // alone or both names for one inode. Never replace a separately saved index.
  async function publishIndex(stamp: string) {
    const staged = await lstat(seed, { bigint: true }).catch((e: NodeJS.ErrnoException) => {
      if (e.code !== 'ENOENT') throw e;
    });
    if (!staged) return;
    if (
      !staged.isFile() ||
      stamp !== origin.stamp ||
      !origin.previousIndex ||
      !(await readFile(seed)).equals(origin.previousIndex)
    )
      stop();
    if (staged.nlink === 1n) await link(seed, index);
    else {
      const target = await lstat(index, { bigint: true });
      if (
        staged.nlink !== 2n ||
        !staged.ino ||
        staged.ino !== target.ino ||
        staged.dev !== target.dev
      )
        stop();
    }
    await unlink(seed);
  }
  if (await fileInfo(dest, true)) {
    await fileInfo(path.join(dest, 'components'), true);
    const prior = marker.parse(await read(bound));
    if (
      !(await fileInfo(dbPath)) ||
      !(await fileInfo(path.join(dest, 'components', 'settings.json')))
    )
      stop();
    await checkGeneration(python, dbPath);
    await assertUnchanged();
    await publishIndex(prior.source);
    const present = await fileInfo(index);
    if (origin.previousIndex && !present) stop();
    if (prior.source !== origin.stamp) {
      const sameLegacyCopy =
        prior.source === origin.legacyStamp &&
        origin.previousIndex &&
        (await readFile(index)).equals(origin.previousIndex);
      if (!sameLegacyCopy && !(await input.confirmResume())) stop();
      await assertUnchanged();
      const temp = bound + '.' + randomUUID();
      await writeFile(temp, JSON.stringify({ ...prior, source: origin.stamp }), {
        flag: 'wx',
        mode: 0o600,
        flush: true,
      });
      await rename(temp, bound);
    }
    return;
  }
  // A Beta.15 crash may have left an index before the directory rename.
  // Only an identical copy or a standalone first-launch preference is safe.
  const existing = (await fileInfo(index)) ? await readFile(index) : undefined;
  if (existing) {
    if (origin.previousIndex) {
      if (!existing.equals(origin.previousIndex)) stop();
    } else {
      const store = createRpeWorkflowStore(index);
      const state = store.load();
      if (origin.hasDb || store.warning || state.links.length || state.mcpSessions?.length) stop();
    }
  }
  const stage = await mkdtemp(path.join(base, '.upgrade-'));
  try {
    const backup = path.join(stage, 'original.sqlite');
    const state = await snapshotRpeDatabase({
      basePython: python,
      dbPath: origin.db,
      backupPath: backup,
      isolated: origin.isolated,
    });
    if (state === 'busy' || (origin.isolated && state === 'empty')) stop();
    const file = path.join(stage, path.basename(dbPath));
    await prepareLedger(python, state === 'ready' ? backup : null, file, origin.isolated ? 1 : 0);
    const options = { flag: 'wx', mode: 0o600, flush: true };
    await mkdir(path.join(stage, 'components'), { mode: 0o700 });
    await writeFile(
      path.join(stage, 'components', 'settings.json'),
      JSON.stringify(input.savePreferences(origin.previous)),
      options
    );
    await writeFile(
      path.join(stage, 'origin.json'),
      JSON.stringify({ version: 1, source: origin.stamp }),
      options
    );
    if (origin.previousIndex && !existing)
      await writeFile(path.join(stage, 'initial-index.json'), origin.previousIndex, options);
    await assertUnchanged();
    if (
      (existing ? !(await readFile(index)).equals(existing) : await fileInfo(index)) ||
      (await fileInfo(dest, true))
    )
      stop();
    await rename(stage, dest);
    await assertUnchanged();
    await publishIndex(origin.stamp);
  } catch (error) {
    await rm(stage, { recursive: true, force: true }).catch(() => {});
    throw error;
  }
}
