import { app } from 'electron';
import { lstat, opendir } from 'node:fs/promises';
import { join } from 'node:path';
import { parseDocument } from 'yaml';
import { z } from 'zod';
import { readVaultSidecar } from '../memory/vault';
import { resolveNewCCOriaCoreInstance } from '../oria-engine/instance';
import { loadOriaCoreInstanceSelection } from '../oria-engine/instance-selection';
import { sessionStore } from '../session-store/service';

const profileId = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const desktopPolicy = z.object({ memoryEnabled: z.boolean().optional() });
const corePolicy = z.object({
  memory: z.object({ memory_enabled: z.boolean().optional() }).optional(),
});

async function configAllowsLearning(directory: string): Promise<boolean> {
  // Reuse the bounded, regular-file-only reader. Never log YAML errors or secrets.
  const raw = await readVaultSidecar(join(directory, 'config.yaml'), 1024 * 1024);
  if (raw === null) return true;
  const document = parseDocument(raw, { logLevel: 'silent', merge: true });
  if (document.errors.length || document.warnings.length) return false;
  const parsed = corePolicy.safeParse(document.toJS());
  return parsed.success && parsed.data.memory?.memory_enabled !== false;
}

async function optionalDirectory(directory: string) {
  try {
    return await lstat(directory);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return undefined;
  }
}

/** Omit profile only for shared Dream analysis. A named task checks its own policy. */
export async function rpeLearningEnabled(profile?: string): Promise<boolean> {
  try {
    if (profile !== undefined && !profileId.test(profile)) return false;
    const desktop = desktopPolicy.safeParse(sessionStore.getSettings({ strict: true }));
    if (!desktop.success || desktop.data.memoryEnabled === false) return false;
    const { home, originalHome } = await loadOriaCoreInstanceSelection(
      resolveNewCCOriaCoreInstance({ userDataPath: app.getPath('userData') })
    );
    const root = await optionalDirectory(home);
    if (!root) return !originalHome && (profile === undefined || profile === 'default');
    if (!root.isDirectory() || !(await configAllowsLearning(home))) return false;
    if (profile === 'default') return true;
    const profiles = join(home, 'profiles');
    const parent = await optionalDirectory(profiles);
    if (!parent) return profile === undefined;
    if (!parent.isDirectory()) return false;
    if (profile !== undefined) {
      const directory = join(profiles, profile);
      return (await lstat(directory)).isDirectory() && (await configAllowsLearning(directory));
    }

    // A stored scope hashes profile + workspace together. Never analyze pooled
    // history if any profile forbids it or its policy cannot be established.
    let count = 0;
    for await (const entry of await opendir(profiles)) {
      if (++count > 256) return false;
      if (!profileId.test(entry.name)) continue;
      if (entry.isSymbolicLink()) return false;
      if (entry.isDirectory() && !(await configAllowsLearning(join(profiles, entry.name))))
        return false;
    }
    return true;
  } catch {
    // Optional learning must never block Host execution or expose parser details.
    return false;
  }
}
