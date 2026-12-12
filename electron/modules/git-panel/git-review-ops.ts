// Git ops for the git.review parity slice: revert, revParse, shipInfo,
// prList and createPr. Ported from the official Hermes Desktop
// `git-review-ops.ts`; PR operations shell out to the `gh` CLI and fail
// closed when it is missing, unauthenticated, or the repo has no GitHub
// remote. Command execution is injectable so the parsers and fail-closed
// paths are unit-testable without spawning real binaries.

import { execFile } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const GIT_TIMEOUT_MS = 30_000;
const GH_TIMEOUT_MS = 30_000;
const MAX_BUFFER_BYTES = 8 * 1024 * 1024;
const PR_QUERY_BRANCH_CHUNK = 50;
const PR_QUERY_BRANCH_CAP = 300;
const PR_CHECK_STATE_FIELD =
  'commits(last: 1) { nodes { commit { statusCheckRollup { state } } } }';
const PR_NODE_FIELDS =
  'number state isDraft isCrossRepository title url headRefName ' + PR_CHECK_STATE_FIELD;

export interface CommandOptions {
  cwd: string;
  env?: NodeJS.ProcessEnv;
  timeout: number;
  maxBuffer: number;
  windowsHide: boolean;
}

export interface CommandResult {
  ok: boolean;
  stdout: string;
}

export type CommandRunner = (
  command: string,
  args: string[],
  options: CommandOptions
) => Promise<CommandResult>;

export interface ShipInfoPr {
  url: string;
  state: string;
  number: number;
  checks: PrCheckRow[] | null;
  mergeable: 'MERGEABLE' | 'CONFLICTING' | 'UNKNOWN' | null;
  commentCount: number;
  comments: PrComment[];
}

export type PrCheckStatus = 'success' | 'failure' | 'pending' | 'skipped' | 'neutral' | 'unknown';

export interface PrCheckRow {
  name: string;
  workflow?: string;
  status: PrCheckStatus;
  detailsUrl?: string;
}

export interface PrComment {
  id: string;
  author: string;
  body: string;
  url?: string;
}

type PrCheckState = 'success' | 'failure' | 'pending';

function prCheckState(value: unknown): { checkState?: PrCheckState } {
  const pr = value as {
    commits?: { nodes?: Array<{ commit?: { statusCheckRollup?: { state?: string } } }> };
  };
  const state = pr.commits?.nodes?.[0]?.commit?.statusCheckRollup?.state;
  switch (state) {
    case 'SUCCESS':
      return { checkState: 'success' };
    case 'ERROR':
    case 'FAILURE':
      return { checkState: 'failure' };
    case 'EXPECTED':
    case 'PENDING':
      return { checkState: 'pending' };
    default:
      return {};
  }
}

export interface PrSummary {
  branch: string;
  draft: boolean;
  checkState?: PrCheckState;
  number: number;
  state: string;
  title: string;
  url: string;
}

export interface ShipInfoResult {
  ghReady: boolean;
  pr: ShipInfoPr | null;
}

export interface PrListResult {
  ghReady: boolean;
  prs: PrSummary[];
}

export interface CreatePrResult {
  ok: boolean;
  url?: string;
  error?: string;
}

// ── PR inbox (campaign 2026-08-24-pr-plugins, Gap A) ──
// The legacy prList surface answers "which of OUR branches has a PR" and is
// branch-scoped (headRefName-conditioned, minimal fields). The inbox asks
// "what needs my review / did I author" user-wide — a different question with
// a different shape, so it gets its own search-based query. Search qualifiers
// are the same ones Codex uses per section (review-requested:@me,
// team-review-requested:@me, reviewed-by:@me, author:@me).

export type PrInboxView = 'all' | 'reviewing' | 'authored';
export type PrLifecycleFilter = 'ALL' | 'OPEN' | 'MERGED' | 'CLOSED';
export type PrInboxSectionKey =
  'userReviewRequested' | 'teamReviewRequested' | 'reviewed' | 'authored' | 'results';
export type PrInboxStatus = 'ready' | 'partial' | 'error' | 'missing' | 'unavailable';

export interface PrInboxRow {
  number: number;
  title: string;
  url: string;
  state: 'OPEN' | 'MERGED' | 'CLOSED';
  isDraft: boolean;
  checkState?: PrCheckState;
  isCrossRepository: boolean;
  author: { login: string; avatarUrl: string | null };
  repository: { owner: string; name: string };
  headRefName: string;
  updatedAt: string;
  additions: number;
  deletions: number;
  mergeable: 'MERGEABLE' | 'CONFLICTING' | 'UNKNOWN' | null;
  reviewDecision: 'APPROVED' | 'CHANGES_REQUESTED' | 'REVIEW_REQUIRED' | null;
}

export interface PrInboxInput {
  view: PrInboxView;
  state?: PrLifecycleFilter;
  /** `owner/name`; omit for all repositories. */
  repo?: string;
  /** Free-text search (the inbox "results" section). */
  query?: string;
  /** Per-section cursor for the next page (Load more); keyed by section. */
  after?: Partial<Record<PrInboxSectionKey, string>>;
}

export interface PrInboxPageInfo {
  hasNextPage: boolean;
  endCursor: string | null;
}

export interface PrInboxResult {
  status: PrInboxStatus;
  login: string | null;
  sections: Partial<Record<PrInboxSectionKey, PrInboxRow[]>>;
  /** Per-section pagination state (Load more). */
  pageInfo?: Partial<Record<PrInboxSectionKey, PrInboxPageInfo>>;
  /** Sections that failed to load (partial state). */
  unavailableSections?: PrInboxSectionKey[];
  error?: string;
}

const INBOX_SEARCH_FIRST = 50;
const INBOX_NODE_FIELDS =
  'number title url state isDraft isCrossRepository headRefName updatedAt additions deletions ' +
  'mergeable reviewDecision author { login avatarUrl } repository { owner { login } name } ' +
  PR_CHECK_STATE_FIELD;

const SECTION_QUALIFIERS: Record<PrInboxSectionKey, string> = {
  userReviewRequested: 'review-requested:@me',
  teamReviewRequested: 'team-review-requested:@me',
  reviewed: 'reviewed-by:@me',
  authored: 'author:@me',
  results: '',
};

// Which sections each inbox view shows (charter §7 decision 2). The `results`
// section is appended when the user is searching, in every view.
export function inboxSectionsForView(view: PrInboxView): PrInboxSectionKey[] {
  if (view === 'reviewing') return ['userReviewRequested', 'teamReviewRequested'];
  if (view === 'authored') return ['authored'];
  return ['userReviewRequested', 'teamReviewRequested', 'reviewed', 'authored'];
}

export function prInboxSearchQuery(section: PrInboxSectionKey, input: PrInboxInput): string {
  const parts = ['is:pr', SECTION_QUALIFIERS[section]];
  if (input.state && input.state !== 'ALL') {
    parts.push(input.state === 'MERGED' ? 'is:merged' : `state:${input.state.toLowerCase()}`);
  }
  if (input.repo) parts.push(`repo:${input.repo}`);
  const extra = (input.query ?? '').trim();
  if (extra) parts.push(extra);
  return parts.filter(Boolean).join(' ');
}

export function prInboxDocument(): string {
  return `query($q: String!, $after: String) { search(query: $q, type: ISSUE, first: ${INBOX_SEARCH_FIRST}, after: $after) { issueCount pageInfo { hasNextPage endCursor } nodes { ... on PullRequest { ${INBOX_NODE_FIELDS} } } } }`;
}

export function prInboxRow(node: unknown): PrInboxRow | null {
  const record = (node ?? {}) as Record<string, unknown>;
  if (!record.number) return null;
  const author = (record.author ?? {}) as Record<string, unknown>;
  const repository = (record.repository ?? {}) as Record<string, unknown>;
  const owner = (repository.owner ?? {}) as Record<string, unknown>;
  return {
    number: Number(record.number) || 0,
    title: String(record.title ?? ''),
    url: String(record.url ?? ''),
    state:
      String(record.state ?? 'OPEN') === 'MERGED' || String(record.state ?? '') === 'CLOSED'
        ? (String(record.state) as 'MERGED' | 'CLOSED')
        : 'OPEN',
    isDraft: Boolean(record.isDraft),
    ...prCheckState(record),
    isCrossRepository: Boolean(record.isCrossRepository),
    author: {
      login: String(author.login ?? ''),
      avatarUrl: typeof author.avatarUrl === 'string' ? author.avatarUrl : null,
    },
    repository: {
      owner: String(owner.login ?? ''),
      name: String(repository.name ?? ''),
    },
    headRefName: String(record.headRefName ?? ''),
    updatedAt: String(record.updatedAt ?? ''),
    additions: Number(record.additions) || 0,
    deletions: Number(record.deletions) || 0,
    mergeable:
      record.mergeable === 'MERGEABLE' ||
      record.mergeable === 'CONFLICTING' ||
      record.mergeable === 'UNKNOWN'
        ? (record.mergeable as PrInboxRow['mergeable'])
        : null,
    reviewDecision:
      record.reviewDecision === 'APPROVED' ||
      record.reviewDecision === 'CHANGES_REQUESTED' ||
      record.reviewDecision === 'REVIEW_REQUIRED'
        ? (record.reviewDecision as PrInboxRow['reviewDecision'])
        : null,
  };
}

export function parsePrInboxResponse(stdout: string): PrInboxRow[] {
  return parsePrInboxPayload(stdout).rows;
}

export function parsePrInboxPayload(stdout: string): {
  rows: PrInboxRow[];
  pageInfo: PrInboxPageInfo;
} {
  try {
    const search = (JSON.parse(stdout)?.data?.search ?? {}) as Record<string, unknown>;
    const nodes = (search.nodes ?? []) as unknown[];
    const rows: PrInboxRow[] = [];
    for (const node of nodes) {
      const row = prInboxRow(node);
      if (row) rows.push(row);
    }
    const page = (search.pageInfo ?? {}) as Record<string, unknown>;
    return {
      rows,
      pageInfo: {
        hasNextPage: page.hasNextPage === true,
        endCursor: typeof page.endCursor === 'string' ? page.endCursor : null,
      },
    };
  } catch {
    return { rows: [], pageInfo: { hasNextPage: false, endCursor: null } };
  }
}

// gh availability ladder for the inbox (Codex xt states):
// missing  = gh binary absent (install prompt)
// unavailable = gh present but not authenticated (check again)
// ready / partial / error = authenticated; per-section query outcomes.
export async function reviewPrInbox(
  input: PrInboxInput,
  runner: CommandRunner = defaultCommandRunner
): Promise<PrInboxResult> {
  const cwd = os.homedir();
  const version = await runGh(cwd, ['--version'], runner);
  if (!version.ok) {
    return { status: 'missing', login: null, sections: {} };
  }

  const identity = await runGh(cwd, ['api', 'user', '--jq', '.login'], runner);
  if (!identity.ok) {
    return { status: 'unavailable', login: null, sections: {} };
  }
  const login = identity.stdout.trim();

  const sections = inboxSectionsForView(input.view);
  const searching = Boolean((input.query ?? '').trim());
  if (searching) sections.push('results');

  const result: PrInboxResult = { status: 'ready', login, sections: {} };
  const unavailable: PrInboxSectionKey[] = [];
  let anyOk = false;

  for (const section of sections) {
    const query = prInboxSearchQuery(section, input);
    const args = ['api', 'graphql', '-f', `query=${prInboxDocument()}`, '-f', `q=${query}`];
    const cursor = input.after?.[section];
    if (cursor) args.push('-f', `after=${cursor}`);
    const res = await runGh(cwd, args, runner);
    if (!res.ok) {
      unavailable.push(section);
      continue;
    }
    anyOk = true;
    const payload = parsePrInboxPayload(res.stdout);
    result.sections[section] = payload.rows;
    result.pageInfo = { ...result.pageInfo, [section]: payload.pageInfo };
  }

  if (unavailable.length > 0) {
    result.status = anyOk ? 'partial' : 'error';
    result.unavailableSections = unavailable;
  }
  return result;
}

export const defaultCommandRunner: CommandRunner = async (command, args, options) => {
  try {
    const { stdout } = await execFileAsync(command, args, options);
    return { ok: true, stdout: String(stdout || '') };
  } catch {
    return { ok: false, stdout: '' };
  }
};

// GUI-launched Electron apps on macOS inherit a minimal PATH that often omits
// Homebrew and other package-manager bins where `gh` lives. Mirror the
// official `ghEnv` augmentation (official resolver also checks these exact
// locations before falling back to PATH).
export function ghEnvironment(
  processEnv: NodeJS.ProcessEnv = process.env,
  homeDir: string = os.homedir()
): NodeJS.ProcessEnv {
  const extra = [
    '/opt/homebrew/bin',
    '/usr/local/bin',
    '/usr/bin',
    path.join(homeDir, '.local', 'bin'),
  ];

  return {
    ...processEnv,
    PATH: [...extra, processEnv.PATH].filter(Boolean).join(path.delimiter),
  };
}

export async function runGit(
  rootPath: string,
  args: string[],
  runner: CommandRunner = defaultCommandRunner
): Promise<CommandResult> {
  return runner('git', ['-C', rootPath, ...args], {
    cwd: rootPath,
    timeout: GIT_TIMEOUT_MS,
    maxBuffer: MAX_BUFFER_BYTES,
    windowsHide: true,
  });
}

export async function runGh(
  cwd: string,
  args: string[],
  runner: CommandRunner = defaultCommandRunner
): Promise<CommandResult> {
  return runner('gh', args, {
    cwd,
    env: ghEnvironment(),
    timeout: GH_TIMEOUT_MS,
    maxBuffer: MAX_BUFFER_BYTES,
    windowsHide: true,
  });
}

export function prPayload(pr: unknown): PrSummary {
  const record = (pr ?? {}) as Record<string, unknown>;

  return {
    branch: String(record.headRefName ?? ''),
    draft: Boolean(record.isDraft),
    ...prCheckState(record),
    number: Number(record.number) || 0,
    state: String(record.state ?? '').toLowerCase(),
    title: String(record.title ?? ''),
    url: String(record.url ?? ''),
  };
}

// GraphQL asks per branch, so the answer can't be crowded out the way a
// `gh pr list` page can. Aliases let one request carry many branches; 50 keeps
// the document well inside GitHub's node budget (official chunk/cap values).
export function prQueryFor(
  owner: string,
  name: string,
  branches: string[],
  numbers: number[]
): string {
  const fields = [
    ...branches.map(
      (branch, index) =>
        `b${index}: pullRequests(headRefName: ${JSON.stringify(branch)}, first: 5, ` +
        `orderBy: {field: CREATED_AT, direction: DESC}) ` +
        `{ nodes { ${PR_NODE_FIELDS} } }`
    ),
    ...numbers.map(
      (number, index) => `n${index}: pullRequest(number: ${number}) { ${PR_NODE_FIELDS} }`
    ),
  ].join('\n');

  return `query { repository(owner: ${JSON.stringify(owner)}, name: ${JSON.stringify(name)}) {\n${fields}\n} }`;
}

export function normalizePrQueryInput(
  branches?: string[],
  numbers?: number[]
): { branches: string[]; numbers: number[] } {
  const wanted = [...new Set((branches || []).filter(Boolean).map(String))].slice(
    0,
    PR_QUERY_BRANCH_CAP
  );
  const byNumber = [...new Set((numbers || []).map(Number).filter(Boolean))].slice(
    0,
    PR_QUERY_BRANCH_CAP
  );

  return { branches: wanted, numbers: byNumber };
}

export function parsePrListResponse(stdout: string): PrSummary[] {
  try {
    const repository = (JSON.parse(stdout)?.data?.repository ?? {}) as Record<string, unknown>;
    const prs: PrSummary[] = [];

    for (const key of Object.keys(repository)) {
      // Asked for by number, so it's ours by construction — a fork PR can't be
      // recovered from our own transcript. Asked for by branch, it has to
      // prove it: fork PRs share our branch namespace, and a contributor's
      // `main` is how a session on trunk ends up badged with a stranger's PR.
      const byNumber = key.startsWith('n') ? repository[key] : null;
      const byBranch = key.startsWith('n')
        ? null
        : ((repository[key] as { nodes?: unknown[] } | null)?.nodes ?? []).find(
            (node) => node && !(node as Record<string, unknown>).isCrossRepository
          );
      const pr = byNumber ?? byBranch;

      if (pr && (pr as Record<string, unknown>).headRefName) {
        prs.push(prPayload(pr));
      }
    }

    return prs;
  } catch {
    return [];
  }
}

// Resolve a ref to a commit sha (captures the turn baseline for "Last turn").
export async function reviewRevParse(
  rootPath: string,
  ref?: string,
  runner: CommandRunner = defaultCommandRunner
): Promise<string | null> {
  const result = await runGit(rootPath, ['rev-parse', ref || 'HEAD'], runner);

  if (!result.ok) {
    return null;
  }

  return result.stdout.trim() || null;
}

// Discard changes back to the committed state. Destructive — the renderer
// confirms first. Restores tracked files and removes untracked ones. The
// official implementation swallows both git failures and always reports ok;
// New CC hardens that to ok:false when neither checkout nor clean could run
// (e.g. git missing), while still treating the tracked-file flow (checkout
// ok / clean pathspec miss) and the untracked-file flow (checkout miss /
// clean ok) as success.
export async function reviewRevert(
  rootPath: string,
  filePath: string | null,
  runner: CommandRunner = defaultCommandRunner
): Promise<{ ok: boolean; error?: string }> {
  if (filePath) {
    const relative = path.relative(path.resolve(rootPath), path.resolve(rootPath, filePath));
    const failure = { ok: false, error: 'Discard failed: git could not restore the file.' };
    if (
      !relative ||
      relative === '..' ||
      relative.startsWith(`..${path.sep}`) ||
      path.isAbsolute(relative)
    ) {
      return { ok: false, error: 'File is outside the selected workspace.' };
    }
    // Literal pathspecs keep names containing glob characters scoped to the selected file.
    const literal = (value: string) => `:(literal)${value}`;
    // Read the whole status: restricting it to a rename destination makes Git
    // report an addition and loses the original path that must also be restored.
    const status = await runGit(
      rootPath,
      ['status', '--porcelain=v1', '-z', '--untracked-files=all'],
      runner
    );
    if (!status.ok) return failure;
    if (!status.stdout) return { ok: true };
    const records = status.stdout.split('\0');
    const normalized = relative.split(path.sep).join('/');
    let change: { code: string; destination: string; source?: string } | undefined;
    for (let index = 0; index < records.length; index += 1) {
      const record = records[index];
      if (!record) continue;
      const code = record.slice(0, 2);
      const destination = record.slice(3);
      const source = /[RC]/.test(code) ? records[++index] : undefined;
      if (destination === normalized || source === normalized)
        change = { code, destination, source };
    }
    if (!change) return { ok: true };
    const code = change.code;
    const paths = [change.destination];
    if (code.includes('R') && change.source) paths.push(change.source);
    const pathspecs = paths.map(literal);
    if (code !== '??') {
      const head = await runGit(rootPath, ['rev-parse', '--verify', 'HEAD'], runner);
      const restored = await runGit(
        rootPath,
        head.ok
          ? ['restore', '--source=HEAD', '--staged', '--worktree', '--', ...pathspecs]
          : ['rm', '--force', '--', ...pathspecs],
        runner
      );
      if (!restored.ok) return failure;
    }
    const cleaned = await runGit(rootPath, ['clean', '-fd', '--', ...pathspecs], runner);
    if (!cleaned.ok) return failure;
    const remaining = await runGit(
      rootPath,
      ['status', '--porcelain=v1', '-z', '--', ...pathspecs],
      runner
    );
    return remaining.ok && !remaining.stdout ? { ok: true } : failure;
  }
  const checkout = filePath
    ? await runGit(rootPath, ['checkout', 'HEAD', '--', filePath], runner)
    : await runGit(rootPath, ['checkout', 'HEAD', '--', '.'], runner);
  const clean = filePath
    ? await runGit(rootPath, ['clean', '-fd', '--', filePath], runner)
    : await runGit(rootPath, ['clean', '-fd'], runner);

  if (!checkout.ok && !clean.ok) {
    return { ok: false, error: 'Revert failed: git could not restore the file.' };
  }

  return { ok: true };
}

// Mirrors Codex's `gitSummary.pullRequestChecks` states from a `gh pr view
// --json statusCheckRollup,mergeable,comments` payload. statusCheckRollup
// returns a check-run/status-context union; the six New CC states collapse the
// GitHub status/conclusion space exactly once (no invented states, no lossy
// "everything else is unknown" — the mapping is the contract).
function mapCheckStatus(status: unknown, conclusion: unknown): PrCheckStatus {
  const state = String(status ?? '').toUpperCase();
  const result = String(conclusion ?? '').toUpperCase();
  if (state === 'SUCCESS') return 'success';
  if (state === 'FAILURE' || state === 'ERROR') return 'failure';
  if (state === 'NEUTRAL') return 'neutral';
  if (
    state === 'PENDING' ||
    state === 'IN_PROGRESS' ||
    state === 'QUEUED' ||
    state === 'WAITING' ||
    state === 'REQUESTED' ||
    state === 'EXPECTED'
  ) {
    return 'pending';
  }
  if (state === 'COMPLETED') {
    if (result === 'SUCCESS') return 'success';
    if (
      result === 'FAILURE' ||
      result === 'STARTUP_FAILURE' ||
      result === 'TIMED_OUT' ||
      result === 'ACTION_REQUIRED'
    ) {
      return 'failure';
    }
    if (result === 'SKIPPED' || result === 'CANCELLED') return 'skipped';
    if (result === 'NEUTRAL') return 'neutral';
    return 'unknown';
  }
  return 'unknown';
}

export function parsePrChecksPayload(stdout: string): ShipInfoPr {
  try {
    const raw = JSON.parse(stdout) as Record<string, unknown>;
    const rollup = Array.isArray(raw.statusCheckRollup) ? raw.statusCheckRollup : [];
    const checks: PrCheckRow[] = [];
    for (const entry of rollup) {
      const record = (entry ?? {}) as Record<string, unknown>;
      const name = String(record.name ?? record.context ?? '').trim();
      if (!name) continue;
      const workflow =
        typeof record.workflowName === 'string' && record.workflowName
          ? record.workflowName
          : undefined;
      const detailsUrl =
        typeof record.detailsUrl === 'string' && record.detailsUrl
          ? record.detailsUrl
          : typeof record.targetUrl === 'string' && record.targetUrl
            ? record.targetUrl
            : undefined;
      checks.push({
        name,
        ...(workflow ? { workflow } : {}),
        status: mapCheckStatus(record.status, record.conclusion),
        ...(detailsUrl ? { detailsUrl } : {}),
      });
    }
    const commentNodes = Array.isArray(raw.comments) ? (raw.comments as unknown[]) : [];
    const comments: PrComment[] = [];
    for (const node of commentNodes) {
      const record = (node ?? {}) as Record<string, unknown>;
      const author = (record.author ?? {}) as Record<string, unknown>;
      comments.push({
        id: String(record.id ?? record.databaseId ?? ''),
        author: String(author.login ?? ''),
        body: String(record.body ?? ''),
        ...(typeof record.url === 'string' && record.url ? { url: record.url } : {}),
      });
    }
    return {
      url: String(raw.url ?? ''),
      state: String(raw.state ?? ''),
      number: Number(raw.number) || 0,
      checks,
      mergeable:
        raw.mergeable === 'MERGEABLE' ||
        raw.mergeable === 'CONFLICTING' ||
        raw.mergeable === 'UNKNOWN'
          ? (raw.mergeable as ShipInfoPr['mergeable'])
          : null,
      commentCount: comments.length,
      comments,
    };
  } catch {
    return {
      url: '',
      state: '',
      number: 0,
      checks: null,
      mergeable: null,
      commentCount: 0,
      comments: [],
    };
  }
}

// gh availability + auth + whether this branch already has a PR. Reads only;
// drives the PR button's enabled/label state. `ghReady` is false when gh is
// missing OR not authenticated — either way the PR action can't run.
export async function reviewShipInfo(
  rootPath: string,
  runner: CommandRunner = defaultCommandRunner
): Promise<ShipInfoResult> {
  const auth = await runGh(rootPath, ['auth', 'status'], runner);

  if (!auth.ok) {
    return { ghReady: false, pr: null };
  }

  const view = await runGh(
    rootPath,
    ['pr', 'view', '--json', 'url,state,number,statusCheckRollup,mergeable,comments'],
    runner
  );

  if (!view.ok) {
    // gh exits non-zero when no PR exists for the branch — that's not an error.
    return { ghReady: true, pr: null };
  }

  const pr = parsePrChecksPayload(view.stdout);

  return {
    ghReady: true,
    pr: pr.url ? pr : null,
  };
}

// The PR for each of the given branches, keyed by branch. Asks GitHub about
// the branches we actually have sessions on rather than listing the repo's
// newest PRs and hoping ours are in the page. One GraphQL request per 50
// branches; reads only.
export async function reviewPrList(
  rootPath: string,
  branches?: string[],
  numbers?: number[],
  runner: CommandRunner = defaultCommandRunner
): Promise<PrListResult> {
  const { branches: wanted, numbers: byNumber } = normalizePrQueryInput(branches, numbers);

  if (wanted.length === 0 && byNumber.length === 0) {
    return { ghReady: false, prs: [] };
  }

  const repo = await runGh(
    rootPath,
    ['repo', 'view', '--json', 'nameWithOwner', '-q', '.nameWithOwner'],
    runner
  );
  const [owner, name] = repo.stdout.trim().split('/');

  if (!repo.ok || !owner || !name) {
    // gh missing, unauthenticated, or no GitHub remote — all "nothing to badge".
    return { ghReady: false, prs: [] };
  }

  const prs: PrSummary[] = [];
  const chunks: Array<[string[], number[]]> = [];

  for (let start = 0; start < wanted.length; start += PR_QUERY_BRANCH_CHUNK) {
    chunks.push([wanted.slice(start, start + PR_QUERY_BRANCH_CHUNK), []]);
  }

  for (let start = 0; start < byNumber.length; start += PR_QUERY_BRANCH_CHUNK) {
    chunks.push([[], byNumber.slice(start, start + PR_QUERY_BRANCH_CHUNK)]);
  }

  for (const [branchChunk, numberChunk] of chunks) {
    const query = prQueryFor(owner, name, branchChunk, numberChunk);
    const res = await runGh(rootPath, ['api', 'graphql', '-f', `query=${query}`], runner);

    if (!res.ok) {
      continue;
    }

    prs.push(...parsePrListResponse(res.stdout));
  }

  return { ghReady: true, prs };
}

// Mirror of the official reviewPush used inside createPr: push the current
// branch, setting upstream on the first push. Detached HEAD returns ok without
// pushing (official simple-git status.current is null there).
export async function pushCurrentBranch(
  rootPath: string,
  runner: CommandRunner = defaultCommandRunner
): Promise<{ ok: boolean }> {
  const branch = await runGit(rootPath, ['rev-parse', '--abbrev-ref', 'HEAD'], runner);

  if (!branch.ok) {
    return { ok: false };
  }

  const current = branch.stdout.trim();
  const upstream = await runGit(
    rootPath,
    ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}'],
    runner
  );

  if (upstream.ok && upstream.stdout.trim()) {
    const pushed = await runGit(rootPath, ['push'], runner);
    return { ok: pushed.ok };
  }

  if (current && current !== 'HEAD') {
    const pushed = await runGit(rootPath, ['push', '-u', 'origin', current], runner);
    return { ok: pushed.ok };
  }

  return { ok: true };
}

export interface CreatePrOptions {
  title?: string;
  body?: string;
  draft?: boolean;
}

// Create a PR for the current branch (pushing first so gh has a remote ref).
// Empty title/body are supplied by `--fill` from the commits (gh gives
// explicit --title/--body precedence over autofilled content); `draft` maps to
// `--draft`. Fail-closed: any gh failure (missing binary, unauthenticated, no
// remote) returns a typed error instead of throwing to the renderer.
export async function reviewCreatePr(
  rootPath: string,
  options: CreatePrOptions = {},
  runner: CommandRunner = defaultCommandRunner
): Promise<CreatePrResult> {
  await pushCurrentBranch(rootPath, runner);

  const args = ['pr', 'create'];
  if (options.title) args.push('--title', options.title);
  if (options.body) args.push('--body', options.body);
  if (options.draft) args.push('--draft');
  // `--fill` only fills fields that were left empty, so with --title present
  // it acts as the body generator; with both empty this is the one-click flow.
  if (options.body === undefined) args.push('--fill');

  const created = await runGh(rootPath, args, runner);

  if (!created.ok) {
    return { ok: false, error: 'gh pr create failed (is gh installed and authenticated?)' };
  }

  const url = created.stdout.trim().split('\n').filter(Boolean).pop() || '';

  return { ok: true, url };
}
