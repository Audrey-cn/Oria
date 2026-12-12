import { lstatSync } from 'node:fs';
import { join } from 'node:path';

const PRIMARY_DIRECTORY = '.oria';
export const WORKSPACE_MEMORY_RELATIVE_PATH = `${PRIMARY_DIRECTORY}/memory.md`;

function entryMayExist(path: string): boolean {
  try {
    return lstatSync(path, { throwIfNoEntry: false }) !== undefined;
  } catch (error) {
    // Prefer surfacing a permission error at the selected path to shadowing user data.
    return (error as NodeJS.ErrnoException).code !== 'ENOTDIR';
  }
}

/** Resolve memory and rules independently so adopting one never hides the other. */
export function workspaceDotfileRelativePath(root: string, name: 'memory.md' | 'rules'): string {
  const primary = `${PRIMARY_DIRECTORY}/${name}`;
  if (entryMayExist(join(root, primary))) return primary;
  const legacy = `.newcc/${name}`;
  return entryMayExist(join(root, legacy)) ? legacy : primary;
}
