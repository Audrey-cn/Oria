import { app } from 'electron';
import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'fs';
import { join } from 'path';
import { randomUUID } from 'crypto';
import { ensureParentDir } from '../../shared/fs-utils';
import { renameSyncWithRetry } from '../../shared/durable-fs';
import type { AutomationItem, AutomationRegistry } from './types';

const AUTOMATION_FILE = 'automations.json';

type StoredAutomationRegistry = Omit<AutomationRegistry, 'automations'> & {
  automations: (Omit<AutomationItem, 'lastRunAt'> & { lastRunAt?: string | null })[];
};

export function nowIso(): string {
  return new Date().toISOString();
}

function filePath(): string {
  return join(app.getPath('userData'), AUTOMATION_FILE);
}

export function readRegistry(): Omit<AutomationRegistry, 'automations'> & {
  automations: (AutomationItem & { unreadRunCount: number })[];
} {
  const file = filePath();
  if (!existsSync(file)) {
    return { automations: [], unattendedGrants: [] };
  }

  try {
    const payload = JSON.parse(readFileSync(file, 'utf-8')) as StoredAutomationRegistry;
    return {
      automations: Array.isArray(payload?.automations)
        ? payload.automations.map(({ lastRunAt, ...item }) => ({
            ...item,
            ...(lastRunAt == null ? {} : { lastRunAt }),
            unreadRunCount: item.unreadRunCount ?? 0,
          }))
        : [],
      unattendedGrants: Array.isArray(payload?.unattendedGrants) ? payload.unattendedGrants : [],
    };
    // Corrupt registry file degrades to an empty registry.
  } catch {
    return { automations: [], unattendedGrants: [] };
  }
}

export function writeRegistry(registry: AutomationRegistry): void {
  const file = filePath();
  ensureParentDir(file);
  writeRegistryAtomic(file, registry);
}

function writeRegistryAtomic(file: string, registry: AutomationRegistry): void {
  const temporaryFile = `${file}.${process.pid}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temporaryFile, JSON.stringify(registry, null, 2), 'utf-8');
    renameSyncWithRetry(temporaryFile, file);
  } catch (error) {
    if (existsSync(temporaryFile)) {
      try {
        unlinkSync(temporaryFile);
      } catch {
        // The original registry remains authoritative if temp cleanup fails.
      }
    }
    throw error;
  }
}

let registryMutationTail: Promise<void> = Promise.resolve();

/** Serialize only short registry read-modify-write transitions, never external execution. */
export async function withRegistryMutation<T>(mutation: () => T): Promise<T> {
  const previous = registryMutationTail;
  let release!: () => void;
  registryMutationTail = new Promise<void>((resolve) => {
    release = resolve;
  });
  await previous;
  try {
    return mutation();
  } finally {
    release();
  }
}

export function sortByUpdate(registry: AutomationRegistry): AutomationRegistry {
  const automations = [...registry.automations].sort((a, b) =>
    b.updatedAt.localeCompare(a.updatedAt)
  );
  return { ...registry, automations };
}

export function findById(registry: AutomationRegistry, id: string): AutomationItem | undefined {
  return registry.automations.find((item) => item.id === id);
}

export function upsertAutomationPayload(
  existing: AutomationRegistry,
  item: AutomationItem
): AutomationRegistry {
  const withoutDuplicate = existing.automations.filter((candidate) => candidate.id !== item.id);
  return { ...existing, automations: [item, ...withoutDuplicate] };
}
