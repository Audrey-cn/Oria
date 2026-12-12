import { execFile } from 'child_process';
import { promisify } from 'util';
import path from 'path';
import { scanGitRepos, type RepoScanOptions } from './git-repo-scan';
import {
  reviewCreatePr,
  reviewPrInbox,
  reviewPrList,
  reviewRevert,
  reviewRevParse,
  reviewShipInfo,
  type CreatePrResult,
  type PrInboxInput,
  type PrInboxResult,
  type PrInboxSectionKey,
  type PrListResult,
  type ShipInfoResult,
} from './git-review-ops';
import { TtlCache } from './ttl-cache';
import {
  applyWorkspaceHunkPatch,
  validateWorkspaceGitPath,
  type HunkPatchAction,
} from './hunk-patch';

const execFileAsync = promisify(execFile);
const STASH_REF = /^stash@\{(\d+)\}$/;

export type GitStashListResult = {
  ok: boolean;
  entries: Array<{ ref: string; message: string; index: number }>;
  error?: string;
};

interface GitStatusResult {
  recentCommits?: Array<{ subject: string; files: string[] }>;
  branch: string;
  changedFiles: Array<{ status: string; filePath: string }>;
  stagedFiles: Array<{ status: string; filePath: string }>;
}

export interface GitSummaryResult {
  isRepository: boolean;
  branch: string;
  defaultBranch: string;
  originUrl: string | null;
  compareUrl: string | null;
  fileCount: number;
  stagedFileCount: number;
  additions: number;
  deletions: number;
  ahead: number;
  behind: number;
  hasUpstream: boolean;
}

interface GitCommitResult {
  ok: boolean;
  error?: string;
  message?: string;
}

const TRUNK_BRANCHES = ['main', 'master'];
const UNMERGED_STATUS_CODES = new Set(['DD', 'AU', 'UD', 'UA', 'DU', 'AA', 'UU']);

// Read-query cache for the environment summary panel, keyed per workspace root.
// The panel polls getSummary/listBranches every 2s and shipInfo every 30s. The
// git group is cheap (6 commands ≈ 0.2s), so it survives a short burst only;
// shipInfo shells out to `gh` twice and hits the GitHub API (~2.8s), so its
// 60s TTL keeps the panel open from re-hitting GitHub more than once a minute.
// Success-only: rejections are not cached (see TtlCache).
const SUMMARY_CACHE_TTL_MS = 1_000;
const BRANCHES_CACHE_TTL_MS = 1_000;
const SHIP_INFO_CACHE_TTL_MS = 60_000;
// The inbox fans out up to 5 user-level GitHub search queries per refresh
// (~seconds each). 30s TTL keeps manual view/filter changes without hammering
// the API while still feeling live; rejections are not cached (see TtlCache).
const INBOX_CACHE_TTL_MS = 30_000;

const readCache = new TtlCache();

function summaryCacheKey(rootPath: string): string {
  return `summary:${rootPath}`;
}

function branchesCacheKey(rootPath: string): string {
  return `branches:${rootPath}`;
}

function shipInfoCacheKey(rootPath: string): string {
  return `shipInfo:${rootPath}`;
}

function prInboxCacheKey(input: PrInboxInput): string {
  const after = input.after
    ? Object.keys(input.after)
        .sort()
        .map((key) => `${key}=${input.after![key as PrInboxSectionKey]}`)
        .join(',')
    : '*';
  return `prInbox:${input.view}:${input.state ?? 'ALL'}:${input.repo ?? '*'}:${(input.query ?? '').trim()}:${after}`;
}

interface ParsedGitWorktree {
  path: string;
  branch: string | null;
  detached: boolean;
  bare: boolean;
  locked: boolean;
}

async function gitLine(
  rootPath: string,
  args: string[],
  preserveWhitespace = false
): Promise<string> {
  try {
    const { stdout } = await execFileAsync('git', ['-C', rootPath, ...args], {
      timeout: 30_000,
      windowsHide: true,
      maxBuffer: 8 * 1024 * 1024,
    });
    return preserveWhitespace ? String(stdout || '') : String(stdout || '').trim();
  } catch {
    return '';
  }
}

export function parseGitPorcelainSummary(output: string): {
  fileCount: number;
  stagedFileCount: number;
} {
  const rows: string[] = [];
  if (output.includes('\0')) {
    const fields = output.split('\0').filter(Boolean);
    for (let index = 0; index < fields.length; index += 1) {
      const row = fields[index];
      rows.push(row);
      if (/[RC]/.test(row.slice(0, 2))) index += 1;
    }
  } else {
    rows.push(...output.split(/\r?\n/).filter(Boolean));
  }
  return {
    fileCount: rows.length,
    stagedFileCount: rows.filter(
      (row) => row[0] !== ' ' && row[0] !== '?' && !UNMERGED_STATUS_CODES.has(row.slice(0, 2))
    ).length,
  };
}

export function parseGitNumstat(output: string): { additions: number; deletions: number } {
  return output.split(/\r?\n/).reduce(
    (summary, row) => {
      if (!row) return summary;
      const [added, removed] = row.split('\t');
      const additions = Number.parseInt(added ?? '', 10);
      const deletions = Number.parseInt(removed ?? '', 10);
      if (Number.isFinite(additions)) summary.additions += additions;
      if (Number.isFinite(deletions)) summary.deletions += deletions;
      return summary;
    },
    { additions: 0, deletions: 0 }
  );
}

function githubRepositoryUrl(originUrl: string): string | null {
  const value = originUrl.trim().replace(/\.git$/, '');
  const scpMatch = /^git@github\.com:([^/]+\/.+)$/.exec(value);
  if (scpMatch) return `https://github.com/${scpMatch[1]}`;
  const urlMatch = /^(?:https?|ssh):\/\/(?:git@)?github\.com\/([^/]+\/.+)$/.exec(value);
  return urlMatch ? `https://github.com/${urlMatch[1]}` : null;
}

export function buildGitCompareUrl(
  originUrl: string,
  defaultBranchName: string,
  branchName: string
): string | null {
  const repositoryUrl = githubRepositoryUrl(originUrl);
  if (
    !repositoryUrl ||
    !defaultBranchName.trim() ||
    !branchName.trim() ||
    defaultBranchName === branchName
  ) {
    return null;
  }
  return `${repositoryUrl}/compare/${encodeURIComponent(defaultBranchName)}...${encodeURIComponent(branchName)}`;
}

// Default-branch fallback chain ported from the official Hermes Desktop
// `git-worktree-ops.ts`: origin/HEAD symbolic ref wins, then init.defaultBranch,
// then the first existing trunk branch (main/master), else ''.
export async function defaultBranch(rootPath: string): Promise<string> {
  const remote = (
    await gitLine(rootPath, ['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD'])
  ).replace(/^origin\//, '');

  if (remote) {
    return remote;
  }

  const configured = await gitLine(rootPath, ['config', '--get', 'init.defaultBranch']);

  if (configured) {
    return configured;
  }

  for (const branch of TRUNK_BRANCHES) {
    if (await gitLine(rootPath, ['show-ref', '--verify', `refs/heads/${branch}`])) {
      return branch;
    }
  }

  return '';
}

// Parse `git worktree list --porcelain`. The first record is the main worktree.
// Ported verbatim from the official Hermes Desktop `git-worktree-ops.ts`.
export function parseWorktrees(output: string): ParsedGitWorktree[] {
  const trees: ParsedGitWorktree[] = [];
  let current: ParsedGitWorktree | null = null;

  for (const line of output.split('\n')) {
    if (line.startsWith('worktree ')) {
      if (current) {
        trees.push(current);
      }

      current = {
        path: line.slice(9).trim(),
        branch: null,
        detached: false,
        bare: false,
        locked: false,
      };
    } else if (!current) {
      continue;
    } else if (line.startsWith('branch ')) {
      current.branch = line
        .slice(7)
        .trim()
        .replace(/^refs\/heads\//, '');
    } else if (line === 'detached') {
      current.detached = true;
    } else if (line === 'bare') {
      current.bare = true;
    } else if (line.startsWith('locked')) {
      current.locked = true;
    }
  }

  if (current) {
    trees.push(current);
  }

  return trees;
}

function fileActionPaths(rootPath: string, filePaths?: string[]): string[] {
  if (!filePaths?.length) return ['.'];
  const workspaceRoot = path.resolve(rootPath);
  for (const filePath of filePaths) {
    const relative = path.relative(workspaceRoot, path.resolve(workspaceRoot, filePath));
    if (
      !filePath ||
      filePath.includes('\0') ||
      path.isAbsolute(filePath) ||
      relative === '..' ||
      relative.startsWith(`..${path.sep}`) ||
      path.isAbsolute(relative)
    ) {
      throw new Error('Git file actions require workspace-relative paths.');
    }
  }
  return filePaths;
}

// A missing HEAD on a symbolic branch is an unborn index. Do not turn other
// Git errors (corrupt refs, detached/missing objects, or a non-repository) into
// a destructive-looking reset fallback.
async function hasCommittedHead(rootPath: string): Promise<boolean> {
  const options = { timeout: 10000, windowsHide: true };
  try {
    await execFileAsync(
      'git',
      ['-C', rootPath, 'rev-parse', '--verify', '--quiet', 'HEAD'],
      options
    );
    return true;
  } catch (error) {
    if ((error as { code?: unknown }).code !== 1) throw error;
  }
  const { stdout } = await execFileAsync(
    'git',
    ['-C', rootPath, 'symbolic-ref', '--quiet', 'HEAD'],
    options
  );
  try {
    await execFileAsync(
      'git',
      ['-C', rootPath, 'show-ref', '--verify', '--quiet', stdout.trim()],
      options
    );
  } catch (error) {
    if ((error as { code?: unknown }).code === 1) return false;
    throw error;
  }
  throw new Error('Unable to resolve the repository HEAD.');
}

class GitPanelService {
  async getSummary(rootPath: string): Promise<GitSummaryResult> {
    return readCache.getOrRun(summaryCacheKey(rootPath), SUMMARY_CACHE_TTL_MS, () =>
      this.loadSummary(rootPath)
    );
  }

  private async loadSummary(rootPath: string): Promise<GitSummaryResult> {
    const isRepository =
      (await gitLine(rootPath, ['rev-parse', '--is-inside-work-tree'])) === 'true';
    if (!isRepository) {
      return {
        isRepository: false,
        branch: '',
        defaultBranch: '',
        originUrl: null,
        compareUrl: null,
        fileCount: 0,
        stagedFileCount: 0,
        additions: 0,
        deletions: 0,
        ahead: 0,
        behind: 0,
        hasUpstream: false,
      };
    }

    const [
      branchOutput,
      symbolicBranch,
      statusOutput,
      numstatOutput,
      originUrl,
      defaultBranchName,
      divergence,
    ] = await Promise.all([
      gitLine(rootPath, ['branch', '--show-current']),
      gitLine(rootPath, ['symbolic-ref', '--quiet', '--short', 'HEAD']),
      gitLine(rootPath, ['status', '--porcelain=v1', '-z', '--untracked-files=all'], true),
      gitLine(rootPath, ['diff', '--numstat', 'HEAD']),
      gitLine(rootPath, ['remote', 'get-url', 'origin']),
      defaultBranch(rootPath),
      gitLine(rootPath, ['rev-list', '--left-right', '--count', 'HEAD...@{u}']),
    ]);
    const branch = branchOutput || symbolicBranch;
    const status = parseGitPorcelainSummary(statusOutput);
    const stats = parseGitNumstat(numstatOutput);
    const counts = /^(\d+)\s+(\d+)$/.exec(divergence);

    return {
      isRepository: true,
      branch,
      defaultBranch: defaultBranchName,
      originUrl: originUrl || null,
      compareUrl: originUrl ? buildGitCompareUrl(originUrl, defaultBranchName, branch) : null,
      ...status,
      ...stats,
      ahead: counts ? Number(counts[1]) : 0,
      behind: counts ? Number(counts[2]) : 0,
      hasUpstream: counts !== null,
    };
  }

  async getStatus(rootPath: string, includeRecent = false): Promise<GitStatusResult> {
    const result: GitStatusResult = { branch: '', changedFiles: [], stagedFiles: [] };

    try {
      const { stdout: branchStdout } = await execFileAsync(
        'git',
        ['-C', rootPath, 'branch', '--show-current'],
        {
          timeout: 5000,
          windowsHide: true,
        }
      );
      result.branch = branchStdout.trim();
    } catch {
      result.branch = 'unknown';
    }

    try {
      const { stdout } = await execFileAsync(
        'git',
        ['-C', rootPath, 'status', '--porcelain=v1', '-z', '--untracked-files=all'],
        {
          timeout: 5000,
          windowsHide: true,
        }
      );

      const records = stdout.split('\0');
      for (let index = 0; index < records.length; index += 1) {
        const line = records[index];
        if (!line) continue;
        const statusCode = line.slice(0, 2);
        const filePath = line.slice(3);
        if (/[RC]/.test(statusCode)) index += 1;
        if (UNMERGED_STATUS_CODES.has(statusCode)) {
          result.changedFiles.push({ status: 'conflict', filePath });
          continue;
        }
        const isStaged = statusCode[0] !== ' ' && statusCode[0] !== '?';
        const isUnstaged = statusCode[1] !== ' ' || statusCode.startsWith('??');

        const statusLabel = this.statusToLabel(statusCode);

        if (isStaged) {
          result.stagedFiles.push({ status: statusLabel, filePath });
        }
        if (isUnstaged || !isStaged) {
          result.changedFiles.push({ status: statusLabel, filePath });
        }
      }
    } catch {
      // git not available
    }

    // Intersect before returning so the renderer never receives unrelated file histories.
    if (includeRecent && (result.changedFiles.length || result.stagedFiles.length)) {
      try {
        const { stdout } = await execFileAsync(
          'git',
          [
            '--no-optional-locks',
            '-C',
            rootPath,
            'log',
            '--no-show-signature',
            '-6',
            '--since=7 days ago',
            '--relative',
            '--name-only',
            '--format=%x00%s',
            '-z',
          ],
          { timeout: 2500, maxBuffer: 32 * 1024, windowsHide: true }
        );
        const paths = new Set(
          [...result.changedFiles, ...result.stagedFiles].map((f) => f.filePath)
        );
        result.recentCommits = stdout
          .split('\0\0')
          .slice(0, 6)
          .flatMap((record) => {
            const [subject, ...names] = record.replace(/^\0/, '').split('\0');
            const files = names
              .map((n) => n.replace(/^\n/, ''))
              .filter((n) => paths.has(n))
              .slice(0, 30);
            return files.length && subject.trim() && subject.length <= 180
              ? [{ subject, files }]
              : [];
          });
      } catch {
        // An unborn branch or a slow filesystem must not discard the status snapshot.
        result.recentCommits = [];
      }
    }
    return result;
  }

  async commit(rootPath: string, message: string, amend?: boolean): Promise<GitCommitResult> {
    try {
      const args = ['-C', rootPath, 'commit', ...(amend ? ['--amend'] : []), '-m', message];
      await execFileAsync('git', args, {
        timeout: 10000,
        windowsHide: true,
      });
      this.invalidateRootCaches(rootPath);
      return { ok: true, message: 'Committed successfully.' };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : 'Commit failed.' };
    }
  }

  private statusToLabel(code: string): string {
    if (code.startsWith('??')) return 'untracked';
    if (code.includes('A')) return 'added';
    if (code.includes('D')) return 'deleted';
    if (code.includes('R')) return 'renamed';
    if (code.includes('M')) return 'modified';
    return code.trim() || 'unknown';
  }

  async blame(
    rootPath: string,
    filePath: string
  ): Promise<{
    ok: boolean;
    lines?: Array<{ lineNumber: number; author: string; date: string; summary: string }>;
    error?: string;
  }> {
    try {
      const { stdout } = await execFileAsync(
        'git',
        ['-C', rootPath, 'blame', '--date=short', '--line-porcelain', filePath],
        { timeout: 10000, windowsHide: true }
      );

      const lines: Array<{ lineNumber: number; author: string; date: string; summary: string }> =
        [];
      const rawLines = stdout.split('\n');
      let lineNum = 0;
      let author = '';
      let date = '';
      let summary = '';

      for (const raw of rawLines) {
        if (raw.startsWith('author ')) {
          author = raw.slice(7).trim();
        } else if (raw.startsWith('author-time ')) {
          // skip
        } else if (raw.startsWith('committer-time ')) {
          // skip
        } else if (raw.startsWith('summary ')) {
          summary = raw.slice(8).trim();
        } else if (raw.startsWith('\t')) {
          lineNum++;
          lines.push({
            lineNumber: lineNum,
            author,
            date: raw.slice(0, 10).trim() || date,
            summary,
          });
        } else if (/^[0-9a-f]{40}/.test(raw)) {
          author = '';
          date = '';
          summary = '';
        }
      }

      return { ok: true, lines };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  }

  async listBranches(rootPath: string): Promise<{
    ok: boolean;
    branches?: Array<{ name: string; current: boolean }>;
    error?: string;
  }> {
    return readCache.getOrRun(branchesCacheKey(rootPath), BRANCHES_CACHE_TTL_MS, () =>
      this.loadBranches(rootPath)
    );
  }

  private async loadBranches(rootPath: string): Promise<{
    ok: boolean;
    branches?: Array<{ name: string; current: boolean }>;
    error?: string;
  }> {
    try {
      const { stdout } = await execFileAsync('git', ['-C', rootPath, 'branch', '--list'], {
        timeout: 5000,
        windowsHide: true,
      });
      const branches = stdout
        .split('\n')
        .filter(Boolean)
        .map((line) => ({
          name: line.replace(/^\*?\s+/, '').trim(),
          current: line.startsWith('*'),
        }));
      return { ok: true, branches };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  }

  async createBranch(
    rootPath: string,
    branchName: string
  ): Promise<{ ok: boolean; error?: string }> {
    try {
      await execFileAsync('git', ['-C', rootPath, 'checkout', '-b', branchName], {
        timeout: 10000,
        windowsHide: true,
      });
      this.invalidateRootCaches(rootPath);
      return { ok: true };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  }

  async switchBranch(
    rootPath: string,
    branchName: string
  ): Promise<{ ok: boolean; error?: string }> {
    try {
      await execFileAsync('git', ['-C', rootPath, 'checkout', branchName], {
        timeout: 10000,
        windowsHide: true,
      });
      this.invalidateRootCaches(rootPath);
      return { ok: true };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  }
  async push(rootPath: string, remote?: string, branch?: string): Promise<GitCommitResult> {
    const args = ['push'];
    if (!remote && !branch) {
      const upstream = await gitLine(rootPath, ['rev-parse', '--verify', '@{u}']);
      if (!upstream) {
        const current = await gitLine(rootPath, ['branch', '--show-current']);
        if (current) args.push('-u', 'origin', current);
      }
    } else {
      args.push('--');
      if (remote) args.push(remote);
      if (branch) args.push(branch);
    }
    return this.runGitAction(rootPath, args, 'Pushed successfully.');
  }

  async pull(rootPath: string): Promise<GitCommitResult> {
    return this.runGitAction(rootPath, ['pull', '--ff-only'], 'Pulled successfully.');
  }

  async fetch(rootPath: string): Promise<GitCommitResult> {
    return this.runGitAction(rootPath, ['fetch'], 'Fetched successfully.');
  }

  async stashPush(rootPath: string): Promise<GitCommitResult> {
    return this.runGitAction(
      rootPath,
      ['stash', 'push', '--include-untracked'],
      'Stashed changes.'
    );
  }

  async stashPop(rootPath: string): Promise<GitCommitResult> {
    return this.runGitAction(rootPath, ['stash', 'pop', '--index'], 'Restored stashed changes.');
  }

  async stashList(rootPath: string): Promise<GitStashListResult> {
    try {
      const { stdout } = await execFileAsync(
        'git',
        ['-C', rootPath, 'stash', 'list', '--format=%gd%x09%gs'],
        { timeout: 10_000, windowsHide: true }
      );
      const entries: GitStashListResult['entries'] = [];
      for (const line of stdout.split(/\r?\n/)) {
        const separator = line.indexOf('\t');
        if (separator < 0) continue;
        const ref = line.slice(0, separator);
        const match = STASH_REF.exec(ref);
        if (match) {
          entries.push({ ref, message: line.slice(separator + 1), index: Number(match[1]) });
        }
      }
      return { ok: true, entries };
    } catch (error) {
      return {
        ok: false,
        entries: [],
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  async stashDrop(rootPath: string, ref?: string): Promise<{ ok: boolean; error?: string }> {
    if (ref !== undefined && !STASH_REF.test(ref)) {
      return { ok: false, error: 'Invalid stash ref. Expected stash@{N}.' };
    }
    const { ok, error } = await this.runGitAction(
      rootPath,
      ['stash', 'drop', ...(ref === undefined ? [] : [ref])],
      'Dropped stash.'
    );
    return ok ? { ok } : { ok, error };
  }

  private async runGitAction(
    rootPath: string,
    args: string[],
    message: string
  ): Promise<GitCommitResult> {
    try {
      await execFileAsync('git', ['-C', rootPath, ...args], {
        timeout: 30_000,
        windowsHide: true,
      });
      return { ok: true, message };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    } finally {
      // Failed operations can still update refs or leave conflicted files.
      this.invalidateRootCaches(rootPath);
    }
  }

  async stage(rootPath: string, filePaths?: string[]): Promise<GitCommitResult> {
    try {
      const paths = fileActionPaths(rootPath, filePaths);
      await execFileAsync(
        'git',
        ['--literal-pathspecs', '-C', rootPath, 'add', '-A', '--', ...paths],
        {
          timeout: 10000,
          windowsHide: true,
        }
      );
      this.invalidateRootCaches(rootPath);
      return { ok: true, message: 'Staged successfully.' };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : 'Stage failed.' };
    }
  }

  async unstage(rootPath: string, filePaths?: string[]): Promise<GitCommitResult> {
    try {
      const paths = fileActionPaths(rootPath, filePaths);
      const hasHead = await hasCommittedHead(rootPath);
      // An unborn branch has no commit to reset to. Remove entries only from
      // its index; --cached preserves even worktree content newer than the index.
      const operation = hasHead
        ? ['reset', 'HEAD', '--', ...paths]
        : ['rm', '--cached', '--force', '-r', '--ignore-unmatch', '--', ...paths];
      await execFileAsync('git', ['--literal-pathspecs', '-C', rootPath, ...operation], {
        timeout: 10000,
        windowsHide: true,
      });
      this.invalidateRootCaches(rootPath);
      return { ok: true, message: 'Unstaged successfully.' };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : 'Unstage failed.' };
    }
  }

  async applyHunkPatch(
    rootPath: string,
    patch: string,
    action: HunkPatchAction
  ): Promise<{ ok: boolean; error?: string }> {
    try {
      await applyWorkspaceHunkPatch(rootPath, patch, action);
      this.invalidateRootCaches(rootPath);
      return { ok: true };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  }

  async getDiff(
    rootPath: string,
    staged?: boolean,
    filePath?: string,
    patch?: boolean
  ): Promise<{ ok: boolean; diff?: string; error?: string }> {
    try {
      if (filePath !== undefined) await validateWorkspaceGitPath(rootPath, filePath);
      const args = ['--literal-pathspecs', '-C', rootPath, 'diff'];
      if (staged) args.push('--cached');
      args.push(
        ...(patch
          ? [
              '--patch',
              '--no-ext-diff',
              '--no-textconv',
              '--no-color',
              '--unified=3',
              '--no-relative',
              '--src-prefix=a/',
              '--dst-prefix=b/',
            ]
          : ['--stat'])
      );
      if (filePath !== undefined) args.push('--', filePath);
      else if (patch) args.push('--', '.');
      const { stdout } = await execFileAsync('git', args, {
        timeout: 10000,
        windowsHide: true,
      });
      return { ok: true, diff: stdout };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  }

  async getDefaultBranch(
    rootPath: string
  ): Promise<{ ok: boolean; branch?: string; error?: string }> {
    try {
      const { stdout } = await execFileAsync(
        'git',
        ['-C', rootPath, 'symbolic-ref', 'refs/remotes/origin/HEAD'],
        {
          timeout: 5000,
          windowsHide: true,
        }
      );
      const branch = stdout.trim().replace(/^refs\/remotes\/origin\//, '');
      return { ok: true, branch };
    } catch {
      try {
        const { stdout } = await execFileAsync(
          'git',
          ['-C', rootPath, 'branch', '-r', '--list', 'origin/HEAD'],
          {
            timeout: 5000,
            windowsHide: true,
          }
        );
        const match = stdout.match(/origin\/HEAD\s*->\s*origin\/(.+)/);
        return { ok: true, branch: match?.[1] ?? 'main' };
      } catch {
        return { ok: true, branch: 'main' };
      }
    }
  }

  // F24 parity with the official Hermes Desktop `oria-core:git:worktreeList`
  // read-only query. The official handler takes a renderer-supplied repoPath;
  // New CC resolves the workspace root from the session lease at the IPC layer
  // (`withAuthorizedSessionWorkspace`), and uses bare `git` like every other
  // gitPanel method instead of the official bundled-git lookup. Fail-closed:
  // git failure / non-repo yields [].
  async listWorktrees(rootPath: string): Promise<
    Array<{
      path: string;
      branch: string | null;
      isMain: boolean;
      detached: boolean;
      locked: boolean;
    }>
  > {
    try {
      const { stdout } = await execFileAsync(
        'git',
        ['-C', rootPath, 'worktree', 'list', '--porcelain'],
        { timeout: 30_000, windowsHide: true, maxBuffer: 8 * 1024 * 1024 }
      );

      return parseWorktrees(stdout).map((tree, index) => ({
        path: tree.path,
        branch: tree.branch,
        isMain: index === 0,
        detached: tree.detached,
        locked: tree.locked,
      }));
    } catch {
      return [];
    }
  }

  // F24 parity with the official Hermes Desktop `oria-core:git:baseBranchList`
  // read-only query (same session-scoping and bare-git adaptation as
  // listWorktrees). Branches the caller can base a new worktree on, most
  // recently committed first; the remote default branch (origin/HEAD) is
  // flagged, or the local default when no remote exists. Fail-closed: [].
  async listBaseBranches(
    rootPath: string
  ): Promise<Array<{ name: string; isRemote: boolean; isDefault: boolean }>> {
    try {
      const { stdout } = await execFileAsync(
        'git',
        [
          '-C',
          rootPath,
          'for-each-ref',
          '--format=%(refname:short)\t%(committerdate:iso)',
          '--sort=-committerdate',
          'refs/heads',
          'refs/remotes',
        ],
        { timeout: 30_000, windowsHide: true, maxBuffer: 8 * 1024 * 1024 }
      );

      const remoteDefault = await gitLine(rootPath, [
        'symbolic-ref',
        '--quiet',
        '--short',
        'refs/remotes/origin/HEAD',
      ]);
      const localDefault = await defaultBranch(rootPath);

      return stdout
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean)
        .map((line) => {
          const [name] = line.split('\t');

          return {
            name,
            isRemote: name.startsWith('origin/'),
            isDefault: Boolean(
              (remoteDefault && name === remoteDefault) ||
              (!remoteDefault && localDefault && name === localDefault)
            ),
          };
        });
    } catch {
      return [];
    }
  }

  // F25 parity with the official Hermes Desktop `oria-core:git:scanRepos`
  // read-only scan: a depth-capped pure fs walk, never a git binary call. The
  // renderer supplies the profile-scoped roots/options from Oria Core workspace
  // config; an empty root list keeps the official home-directory scan.
  // Fail-closed: any fs walk failure yields [].
  async scanRepos(
    roots: string[],
    options: RepoScanOptions = {}
  ): Promise<Array<{ root: string; label: string }>> {
    try {
      return await scanGitRepos(roots, options);
    } catch {
      return [];
    }
  }

  // P3 git.review parity: the five git.review APIs that were still `needed`.
  // Session-scoped via the IPC workspace lease like every other gitPanel
  // method; bare `git` / `gh` binaries with fail-closed typed results.
  async revert(
    rootPath: string,
    filePath?: string | null
  ): Promise<{ ok: boolean; error?: string }> {
    const result = await reviewRevert(rootPath, filePath ?? null);
    if (result.ok) this.invalidateRootCaches(rootPath);
    return result;
  }

  async revParse(rootPath: string, ref?: string): Promise<string | null> {
    return reviewRevParse(rootPath, ref);
  }

  async shipInfo(rootPath: string): Promise<ShipInfoResult> {
    return readCache.getOrRun(shipInfoCacheKey(rootPath), SHIP_INFO_CACHE_TTL_MS, () =>
      reviewShipInfo(rootPath)
    );
  }

  async prList(rootPath: string, branches?: string[], numbers?: number[]): Promise<PrListResult> {
    return reviewPrList(rootPath, branches, numbers);
  }

  // F-gap PR inbox (campaign 2026-08-24-pr-plugins): user-wide GitHub search
  // (review-requested/team-review-requested/reviewed-by/author qualifiers).
  // Not workspace-bound — mirrors the scan-repos session-authorization model.
  async prInbox(input: PrInboxInput): Promise<PrInboxResult> {
    return readCache.getOrRun(prInboxCacheKey(input), INBOX_CACHE_TTL_MS, () =>
      reviewPrInbox(input)
    );
  }

  async createPr(
    rootPath: string,
    title?: string,
    body?: string,
    draft?: boolean
  ): Promise<CreatePrResult> {
    const result = await reviewCreatePr(rootPath, { title, body, draft });
    if (result.ok) this.invalidateRootCaches(rootPath);
    return result;
  }

  // A successful write op makes every cached read for this root stale (branch,
  // status, diff stats, PR state).
  private invalidateRootCaches(rootPath: string): void {
    readCache.delete(summaryCacheKey(rootPath));
    readCache.delete(branchesCacheKey(rootPath));
    readCache.delete(shipInfoCacheKey(rootPath));
  }
}

export const gitPanelService = new GitPanelService();
