import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { parseGitStatus } from '@oria/agent-core';
import type { WorkspaceInspector, WorkspaceInfo } from '@oria/agent-core';

const execFileAsync = promisify(execFile);

/**
 * WorkspaceInspector adapter — describes workspaces from the filesystem + git.
 *
 * `inspect` runs a single `git status --porcelain=v2 --branch` and parses it via
 * the core's pure parser; a non-repo (or git failure) degrades to
 * `{ isGitRepo: false }`. `list` scans the immediate subdirectories of a base
 * path and inspects each.
 */
export class LocalWorkspaceInspector implements WorkspaceInspector {
  async inspect(rootPath: string): Promise<WorkspaceInfo> {
    const name = path.basename(rootPath) || rootPath;
    try {
      const { stdout } = await execFileAsync(
        'git',
        ['-C', rootPath, 'status', '--porcelain=v2', '--branch'],
        { timeout: 10_000, maxBuffer: 4 * 1024 * 1024, windowsHide: true }
      );
      const status = parseGitStatus(stdout);
      return {
        rootPath,
        name,
        isGitRepo: true,
        branch: status.branch,
        upstream: status.upstream,
        isDirty: status.isDirty,
        ahead: status.ahead,
        behind: status.behind,
      };
      // Git/status inspection failure degrades to a non-git workspace entry.
    } catch {
      return { rootPath, name, isGitRepo: false };
    }
  }

  async list(basePath: string): Promise<WorkspaceInfo[]> {
    let entries;
    try {
      entries = await readdir(basePath, { withFileTypes: true });
      // Unreadable workspace directory returns no workspaces.
    } catch {
      return [];
    }
    const dirs = entries.filter((e) => e.isDirectory() && !e.name.startsWith('.'));
    return Promise.all(dirs.map((d) => this.inspect(path.join(basePath, d.name))));
  }
}
