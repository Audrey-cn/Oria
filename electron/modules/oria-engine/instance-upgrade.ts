import path from 'node:path';
import { HistoryImportError, importHistory, type HistoryImportOptions } from './history-import';
import { OriaCoreInstanceImport } from './instance-import';
import type { NewCCOriaCoreInstance } from './instance';

export interface UpgradeBackup {
  id: string;
  createdAt: number;
  schema: number;
  pinned: boolean;
  /** lstat-only on-disk size of the snapshot in bytes. */
  bytes?: number;
}
export interface UpgradeReport {
  formatVersion: 1;
  backups: UpgradeBackup[];
  recoveredName?: string;
  /** Total bytes of every entry directly under oria-core-backups/ (lstat accounting). */
  backupBytes?: number;
  /** The global oria-core-backups/ byte cap in effect for this run. */
  capBytes?: number;
  /** planOnly runs: ordered ids the next activation would delete, oldest first. */
  deletionPlan?: string[];
}

/** Global oria-core-backups/ byte cap; must stay >= the 10 GiB single-backup limit. */
export const BACKUP_CAP_DEFAULT_BYTES = 20 * 1024 ** 3;
const SINGLE_BACKUP_LIMIT_BYTES = 10 * 1024 ** 3;

export interface UpgradeRunOptions extends HistoryImportOptions {
  /** Global byte cap for oria-core-backups/ (default 20 GiB). */
  backupCapBytes?: number;
  /** Dry run: compute and return the deletion plan without mutating anything. */
  planOnly?: boolean;
  /** TEST ONLY: allow backupCapBytes below the 10 GiB single-backup limit. */
  allowSmallBackupCapForTests?: boolean;
  /** Pin/unpin one snapshot's pinned flag. Metadata-only; no upgrade work. */
  pin?: { id: string; pinned: boolean };
}

/** Runs only before writers start, or after every managed child has stopped. */
export async function prepareOriaCoreUpgrade(
  instance: NewCCOriaCoreInstance,
  options: UpgradeRunOptions,
  identity: { version: string; commit: string; appVersion: string },
  restoreId?: string,
  listOnly = false,
  maintenanceLockHeld = false,
  compatibilityOnly = false
): Promise<UpgradeReport> {
  const backupCapBytes = options.backupCapBytes ?? BACKUP_CAP_DEFAULT_BYTES;
  // Production validation stays strict: caps below the single-backup limit would
  // refuse every upgrade. Small caps require the explicit test-only option.
  if (
    !Number.isSafeInteger(backupCapBytes) ||
    backupCapBytes < 1 ||
    (!options.allowSmallBackupCapForTests && backupCapBytes < SINGLE_BACKUP_LIMIT_BYTES)
  ) {
    throw new HistoryImportError('SIZE_LIMIT', 'Invalid backup capacity cap.');
  }
  const importer = new OriaCoreInstanceImport(instance, options);
  const release = maintenanceLockHeld ? async () => {} : await importer.lock();
  try {
    return (await importHistory(
      instance.home,
      path.join(instance.userDataPath, '.upgrade-launch'),
      {
        ...options,
        maintenance: {
          controlDir: instance.controlDir,
          backupDir: instance.backupDir,
          identity,
          listOnly,
          checkOnly: compatibilityOnly,
          backupCapBytes,
          ...(options.planOnly ? { planOnly: true } : {}),
          ...(restoreId ? { restoreId } : {}),
          ...(options.pin ? { pin: options.pin } : {}),
        },
      }
    )) as unknown as UpgradeReport;
  } finally {
    await release();
  }
}

/**
 * Flip the pinned flag of one upgrade snapshot. Takes the same maintenance
 * lock as an upgrade run (never silent about lock failure), never stops the
 * runtime, and returns the refreshed backup list with per-backup bytes.
 */
export async function setOriaCoreBackupPinned(
  instance: NewCCOriaCoreInstance,
  options: UpgradeRunOptions,
  identity: { version: string; commit: string; appVersion: string },
  pin: { id: string; pinned: boolean },
  maintenanceLockHeld = false
): Promise<UpgradeReport> {
  return prepareOriaCoreUpgrade(
    instance,
    { ...options, pin },
    identity,
    undefined,
    false,
    maintenanceLockHeld
  );
}
