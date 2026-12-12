import { lstat, open, readdir, readFile, rename, unlink } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { HistoryImportOptions } from './history-import';
import type { NewCCOriaCoreInstance } from './instance';
import { coreLayout, instanceDirectory, previousLayout, recoveredId } from './instance-layout';
import { OriaCoreInstanceImport } from './instance-import';

// Stable public identity for the original home, never a renderer-supplied path.
const ORIGINAL = '00000000-0000-4000-8000-000000000000';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export interface OriaCoreInstanceChoice {
  id: string;
  original: boolean;
  active: boolean;
}
const selectionPath = (instance: NewCCOriaCoreInstance) =>
  path.join(instance.controlDir, 'active-instance.json');
function candidate(instance: NewCCOriaCoreInstance, id: string): NewCCOriaCoreInstance {
  if (!UUID.test(id)) throw new Error('Invalid instance ID');
  const home =
    id === ORIGINAL
      ? (instance.originalHome ?? instance.home)
      : instanceDirectory(instance.userDataPath, coreLayout.recovered + id, [
          previousLayout.recovered + id,
        ]);
  return {
    ...instance,
    home,
    originalHome: instance.originalHome ?? instance.home,
    logDir: path.join(home, 'logs'),
    scratchDir: path.join(home, 'cache', 'scratch'),
  };
}
async function verifyDirectory(instance: NewCCOriaCoreInstance) {
  const info = await lstat(instance.home);
  if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('Unsafe instance directory');
}
async function verifyRecovery(instance: NewCCOriaCoreInstance) {
  await verifyDirectory(instance);
  const file = path.join(instance.home, '.newcc-recovery.json');
  const info = await lstat(file);
  if (!info.isFile() || info.isSymbolicLink() || info.size > 4096)
    throw new Error('Incomplete recovery');
  const record = JSON.parse(await readFile(file, 'utf8'));
  if (
    !UUID.test(record.backupId) ||
    !Number.isFinite(record.createdAt) ||
    !Number.isInteger(record.schema) ||
    record.schema < 0
  )
    throw new Error('Incomplete recovery');
}
async function activeChoice(
  instance: NewCCOriaCoreInstance
): Promise<{ id: string; directory?: string }> {
  const file = selectionPath(instance);
  try {
    const info = await lstat(file);
    if (!info.isFile() || info.isSymbolicLink() || info.size > 4096)
      throw new Error('Invalid instance selection');
    const record = JSON.parse(await readFile(file, 'utf8'));
    if (record.formatVersion !== 1 || !UUID.test(record.id))
      throw new Error('Invalid instance selection');
    if (record.directory !== undefined && recoveredId(record.directory) !== record.id)
      throw new Error('Invalid instance selection');
    return { id: record.id, directory: record.directory };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { id: ORIGINAL };
    throw error;
  }
}
export async function loadOriaCoreInstanceSelection(
  instance: NewCCOriaCoreInstance
): Promise<NewCCOriaCoreInstance> {
  const { id, directory } = await activeChoice(instance);
  if (id === ORIGINAL) return instance;
  const selected = candidate(instance, id);
  try {
    await verifyDirectory(selected);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    // A committed choice identifies which home the shared journal belongs to.
    // Do not create a missing home before importer/upgrade rename-gap recovery.
    let recovering = false;
    for (const journal of ['initialization-journal.json', 'upgrade-journal.json']) {
      try {
        const info = await lstat(path.join(instance.controlDir, journal));
        if (!info.isFile() || info.isSymbolicLink()) throw new Error('Unsafe maintenance journal');
        recovering = true;
      } catch (journalError) {
        if ((journalError as NodeJS.ErrnoException).code !== 'ENOENT') throw journalError;
      }
    }
    if (!recovering) throw error;
    // Pre-migration selection records only contained the ID. A compatibility
    // pointer survives later upgrade gaps and identifies a previously moved home.
    const oldName = previousLayout.recovered + id;
    const oldPath = path.join(instance.userDataPath, oldName);
    const legacyEntry = await lstat(oldPath).catch((error) => {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      return undefined;
    });
    if (!legacyEntry && (directory ?? oldName) === oldName) {
      return {
        ...selected,
        home: oldPath,
        logDir: path.join(oldPath, 'logs'),
        scratchDir: path.join(oldPath, 'cache', 'scratch'),
      };
    }
  }
  return selected;
}
export async function listOriaCoreInstances(
  instance: NewCCOriaCoreInstance
): Promise<OriaCoreInstanceChoice[]> {
  const { id: active } = await activeChoice(instance);
  const ids = [ORIGINAL];
  try {
    for (const entry of await readdir(instance.userDataPath, { withFileTypes: true })) {
      const id = recoveredId(entry.name);
      if (entry.isDirectory() && id && !ids.includes(id) && id !== ORIGINAL) {
        try {
          await verifyRecovery(candidate(instance, id));
          ids.push(id);
        } catch {
          /* Partial or unsafe restorations are never offered for activation. */
        }
      }
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  return ids.sort().map((id) => ({ id, original: id === ORIGINAL, active: id === active }));
}
/** Caller has blocked new runtime calls and awaited all managed writers stopping. */
export async function selectOriaCoreInstance(
  instance: NewCCOriaCoreInstance,
  id: string,
  validate: (target: NewCCOriaCoreInstance) => Promise<unknown>,
  options: HistoryImportOptions
): Promise<void> {
  const target = candidate(instance, id);
  const release = await new OriaCoreInstanceImport(instance, options).lock();
  const temporary = `${selectionPath(instance)}.${randomUUID()}.tmp`;
  let committed = false;
  try {
    for (const journal of ['initialization-journal.json', 'upgrade-journal.json']) {
      try {
        await lstat(path.join(instance.controlDir, journal));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue;
        throw error;
      }
      throw new Error('Pending instance maintenance recovery');
    }
    await verifyDirectory(target);
    if (id !== ORIGINAL) await verifyRecovery(target);
    await validate(target);
    const output = await open(temporary, 'wx', 0o600);
    try {
      await output.writeFile(
        JSON.stringify({
          formatVersion: 1,
          id,
          ...(id !== ORIGINAL && { directory: path.basename(target.home) }),
        })
      );
      await output.sync();
    } finally {
      await output.close();
    }
    await rename(temporary, selectionPath(instance));
    committed = true;
    // Directory sync is supported on Unix; Windows cannot open directories this way.
    if (process.platform !== 'win32') {
      const directory = await open(instance.controlDir, 'r');
      try {
        await directory.sync();
      } finally {
        await directory.close();
      }
    }
  } catch (error) {
    if (!committed) throw error;
    // The new selection is already visible. Keep the runtime gated and restart;
    // after a crash either atomic choice remains valid, and both homes are retained.
    console.warn('[OriaEngine] Instance selection committed; directory sync incomplete.');
  } finally {
    await unlink(temporary).catch(() => undefined);
    await release().catch((error) => {
      if (!committed) throw error;
      console.warn(
        '[OriaEngine] Instance selection committed; maintenance lock cleanup incomplete.'
      );
    });
  }
}
