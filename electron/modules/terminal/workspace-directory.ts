import { realpath, stat } from 'node:fs/promises';
import path from 'node:path';

/** Resolve a selected explorer directory against main's authorized workspace. */
export async function resolveTerminalWorkspaceDirectory(
  workspaceRoot: string,
  directory: string
): Promise<string> {
  if (!directory || directory.includes('\0')) throw new Error('Invalid terminal directory.');
  const root = await realpath(workspaceRoot);
  const selected = await realpath(path.resolve(root, directory));
  const relative = path.relative(root, selected);
  if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative))
    throw new Error('Terminal directory is outside the authorized workspace.');
  if (!(await stat(selected)).isDirectory())
    throw new Error('Terminal directory must be a directory.');
  return selected;
}
