import { execFile } from 'child_process';
import { promisify } from 'util';

const execFileAsync = promisify(execFile);

/**
 * Low-level git CLI wrapper used by ChangeTrackerService.
 * All git subprocess interactions are centralised here so the
 * service class stays focused on orchestration logic.
 */

export interface GitNumstatEntry {
  additions: number;
  deletions: number;
}

// ── public helpers ────────────────────────────────────────────────

/**
 * Read `git status --porcelain` for an entire working tree.
 * Returns a Map<filePath, statusValue> or undefined if git is unavailable.
 */
export async function readGitStatus(rootPath: string): Promise<Map<string, string> | undefined> {
  try {
    const { stdout } = await execFileAsync(
      'git',
      ['-C', rootPath, 'status', '--porcelain=v1', '-z', '--untracked-files=all'],
      {
        timeout: 5000,
        maxBuffer: 1024 * 1024,
        windowsHide: true,
      }
    );

    const files = new Map<string, string>();
    const records = stdout.split('\0');
    for (let index = 0; index < records.length; index += 1) {
      const record = records[index];
      if (!record) continue;
      const status = record.slice(0, 2);
      const filePath = record.slice(3);
      // Porcelain -z puts the destination first, followed by the original path.
      const originalPath = /[RC]/.test(status) ? records[++index] : filePath;
      files.set(filePath, gitStatusToValue(status, originalPath));
    }
    return files;
    // Git status failure means status is unknown; caller falls back.
  } catch {
    return undefined;
  }
}

/**
 * Read the git status line for a single file.
 */
export async function readGitStatusLine(
  rootPath: string,
  filePath: string
): Promise<string | undefined> {
  try {
    const { stdout } = await execFileAsync(
      'git',
      ['-C', rootPath, 'status', '--porcelain', '--', filePath],
      {
        timeout: 5000,
        maxBuffer: 1024 * 1024,
        windowsHide: true,
      }
    );
    return stdout.split(/\r?\n/).find(Boolean);
    // Single-file git status failure means unknown.
  } catch {
    return undefined;
  }
}

/**
 * Read `git diff` (unstaged, then cached) for a single file.
 */
export async function readGitDiff(rootPath: string, filePath: string): Promise<string> {
  try {
    const { stdout } = await execFileAsync('git', ['-C', rootPath, 'diff', '--', filePath], {
      timeout: 5000,
      maxBuffer: 1024 * 1024,
      windowsHide: true,
    });
    if (stdout.trim()) return stdout;

    const { stdout: cachedStdout } = await execFileAsync(
      'git',
      ['-C', rootPath, 'diff', '--cached', '--', filePath],
      {
        timeout: 5000,
        maxBuffer: 1024 * 1024,
        windowsHide: true,
      }
    );
    return cachedStdout.trim() ? cachedStdout : '';
    // Cached git command failure returns an empty branch.
  } catch {
    return '';
  }
}

/**
 * Read `git diff --numstat` (unstaged + cached) for the entire working tree.
 */
export async function readGitNumstat(rootPath: string): Promise<Map<string, GitNumstatEntry>> {
  const result = new Map<string, GitNumstatEntry>();
  try {
    const { stdout } = await execFileAsync('git', ['-C', rootPath, 'diff', '--numstat'], {
      timeout: 5000,
      maxBuffer: 1024 * 1024,
      windowsHide: true,
    });
    parseNumstatLines(stdout, result);

    const { stdout: cachedStdout } = await execFileAsync(
      'git',
      ['-C', rootPath, 'diff', '--cached', '--numstat'],
      {
        timeout: 5000,
        maxBuffer: 1024 * 1024,
        windowsHide: true,
      }
    );
    parseNumstatLines(cachedStdout, result);
  } catch {
    // git not available or not a git repo
  }
  return result;
}

/**
 * Restore a single file with `git restore` (fallback: `git checkout`).
 */
export async function restoreGitFile(rootPath: string, filePath: string): Promise<void> {
  try {
    await execFileAsync(
      'git',
      ['-C', rootPath, 'restore', '--staged', '--worktree', '--', filePath],
      {
        timeout: 5000,
        maxBuffer: 1024 * 1024,
        windowsHide: true,
      }
    );
  } catch {
    await execFileAsync('git', ['-C', rootPath, 'checkout', '--', filePath], {
      timeout: 5000,
      maxBuffer: 1024 * 1024,
      windowsHide: true,
    });
  }
}

/**
 * Stage a single file (`git add`). Works for modified, new and deleted files.
 */
export async function stageGitFile(rootPath: string, filePath: string): Promise<void> {
  await execFileAsync('git', ['-C', rootPath, 'add', '--', filePath], {
    timeout: 5000,
    maxBuffer: 1024 * 1024,
    windowsHide: true,
  });
}

/**
 * Unstage a single file (`git restore --staged`, fallback `git reset HEAD`).
 */
export async function unstageGitFile(rootPath: string, filePath: string): Promise<void> {
  try {
    await execFileAsync('git', ['-C', rootPath, 'restore', '--staged', '--', filePath], {
      timeout: 5000,
      maxBuffer: 1024 * 1024,
      windowsHide: true,
    });
  } catch {
    await execFileAsync('git', ['-C', rootPath, 'reset', 'HEAD', '--', filePath], {
      timeout: 5000,
      maxBuffer: 1024 * 1024,
      windowsHide: true,
    });
  }
}

/**
 * Parse the porcelain status line of a single file into staged/unstaged flags.
 * Returns undefined when git is unavailable or the file has no changes.
 */
export async function readGitStageState(
  rootPath: string,
  filePath: string
): Promise<{ staged: boolean; unstaged: boolean; untracked: boolean } | undefined> {
  const line = await readGitStatusLine(rootPath, filePath);
  if (!line) return undefined;
  const index = line[0] ?? ' ';
  const worktree = line[1] ?? ' ';
  if (index === '?' || worktree === '?') {
    return { staged: false, unstaged: true, untracked: true };
  }
  return {
    staged: index !== ' ',
    unstaged: worktree !== ' ',
    untracked: false,
  };
}

export interface WorktreeInfo {
  path: string;
  head: string;
  branch: string;
  isMain: boolean;
}

export async function listWorktrees(repoPath: string): Promise<WorktreeInfo[]> {
  const { stdout } = await execFileAsync(
    'git',
    ['-C', repoPath, 'worktree', 'list', '--porcelain'],
    {
      timeout: 10000,
      maxBuffer: 1024 * 1024,
      windowsHide: true,
    }
  );

  const worktrees: WorktreeInfo[] = [];
  let current: Partial<WorktreeInfo> = {};

  for (const line of stdout.split(/\r?\n/)) {
    if (line.startsWith('worktree ')) {
      if (current.path) {
        worktrees.push(current as WorktreeInfo);
      }
      current = { path: line.slice(9) };
    } else if (line.startsWith('HEAD ')) {
      current.head = line.slice(5);
    } else if (line.startsWith('branch ')) {
      current.branch = line.slice(7).replace(/^refs\/heads\//, '');
    } else if (line === 'bare') {
      current.isMain = false;
    } else if (line === '') {
      if (current.path) {
        worktrees.push(current as WorktreeInfo);
        current = {};
      }
    }
  }

  if (current.path) {
    worktrees.push(current as WorktreeInfo);
  }

  if (worktrees.length > 0) {
    worktrees[0].isMain = true;
  }

  return worktrees;
}

export async function addWorktree(
  repoPath: string,
  branch: string,
  targetPath: string
): Promise<{ path: string; branch: string }> {
  await execFileAsync('git', ['-C', repoPath, 'worktree', 'add', targetPath, branch], {
    timeout: 30000,
    maxBuffer: 1024 * 1024,
    windowsHide: true,
  });
  return { path: targetPath, branch };
}

export async function removeWorktree(
  repoPath: string,
  worktreePath: string,
  force?: boolean
): Promise<void> {
  const args = ['-C', repoPath, 'worktree', 'remove', worktreePath];
  if (force) {
    args.push('--force');
  }
  await execFileAsync('git', args, {
    timeout: 30000,
    maxBuffer: 1024 * 1024,
    windowsHide: true,
  });
}

// ── internal helpers ──────────────────────────────────────────────

function gitStatusToValue(status: string, previousPath?: string): string {
  if (status.includes('R')) return `renamed:${previousPath || ''}`;
  if (status === '??') return 'untracked:new';
  if (status.includes('A')) return 'added:new';
  if (status.includes('D')) return 'deleted:missing';
  return `modified:${status}`;
}

function parseNumstatLines(output: string, result: Map<string, GitNumstatEntry>): void {
  for (const line of output.split(/\r?\n/).filter(Boolean)) {
    const parts = line.split('\t');
    if (parts.length >= 3) {
      const additions = parts[0] === '-' ? 0 : Number.parseInt(parts[0], 10);
      const deletions = parts[1] === '-' ? 0 : Number.parseInt(parts[1], 10);
      const filePath = parts[2];
      if (Number.isFinite(additions) && Number.isFinite(deletions)) {
        const existing = result.get(filePath);
        if (existing) {
          existing.additions += additions;
          existing.deletions += deletions;
        } else {
          result.set(filePath, { additions, deletions });
        }
      }
    }
  }
}
