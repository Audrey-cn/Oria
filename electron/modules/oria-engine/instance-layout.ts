import { closeSync, constants, lstatSync, openSync, readlinkSync, readSync } from 'node:fs';
import { lstat } from 'node:fs/promises';
import path from 'node:path';
import { pathsReferToSameLocation } from '../../shared/path-identity';

// Disk protocol of released Oria versions. Never translate these names during a source rename.
export const previousLayout = {
  homes: ['engine', 'hermes'],
  control: 'hermes-control',
  backups: 'hermes-backups',
  recovered: 'hermes-recovered-',
  importStage: '.hermes-import-',
};
export const coreLayout = {
  home: 'oria-core',
  control: 'oria-core-control',
  backups: 'oria-core-backups',
  recovered: 'oria-core-recovered-',
  importStage: '.oria-core-import-',
};
export const coreMarkers = {
  compatibility: '.oria-compatibility.json',
  initialized: '.oria-initialized.json',
  backup: '.oria-backup.json',
  recovery: '.oria-recovery.json',
} as const;
export const previousMarkers = {
  compatibility: '.newcc-compatibility.json',
  initialized: '.newcc-initialized.json',
  backup: '.newcc-backup.json',
  recovery: '.newcc-recovery.json',
} as const;

export function markerCandidates(kind: keyof typeof coreMarkers): readonly [string, string] {
  return [coreMarkers[kind], previousMarkers[kind]];
}

export async function existingMarker(home: string, kind: keyof typeof coreMarkers) {
  for (const name of markerCandidates(kind)) {
    const file = path.join(home, name);
    try {
      const info = await lstat(file);
      if (!info.isFile() || info.nlink !== 1)
        throw Object.assign(new Error('Unsafe instance marker'), { code: 'UNSAFE_PATH' });
      return file;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
  return undefined;
}

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export function recoveredId(name: unknown): string | undefined {
  if (typeof name !== 'string') return undefined;
  for (const prefix of [coreLayout.recovered, previousLayout.recovered]) {
    if (name.startsWith(prefix) && uuid.test(name.slice(prefix.length)))
      return name.slice(prefix.length);
  }
  return undefined;
}

export function instanceDirectory(
  root: string,
  name: string,
  previous: string[],
  paths = path
): string {
  const platform = paths.sep === '\\' ? 'win32' : 'linux';
  const current = paths.join(root, name);
  // lstat also sees dangling links, so the maintenance path guards can reject them.
  if (lstatSync(current, { throwIfNoEntry: false })) {
    // Two independent control trees would create separate locks on the same home.
    // Backups likewise must never be silently hidden by an empty newer directory.
    if (
      (name === coreLayout.control || name === coreLayout.backups) &&
      previous.some((old) =>
        lstatSync(paths.join(root, old), { throwIfNoEntry: false })?.isDirectory()
      )
    ) {
      throw new Error('Conflicting Oria instance directories: ' + name);
    }
    return current;
  }
  for (const old of previous) {
    const candidate = paths.join(root, old);
    const stat = lstatSync(candidate, { throwIfNoEntry: false });
    if (stat) {
      // A moved home may briefly be absent during a journalled upgrade.
      if (
        stat.isSymbolicLink() &&
        pathsReferToSameLocation(paths.resolve(root, readlinkSync(candidate)), current, platform)
      )
        return current;
      return candidate;
    }
  }
  // During a legacy transaction's two renames neither home directory exists.
  // Older desktop versions restored an absent original into the "engine" sibling.
  if (name === coreLayout.home) {
    const control = paths.join(root, previousLayout.control);
    if (lstatSync(control, { throwIfNoEntry: false })?.isDirectory()) {
      for (const file of ['upgrade-journal.json', 'initialization-journal.json']) {
        const journal = paths.join(control, file);
        const info = lstatSync(journal, { throwIfNoEntry: false });
        if (!info?.isFile() || info.size > 1024 * 1024) continue;
        const fd = openSync(journal, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
        try {
          const bytes = Buffer.alloc(info.size);
          const count = readSync(fd, bytes, 0, bytes.length, 0);
          const entry = JSON.parse(bytes.toString('utf8', 0, count));
          const intended = entry.homeName ?? previousLayout.homes[0];
          if ([name, ...previousLayout.homes].includes(intended)) return paths.join(root, intended);
        } catch (error) {
          if (!(error instanceof SyntaxError)) throw error;
          // The initialization/upgrade gate reports an invalid journal without moving data.
        } finally {
          closeSync(fd);
        }
      }
    }
  }
  return current;
}

export function resolveMovedDirectory(root: string, candidate: string, name: string, paths = path) {
  const platform = paths.sep === '\\' ? 'win32' : 'linux';
  const current = paths.join(root, name);
  const stat = lstatSync(candidate, { throwIfNoEntry: false });
  return stat?.isSymbolicLink() &&
    pathsReferToSameLocation(paths.resolve(root, readlinkSync(candidate)), current, platform)
    ? current
    : candidate;
}
