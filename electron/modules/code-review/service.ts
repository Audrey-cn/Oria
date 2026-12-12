import { execFile } from 'child_process';
import { createHash, randomUUID } from 'crypto';
import { lstat, readFile, realpath } from 'fs/promises';
import { isAbsolute, relative, resolve } from 'path';
import { promisify } from 'util';
import { databaseService } from '../../services/database';
import { providerRegistryService } from '../provider-registry';
import { modelSettingsService } from '../model-settings';
import { loggerService } from '../logger';
import { pathsReferToSameLocation } from '../../shared/path-identity';
import { parseReviewFindings, buildReviewResult } from '@oria/agent-core';
import type { ReviewResult as CoreReviewResult } from '@oria/agent-core';
import type {
  StartReviewRequest,
  StartReviewResult,
  ReviewPreview,
  ReviewOutcome,
  ReviewSession,
  ReviewFinding,
  FindingStatus,
  ReviewScope,
} from './types';

const execFileAsync = promisify(execFile);
const log = loggerService.createModuleLogger('code-review');

const TRACKED_REVIEW_BUDGET = 9_500;
const UNTRACKED_REVIEW_BUDGET = 5_000;
const UNTRACKED_SAMPLE_BUDGET = 1_500;

/** What the reviewer model would receive for one scope (computed without sending). */
export interface ReviewMaterial {
  /** Text handed to the reviewer model. */
  text: string;
  /** Changed files represented in `text` (not necessarily fully). */
  files: string[];
  /** Files or line ranges left out of `text`. */
  omitted: string[];
  /** True when any part of the change was truncated or dropped. */
  partial: boolean;
}

/** Workspace resolution used to bind a review to its session/project (injectable for tests). */
export interface ReviewWorkspaceResolver {
  resolve(sessionId: string): Promise<{
    sessionId: string;
    projectId?: string;
    workspaceKind: 'project' | 'projectless';
    workspaceRoot?: string;
  }>;
}

export async function resolveCodeReviewModelRuntime(modelId?: string) {
  const settings = await modelSettingsService.get();
  const selectedModel = modelId || settings.modelName || 'gpt-4o-mini';
  const runtimeConfig = await modelSettingsService.getRuntimeConfig(
    settings.modelProvider || 'openai',
    selectedModel
  );
  return { selectedModel, runtimeConfig };
}

/** True when this call needs the confirm-preview gate. */
export function needsSnapshotGate(request: StartReviewRequest, scopeIsStaged: boolean): boolean {
  return scopeIsStaged || request.previewOnly === true || request.snapshotId !== undefined;
}

function isInsideRoot(rootPath: string, candidatePath: string): boolean {
  const relativePath = relative(rootPath, candidatePath);
  return relativePath === '' || (!relativePath.startsWith('..') && !isAbsolute(relativePath));
}

function collectDiffFilePaths(diffText: string): string[] {
  const paths: string[] = [];
  const re = /^diff --git a\/(.+?) b\/(.+)$/gm;
  let match: RegExpExecArray | null;
  while ((match = re.exec(diffText)) !== null) paths.push(match[2]);
  return paths;
}

/**
 * Uncommitted vs HEAD, including bounded untracked file samples (legacy
 * 'current-changes' interface, kept byte-for-byte compatible with
 * `collectCurrentChangesReviewPayload`).
 */
export async function collectCurrentChangesReviewMaterial(
  rootPath: string
): Promise<ReviewMaterial | null> {
  const root = await realpath(rootPath);
  const [{ stdout: trackedStdout }, { stdout: untrackedStdout }] = await Promise.all([
    execFileAsync('git', ['-C', root, 'diff', 'HEAD', '--no-color'], {
      timeout: 10_000,
      maxBuffer: 1024 * 1024,
      windowsHide: true,
      encoding: 'utf8',
    }),
    execFileAsync('git', ['-C', root, 'ls-files', '--others', '--exclude-standard', '-z'], {
      timeout: 10_000,
      maxBuffer: 1024 * 1024,
      windowsHide: true,
      encoding: 'utf8',
    }),
  ]);

  const entries: Array<{ path: string; bytes: number; sha256: string; sample: string }> = [];
  const paths = untrackedStdout
    .split('\0')
    .filter(Boolean)
    .sort((left, right) => Buffer.from(left).compare(Buffer.from(right)));
  for (const filePath of paths) {
    const candidate = resolve(root, filePath);
    if (!isInsideRoot(root, candidate)) continue;
    const stat = await lstat(candidate).catch(() => undefined);
    if (!stat?.isFile()) continue;
    const canonical = await realpath(candidate).catch(() => undefined);
    if (!canonical || !isInsideRoot(root, canonical)) continue;
    const bytes = await readFile(canonical);
    const binary = bytes.includes(0);
    entries.push({
      path: filePath,
      bytes: bytes.length,
      sha256: createHash('sha256').update(bytes).digest('hex'),
      sample: binary
        ? '[binary content omitted]'
        : bytes.toString('utf8').slice(0, UNTRACKED_SAMPLE_BUDGET),
    });
  }

  const tracked = trackedStdout.trim();
  const trackedPartial = tracked.length > TRACKED_REVIEW_BUDGET;
  const trackedSection = trackedPartial
    ? `${tracked.slice(0, TRACKED_REVIEW_BUDGET)}\n... [tracked diff truncated]`
    : tracked;
  const files = collectDiffFilePaths(tracked);
  const omitted: string[] = trackedPartial ? ['tracked diff (char-truncated)'] : [];
  if (entries.length === 0) {
    if (!trackedSection) return null;
    return { text: trackedSection, files, omitted, partial: trackedPartial };
  }

  const manifest = entries
    .map((entry) => `${entry.path}\0${entry.bytes}\0${entry.sha256}`)
    .join('\n');
  const manifestHash = createHash('sha256').update(manifest).digest('hex');
  let untrackedSection = `[untracked manifest-sha256=${manifestHash} count=${entries.length}]`;
  let included = 0;
  for (const entry of entries) {
    const block = `\n[untracked ${entry.path} bytes=${entry.bytes} sha256=${entry.sha256}]\n${entry.sample}`;
    if (untrackedSection.length + block.length > UNTRACKED_REVIEW_BUDGET - 120) break;
    if (
      Buffer.byteLength(entry.sample) < entry.bytes ||
      entry.sample === '[binary content omitted]'
    )
      omitted.push(entry.path + ' (sample only)');
    untrackedSection += block;
    files.push(entry.path);
    included += 1;
  }
  const omittedUntracked: string[] = [];
  if (included < entries.length) {
    untrackedSection += `\n[untracked omitted=${entries.length - included} manifest-sha256=${manifestHash}]`;
    for (const entry of entries.slice(included)) {
      omittedUntracked.push(`${entry.path} (untracked over budget)`);
    }
  }
  return {
    text: [trackedSection, untrackedSection].filter(Boolean).join('\n\n'),
    files,
    omitted: [...omitted, ...omittedUntracked],
    partial: omitted.length > 0 || omittedUntracked.length > 0,
  };
}

/** Legacy string-returning collector. */
export async function collectCurrentChangesReviewPayload(rootPath: string): Promise<string | null> {
  return (await collectCurrentChangesReviewMaterial(rootPath))?.text ?? null;
}

/**
 * Staged-only review material: exactly `git diff --cached` against HEAD.
 * Worktree edits that are not staged (e.g. A modified again after staging,
 * unstaged B, untracked C) never appear.
 */
export async function collectStagedReviewMaterial(
  rootPath: string,
  modelBudget = Number.POSITIVE_INFINITY
): Promise<ReviewMaterial | null> {
  const root = await realpath(rootPath);
  const run = async (args: string[], maxBuffer = 1024 * 1024) => {
    const { stdout } = await execFileAsync('git', ['-C', root, ...args], {
      timeout: 10_000,
      maxBuffer,
      windowsHide: true,
      encoding: 'utf8',
    });
    return stdout as string;
  };
  const [nameStatus, cachedDiff] = await Promise.all([
    run(['diff', '--cached', '--name-only', '-z', '--no-renames', '--no-color']),
    run(['diff', '--cached', '--no-renames', '--no-color'], 4 * 1024 * 1024),
  ]);
  const listedPaths = nameStatus.split('\0').filter(Boolean);
  if (listedPaths.length === 0 || !cachedDiff.trim()) return null;

  // Split the diff into per-file chunks at "diff --git" boundaries. Unlike the
  // legacy path we never char-truncate: whole files are omitted and reported.
  const chunks: Array<{ path: string; text: string }> = [];
  let currentPath: string | undefined;
  let currentLines: string[] = [];
  const flush = () => {
    if (currentPath !== undefined) {
      chunks.push({ path: currentPath, text: currentLines.join('\n') });
    }
  };
  for (const line of cachedDiff.split('\n')) {
    if (line.startsWith('diff --git ') || line.startsWith('diff --cc ')) {
      flush();
      currentPath = listedPaths[chunks.length];
      currentLines = [line];
    } else if (currentPath !== undefined) {
      currentLines.push(line);
    }
  }
  flush();

  const chunksByPath = new Map(chunks.map((chunk) => [chunk.path, chunk]));
  const budget = Number.isFinite(modelBudget) ? modelBudget : Number.POSITIVE_INFINITY;
  const omitted: string[] = [];
  const includedTexts: string[] = [];
  let length = 0;
  for (const filePath of listedPaths) {
    const chunk = chunksByPath.get(filePath);
    if (!chunk || chunk.text.includes('\nBinary files ')) {
      omitted.push(`${filePath} (binary or no textual diff)`);
      continue;
    }
    const next = length + (length ? 1 : 0) + chunk.text.length;
    if (next > budget) {
      omitted.push(`${filePath} (staged diff over budget)`);
      continue;
    }
    includedTexts.push(chunk.text);
    length = next;
  }

  return {
    text: includedTexts.join('\n'),
    files: listedPaths,
    omitted,
    partial: omitted.length > 0,
  };
}

/** List staged paths, for the "review the N staged files" button count. */
export async function listStagedReviewFiles(rootPath: string): Promise<string[]> {
  const root = await realpath(rootPath);
  const { stdout } = await execFileAsync(
    'git',
    ['-C', root, 'diff', '--cached', '--name-only', '--no-renames', '-z'],
    { timeout: 10_000, maxBuffer: 1024 * 1024, windowsHide: true, encoding: 'utf8' }
  );
  return (stdout as string).split('\0').filter(Boolean);
}

/** Fingerprint of the exact content that would be sent; stale sends are rejected. */
export function snapshotIdForMaterial(
  material: ReviewMaterial,
  scope: ReviewScope,
  recipient = '',
  root = ''
): string {
  return createHash('sha256')
    .update(JSON.stringify({ scope, recipient, root, ...material }))
    .digest('hex');
}

/** Human-readable model target returned to the caller (shown before sending). */
export function formatReviewRecipient(modelId: string | undefined, runtimeConfig: unknown): string {
  const providerId = (runtimeConfig as { providerId?: string } | undefined)?.providerId;
  const model = modelId || 'default';
  return providerId ? `${model} (${providerId})` : model;
}

const REVIEW_SYSTEM_PROMPT = `You are a code reviewer. Given a git diff or file content, identify issues across these dimensions:

- 🔒 Security: injections, hardcoded secrets, missing auth, XSS, SQL injection
- ⚡ Performance: N+1 queries, loop inefficiencies, unnecessary allocations
- 🧹 Style: naming conventions, magic numbers, overly complex functions, code duplication
- 🏗️ Architecture: circular dependencies, module boundary violations, god classes
- 📝 Maintainability: high cyclomatic complexity, deep nesting, missing error handling

For each issue, output a JSON object with these fields (one per line):
{"severity":"critical|warning|suggestion","confidence":"high|medium|low","checker":"security|performance|style|architecture|maintainability","title":"short title","description":"detailed explanation","suggestion":"fix suggestion","filePath":"relative/path","lineStart":42,"lineEnd":45}

"confidence" = how sure you are the issue is real (not a false positive); be honest and use "low" when unsure.

If no issues found, output only: {"ok":true,"message":"No issues found."}`;

class CodeReviewService {
  private workspaceResolver: ReviewWorkspaceResolver | undefined;

  /** @internal tests inject a resolver to avoid the persisted-database authority. */
  setWorkspaceResolverForTests(resolver: ReviewWorkspaceResolver | undefined): void {
    this.workspaceResolver = resolver;
  }

  private getWorkspaceResolver(): ReviewWorkspaceResolver {
    return (
      this.workspaceResolver ?? {
        resolve: async (sessionId: string) => {
          const { getDefaultSessionWorkspaceAuthority } =
            await import('../workspace-authority/default');
          return getDefaultSessionWorkspaceAuthority().resolve(sessionId);
        },
      }
    );
  }

  /**
   * Confirmation gate shared by staged review and, opt-in, current-changes:
   * - no previewOnly/snapshotId → legacy immediate send (unchanged callers);
   * - previewOnly → resolve with session, project and actual recipient, no model call;
   * - snapshotId → recompute and reject if staged content changed since preview.
   */
  private async authorizeAndCollect(
    request: StartReviewRequest,
    usesSnapshotGate: boolean
  ): Promise<
    { ok: true; material: ReviewMaterial; recipient: string } | { ok: false; error: string }
  > {
    if (!request.workspaceSessionId) {
      return { ok: false, error: 'workspaceSessionId is required for this review scope.' };
    }
    const resolved = await this.getWorkspaceResolver().resolve(request.workspaceSessionId);
    if (resolved.workspaceKind !== 'project' || !resolved.workspaceRoot) {
      return { ok: false, error: 'Review requires a project workspace session.' };
    }
    const requestRoot = await realpath(request.rootPath);
    const sessionRoot = await realpath(resolved.workspaceRoot);
    if (!pathsReferToSameLocation(requestRoot, sessionRoot)) {
      return { ok: false, error: 'Review root does not belong to the workspace session.' };
    }
    let projectRootOk = true;
    try {
      const project = resolved.projectId
        ? (await databaseService.getAllProjects()).find((row) => row.id === resolved.projectId)
        : undefined;
      const projectRoot = project?.root_path ? await realpath(project.root_path) : undefined;
      projectRootOk = Boolean(projectRoot && pathsReferToSameLocation(requestRoot, projectRoot));
    } catch {
      projectRootOk = false;
    }
    if (!projectRootOk) {
      return { ok: false, error: 'Workspace session does not match the review project.' };
    }

    const material = usesSnapshotGate
      ? await collectStagedReviewMaterial(requestRoot, TRACKED_REVIEW_BUDGET)
      : request.scope === 'current-changes'
        ? await collectCurrentChangesReviewMaterial(requestRoot)
        : await this.collectiveMaterial(requestRoot, request.scope, request.baseRef);
    if (!material) return { ok: false, error: 'No changes to review.' };

    const { selectedModel, runtimeConfig } = await resolveCodeReviewModelRuntime(request.modelId);
    const recipient = formatReviewRecipient(selectedModel, runtimeConfig);

    if (request.snapshotId !== undefined) {
      const current = snapshotIdForMaterial(material, request.scope, recipient, request.rootPath);
      if (current !== request.snapshotId) {
        return {
          ok: false,
          error: 'The staged changes changed since the preview. Preview again before sending.',
        };
      }
    }
    return { ok: true, material, recipient };
  }

  private async collectiveMaterial(
    rootPath: string,
    scope: ReviewScope,
    baseRef?: string
  ): Promise<ReviewMaterial | null> {
    const text = await this.collectDiff(rootPath, scope, baseRef);
    if (text === null) return null;
    return {
      text,
      files: collectDiffFilePaths(text),
      omitted: text.includes('[tracked diff truncated]') ? ['tracked diff (char-truncated)'] : [],
      partial: text.includes('[tracked diff truncated]'),
    };
  }

  async startReview(request: StartReviewRequest): Promise<StartReviewResult> {
    try {
      const usesSnapshotGate = request.scope === 'staged';
      if (needsSnapshotGate(request, usesSnapshotGate)) {
        const gated = await this.authorizeAndCollect(request, usesSnapshotGate);
        if (!gated.ok) return { ok: false, error: gated.error };
        const preview: ReviewPreview = {
          snapshotId: snapshotIdForMaterial(
            gated.material,
            request.scope,
            gated.recipient,
            request.rootPath
          ),
          files: gated.material.files,
          omitted: gated.material.omitted,
          recipient: gated.recipient,
          partial: gated.material.partial,
        };
        if (request.previewOnly) {
          return { ok: true, preview };
        }
        return this.sendReview(request, gated.material, preview);
      }

      const diff = await this.collectDiff(request.rootPath, request.scope, request.baseRef);
      if (diff === null) {
        return { ok: false, error: 'No changes to review.' };
      }
      const { selectedModel, runtimeConfig } = await resolveCodeReviewModelRuntime(request.modelId);
      const preview: ReviewPreview = {
        snapshotId: snapshotIdForMaterial(
          { text: diff, files: collectDiffFilePaths(diff), omitted: [], partial: false },
          request.scope
        ),
        files: collectDiffFilePaths(diff).concat(
          diff.includes('diff --git') ? [] : ['(untracked files included as samples)']
        ),
        omitted: diff.includes('[tracked diff truncated]') ? ['tracked diff (char-truncated)'] : [],
        recipient: formatReviewRecipient(selectedModel, runtimeConfig),
        partial: diff.includes('[tracked diff truncated]') || diff.includes('omitted='),
      };
      return this.sendReview(
        request,
        { text: diff, files: preview.files, omitted: preview.omitted, partial: preview.partial },
        preview
      );
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  }

  private async sendReview(
    request: StartReviewRequest,
    material: ReviewMaterial,
    preview: ReviewPreview
  ): Promise<StartReviewResult> {
    if (!material.text.trim())
      return { ok: false, error: 'No reviewable changes fit in this review.' };
    const runtime = await resolveCodeReviewModelRuntime(request.modelId);
    const { selectedModel } = runtime;
    if (formatReviewRecipient(selectedModel, runtime.runtimeConfig) !== preview.recipient) {
      return { ok: false, error: 'The recipient changed. Preview the review again.' };
    }
    const session: ReviewSession = {
      id: `review-${Date.now()}-${randomUUID().slice(0, 6)}`,
      title: request.sessionTitle || `Review ${new Date().toLocaleDateString()}`,
      scopeDescription: this.scopeLabel(request.scope),
      modelId: selectedModel,
      status: 'running',
      totalFindings: 0,
      fixedFindings: 0,
      createdAt: new Date().toISOString(),
    };

    await databaseService.createReviewSession(session);

    const { findings, outcome, problems } = await this.runReview(
      { text: material.text, partial: material.partial, omitted: material.omitted },
      runtime
    );

    // Cleanup old sessions (keep max 20)
    this.cleanupOldSessions(20).catch((error) => {
      log.warn('Code review session cleanup failed', { error: error?.message });
    });

    for (const finding of findings) {
      await databaseService.addReviewFinding({
        ...finding,
        sessionId: session.id,
      });
    }

    session.status = 'completed';
    session.totalFindings = findings.length;
    await databaseService.updateReviewSession(session);

    return {
      ok: true,
      session,
      preview,
      outcome,
      model: selectedModel,
      problems,
    };
  }

  async listSessions(): Promise<ReviewSession[]> {
    const rows = await databaseService.listReviewSessions();
    return rows.map((r) => ({
      id: r.id,
      title: r.title ?? undefined,
      scopeDescription: r.scopeDescription ?? undefined,
      modelId: r.modelId ?? undefined,
      status: r.status as ReviewSession['status'],
      totalFindings: r.totalFindings,
      fixedFindings: r.fixedFindings,
      createdAt: r.createdAt,
      completedAt: r.completedAt ?? undefined,
    }));
  }

  async getFindings(sessionId: string): Promise<ReviewFinding[]> {
    const rows = await databaseService.getReviewFindings(sessionId);
    return rows.map((r) => ({
      id: r.id,
      sessionId: r.sessionId,
      filePath: r.filePath,
      lineStart: r.lineStart ?? undefined,
      lineEnd: r.lineEnd ?? undefined,
      severity: r.severity as ReviewFinding['severity'],
      checker: r.checker as ReviewFinding['checker'],
      title: r.title,
      description: r.description,
      suggestion: r.suggestion ?? undefined,
      confidence: (r.confidence ?? undefined) as ReviewFinding['confidence'],
      status: r.status as ReviewFinding['status'],
      fixedAt: r.fixedAt ?? undefined,
    }));
  }

  async updateFindingStatus(findingId: string, status: FindingStatus): Promise<void> {
    await databaseService.updateFindingStatus(findingId, status);
  }

  private async collectDiff(
    rootPath: string,
    scope: StartReviewRequest['scope'],
    baseRef?: string
  ): Promise<string | null> {
    try {
      const run = async (args: string[], timeout: number, maxBuffer: number) => {
        const { stdout } = await execFileAsync('git', ['-C', rootPath, ...args, '--no-color'], {
          timeout,
          maxBuffer,
          windowsHide: true,
        });
        return stdout.trim() || null;
      };

      if (scope === 'current-changes') {
        return collectCurrentChangesReviewPayload(rootPath);
      }
      if (scope === 'staged') {
        // Safety net for callers that bypass the snapshot gate.
        return (await collectStagedReviewMaterial(rootPath))?.text ?? null;
      }
      if (scope === 'branch') {
        // Diff the merge-base of the base branch and HEAD (this branch's changes).
        const base = (baseRef || 'main').trim();
        return run(['diff', `${base}...HEAD`], 20000, 4 * 1024 * 1024);
      }
      if (scope === 'commit') {
        const sha = (baseRef || 'HEAD').trim();
        return run(['show', sha], 20000, 4 * 1024 * 1024);
      }

      const dateFlag = scope === 'last-7-days' ? '7.days.ago' : '30.days.ago';
      return run(['diff', `--since=${dateFlag}`], 30000, 4 * 1024 * 1024);
    } catch (error) {
      // Throw so the caller can distinguish "not a git repo" from "no changes"
      const msg = error instanceof Error ? error.message : String(error);
      throw new Error(`Unable to access git repository: ${msg}`);
    }
  }

  /**
   * Agent-facing review: collect the diff for `scope` and return findings in the
   * owned agent-core contract (ranked + summarized). Reuses the same diff
   * collection and reviewer model call as the UI path, but does NOT persist —
   * the agent consumes the result inline. Returns an empty result when there is
   * nothing to review.
   */
  async reviewDiffForAgent(opts: {
    rootPath: string;
    scope: ReviewScope;
    baseRef?: string;
    modelId?: string;
  }): Promise<CoreReviewResult> {
    const diff = await this.collectDiff(opts.rootPath, opts.scope, opts.baseRef);
    if (diff === null) {
      return { findings: [], summary: 'No changes to review.' };
    }
    const content = await this.callReviewModel(diff, opts.modelId);
    return buildReviewResult(parseReviewFindings(content));
  }

  private async runReview(
    material: { text: string; partial: boolean; omitted: string[] },
    runtime: Awaited<ReturnType<typeof resolveCodeReviewModelRuntime>>
  ): Promise<{
    findings: Array<Omit<ReviewFinding, 'sessionId'>>;
    outcome: ReviewOutcome;
    problems: Array<Omit<ReviewFinding, 'sessionId'>>;
  }> {
    const content = await this.callReviewModel(material.text, runtime.selectedModel, runtime);
    if (!content) {
      if (material.partial) {
        return {
          findings: [],
          outcome: 'partial',
          problems: [
            this.unparsedProblem('The reviewer returned no output for a partial payload.'),
          ],
        };
      }
      return {
        findings: [],
        outcome: 'unparsed',
        problems: [this.unparsedProblem('The reviewer returned no output.')],
      };
    }
    // Only an explicit "no issues" sentinel may count as zero findings.
    let clean = false;
    try {
      const parsed = JSON.parse(content);
      clean = parsed?.ok === true && !parsed.findings?.length;
    } catch {
      /* Otherwise parse individual findings below. */
    }
    if (clean) {
      return {
        findings: [],
        outcome: material.partial ? 'partial' : 'no-issues',
        problems: [],
      };
    }
    const { findings, malformed } = this.parseFindingsWithDiagnostics(content);
    if (malformed && findings.length === 0) {
      return {
        findings: [],
        outcome: material.partial ? 'partial' : 'unparsed',
        problems: [
          this.unparsedProblem(
            'The reviewer output could not be read as findings; this is not a clean result.'
          ),
        ],
      };
    }
    return {
      findings,
      outcome: material.partial ? 'partial' : findings.length > 0 ? 'findings' : 'unparsed',
      problems: material.partial
        ? [
            {
              ...this.unparsedProblem(
                `Only part of the changes were reviewed; omitted: ${material.omitted.join(', ') || 'some content'}`
              ),
              title: 'Only part of the changes were reviewed',
            },
          ]
        : [],
    };
  }

  private unparsedProblem(detail: string): Omit<ReviewFinding, 'sessionId'> {
    return {
      id: `problem-${Date.now()}-${randomUUID().slice(0, 4)}`,
      filePath: '',
      severity: 'warning',
      checker: 'maintainability',
      title: 'Review result could not be interpreted',
      description: detail,
      status: 'open',
    };
  }

  /** Run the reviewer model over a diff and return its raw text output. */
  private async callReviewModel(
    diff: string,
    modelId?: string,
    runtime?: Awaited<ReturnType<typeof resolveCodeReviewModelRuntime>>
  ): Promise<string> {
    const truncated = diff.length > 16000 ? diff.slice(0, 16000) + '\n... (truncated)' : diff;

    const { selectedModel, runtimeConfig } =
      runtime ?? (await resolveCodeReviewModelRuntime(modelId));
    const result = await providerRegistryService.chatCompletionWithProvider(
      runtimeConfig.providerId,
      runtimeConfig,
      {
        model: selectedModel,
        messages: [
          { role: 'system', content: REVIEW_SYSTEM_PROMPT },
          { role: 'user', content: `Review this diff:\n\n${truncated}` },
        ],
        temperature: runtimeConfig.temperature,
        maxTokens:
          runtimeConfig.maxTokens === undefined ? 2000 : Math.min(runtimeConfig.maxTokens, 2000),
      }
    );

    return result?.content?.trim() ?? '';
  }

  private parseFindings(content: string): Array<Omit<ReviewFinding, 'sessionId'>> {
    return this.parseFindingsWithDiagnostics(content).findings;
  }

  private parseFindingsWithDiagnostics(content: string): {
    findings: Array<Omit<ReviewFinding, 'sessionId'>>;
    malformed: boolean;
  } {
    const findings: Array<Omit<ReviewFinding, 'sessionId'>> = [];
    let malformed = false;

    // Handle markdown code fences: extract JSON from ```json ... ``` blocks
    const codeFenceMatch = content.match(/```(?:json)?\s*([\s\S]*?)```/);
    const jsonContent = codeFenceMatch ? codeFenceMatch[1].trim() : content;

    for (const line of jsonContent.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed.startsWith('{')) continue;
      try {
        const parsed = JSON.parse(trimmed) as Record<string, unknown>;
        if (parsed.ok === true) continue;
        if (parsed.filePath && parsed.title && parsed.severity) {
          findings.push({
            id: `finding-${Date.now()}-${findings.length}-${randomUUID().slice(0, 4)}`,
            filePath: String(parsed.filePath),
            lineStart: parsed.lineStart !== undefined ? Number(parsed.lineStart) : undefined,
            lineEnd: parsed.lineEnd !== undefined ? Number(parsed.lineEnd) : undefined,
            severity: parsed.severity as ReviewFinding['severity'],
            checker: (parsed.checker as ReviewFinding['checker']) || 'style',
            title: String(parsed.title),
            description: String(parsed.description || ''),
            suggestion: parsed.suggestion ? String(parsed.suggestion) : undefined,
            confidence:
              parsed.confidence === 'high' ||
              parsed.confidence === 'medium' ||
              parsed.confidence === 'low'
                ? parsed.confidence
                : undefined,
            status: 'open',
          });
        } else {
          malformed = true;
        }
      } catch {
        malformed = true;
      }
    }

    // Non-empty output without any finding object is unparsed, never zero issues.
    return {
      findings,
      malformed: malformed || (findings.length === 0 && content.trim().length > 0),
    };
  }

  async cleanupOldSessions(maxSessions = 20): Promise<void> {
    const sessions = await databaseService.listReviewSessionsInternal(maxSessions + 5);
    if (sessions.length <= maxSessions) return;
    // Delete oldest sessions beyond the limit
    const toDelete = sessions.slice(maxSessions);
    for (const session of toDelete) {
      try {
        await databaseService.deleteReviewSession(session.id);
      } catch {
        /* skip */
      }
    }
  }

  private scopeLabel(scope: StartReviewRequest['scope']): string {
    switch (scope) {
      case 'current-changes':
        return 'Current uncommitted changes';
      case 'staged':
        return 'Staged changes';
      case 'last-7-days':
        return 'Changes in the last 7 days';
      case 'last-30-days':
        return 'Changes in the last 30 days';
      case 'all':
        return 'All changes';
      case 'branch':
        return 'Changes vs base branch';
      case 'commit':
        return 'A specific commit';
    }
  }
}

export const codeReviewService = new CodeReviewService();
