import { constants } from 'node:fs';
import { lstat, open, readdir, readlink, rename, symlink } from 'node:fs/promises';
import path from 'node:path';
import { pathsReferToSameLocation } from '../../shared/path-identity';
import {
  coreLayout,
  existingMarker,
  instanceDirectory,
  previousLayout,
  recoveredId,
} from './instance-layout';
import { resolveOriaCoreInstance } from './instance';
import { OriaCoreInstanceImport } from './instance-import';
import type { HistoryImportOptions } from './history-import';
async function info(file: string) {
  try {
    return await lstat(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}
async function syncRoot(root: string) {
  if (process.platform === 'win32') return;
  const dir = await open(root, 'r');
  try {
    await dir.sync();
  } finally {
    await dir.close();
  }
}

async function initializedHome(home: string) {
  const marker = await existingMarker(home, 'initialized');
  if (!marker) return false;
  const metadata = await info(marker);
  if (!metadata?.isFile() || metadata.size > 1024 * 1024) return false;
  const handle = await open(marker, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const opened = await handle.stat();
    if (opened.dev !== metadata.dev || opened.ino !== metadata.ino || opened.size !== metadata.size)
      return false;
    const record = JSON.parse(await handle.readFile('utf8'));
    return (
      record?.formatVersion === 1 &&
      ['fresh', 'import'].includes(record.mode) &&
      typeof record.transactionId === 'string' &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
        record.transactionId
      )
    );
  } catch (error) {
    if (error instanceof SyntaxError) return false;
    throw error;
  } finally {
    await handle.close();
  }
}
// Keep a backward pointer for stored absolute paths (attachments, config and shell jobs).
// Prepare it before the atomic move so a later launch can finish either side of a crash.
async function adopt(root: string, oldName: string, name: string) {
  const old = path.join(root, oldName);
  const target = path.join(root, name);
  const pending = path.join(root, '.oria-adopting-' + oldName);
  const [source, destination, pointer] = await Promise.all([
    info(old),
    info(target),
    info(pending),
  ]);
  if (
    pointer &&
    (!pointer.isSymbolicLink() ||
      !pathsReferToSameLocation(path.resolve(root, await readlink(pending)), target))
  )
    throw new Error('Invalid Oria layout migration pointer');
  if (!source && pointer && destination?.isDirectory()) {
    await rename(pending, old);
    await syncRoot(root);
    return;
  }
  if (!source?.isDirectory() || destination) return;
  if (!pointer) {
    await symlink(
      process.platform === 'win32' ? target : name,
      pending,
      process.platform === 'win32' ? 'junction' : 'dir'
    );
    await syncRoot(root);
  }
  await rename(old, target);
  await syncRoot(root);
  await rename(pending, old);
  await syncRoot(root);
}

/** Called during primary desktop startup, before launching managed services. */
export async function adoptCoreInstanceLayout(
  root: string,
  options: HistoryImportOptions,
  configuredHome?: string
) {
  if (!path.isAbsolute(root) || root === path.parse(root).root || configuredHome?.trim()) return;
  const rootInfo = await info(root);
  if (!rootInfo?.isDirectory()) return;
  const entries = await readdir(root, { withFileTypes: true });
  const names = new Set(entries.map((entry) => entry.name));
  const home = instanceDirectory(root, coreLayout.home, previousLayout.homes);
  const control = instanceDirectory(root, coreLayout.control, [previousLayout.control]);
  const recovered = entries.filter((entry) => recoveredId(entry.name) && entry.isDirectory());
  const moves: Array<[string, string]> = [
    ...previousLayout.homes.map((old): [string, string] => [old, coreLayout.home]),
    ...entries.flatMap((entry): Array<[string, string]> => {
      const old = entry.name.replace(/^\.oria-adopting-/, '');
      const id = recoveredId(old);
      return id && old.startsWith(previousLayout.recovered)
        ? [[old, coreLayout.recovered + id]]
        : [];
    }),
    [previousLayout.backups, coreLayout.backups],
    [previousLayout.control, coreLayout.control],
  ];
  const actionable = moves.filter(
    ([old, name]) => names.has('.oria-adopting-' + old) || (!names.has(name) && names.has(old))
  );
  if (!actionable.length) return;

  // The detached gateway or an interrupted maintenance operation still owns its layout.
  // Continue using the original paths until a clean launch. Never inspect linked homes.
  const dirs = [home, control, ...recovered.map((entry) => path.join(root, entry.name))];
  for (const dir of dirs) {
    const stat = await info(dir);
    if (stat && !stat.isDirectory()) return;
  }
  // A crash can leave the maintenance lock alongside a completed rename. Restoring
  // the staged pointer never moves a directory or changes the lock owner's inode.
  // Do this before deferring further moves, including when an active gateway resumed.
  if (!(await initializedHome(home))) return;
  for (const [old, name] of actionable) {
    if (names.has('.oria-adopting-' + old) && !names.has(old) && names.has(name)) {
      await adopt(root, old, name);
    }
  }
  const busy = [
    path.join(root, 'daemon.json'),
    ...[
      'maintenance.lock',
      'maintenance.lock.reclaim',
      'upgrade-worker.lock',
      'initialization-journal.json',
      'upgrade-journal.json',
    ].map((n) => path.join(control, n)),
    ...[home, ...recovered.map((entry) => path.join(root, entry.name))].flatMap((dir) =>
      [
        'gateway.lock',
        'gateway.sock',
        'gateway.sock.path',
        'gateway.pid',
        '.history-import.lock',
      ].map((n) => path.join(dir, n))
    ),
  ];
  if ((await Promise.all(busy.map(info))).some(Boolean)) return;
  const gatewayLocks = path.join(control, 'gateway-locks');
  const lockDir = await info(gatewayLocks);
  if (lockDir && (!lockDir.isDirectory() || (await readdir(gatewayLocks)).length)) return;
  const instance = resolveOriaCoreInstance({
    userDataPath: root,
    environment: options.environment,
  });
  const importer = new OriaCoreInstanceImport(instance, options);
  let release: () => Promise<void>;
  try {
    release = await importer.lock();
  } catch (error) {
    if ((error as { code?: string }).code === 'INSTANCE_BUSY') return;
    throw error;
  }
  try {
    for (const [old, name] of actionable) {
      if (
        previousLayout.homes.includes(old) &&
        path.basename(home) !== old &&
        !names.has('.oria-adopting-' + old)
      )
        continue;
      if (
        recoveredId(old) &&
        names.has(old) &&
        !(await existingMarker(path.join(root, old), 'recovery'))
      )
        continue;
      await adopt(root, old, name);
    }
  } finally {
    await release();
  }
}
