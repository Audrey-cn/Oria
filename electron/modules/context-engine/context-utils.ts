import { workspaceDotfileRelativePath } from '../../shared/workspace-dotfiles';
import { execFile } from 'child_process';
import * as fs from 'fs/promises';
import {
  describeAttachmentForText,
  formatBytes,
  inspectAttachment,
  type AttachmentRef,
  type AttachmentStore,
} from '@oria/agent-core';
import { Tiktoken } from 'js-tiktoken/lite';
import o200kBase from 'js-tiktoken/ranks/o200k_base';
import * as path from 'path';
import { promisify } from 'util';
import type {
  ContextBudgetBucket,
  ContextBudgetPressure,
  ContextBudgetReport,
  ContextCompactionResult,
  ContextControlState,
  ContextItem,
  ContextItemKind,
  ContextItemTarget,
  ContextProject,
  RecordToolDigestRequest,
} from './types';
import type { ContextSummaryDB } from '../../services/database';
import {
  BUDGET_BUCKETS,
  CONTEXT_COMPACT_THRESHOLD,
  CONTEXT_WARNING_THRESHOLD,
  LOCKED_CONTEXT_ITEM_KINDS,
  MAX_ATTACHMENT_METADATA_BYTES,
  MAX_CONTEXT_FILE_CHARS,
  MAX_EXPLICIT_FILE_ITEMS,
  MAX_RG_SNIPPETS,
  MAX_TEXT_FILE_BYTES,
  MAX_TOOL_INPUT_CHARS,
  MAX_TOOL_RAW_CHARS,
  RECENT_MESSAGE_LIMIT,
} from './constants';

const execFileAsync = promisify(execFile);
const ATTACHMENT_STORE_ID_PATTERN = /^sha256:[a-f0-9]{64}$/;

let _encoder: Tiktoken | null = null;
function getEncoder() {
  if (!_encoder) {
    _encoder = new Tiktoken(o200kBase);
  }
  return _encoder;
}

interface DatabaseMessageLike {
  id?: string;
  role: 'user' | 'assistant';
  content: string;
  timestamp?: string;
}

function normalizeWhitespace(value: string): string {
  return value
    .replace(/\r\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function estimateContextTokens(value: string): number {
  const normalized = normalizeWhitespace(value);
  if (!normalized) return 0;
  try {
    const encoder = getEncoder();
    return Math.max(1, encoder.encode(normalized).length);
    // Encoder failure falls back to a character heuristic.
  } catch {
    return Math.max(1, Math.ceil(normalized.length / 4));
  }
}

export function trimToEstimatedTokens(
  value: string,
  maxTokens: number
): { content: string; truncated: boolean } {
  const normalized = normalizeWhitespace(value);
  if (!normalized) return { content: '', truncated: false };
  const estimatedTokens = estimateContextTokens(normalized);
  if (estimatedTokens <= maxTokens) {
    return { content: normalized, truncated: false };
  }
  const maxChars = Math.max(200, maxTokens * 3);
  if (normalized.length <= maxChars) {
    return { content: normalized, truncated: false };
  }
  return {
    content: `${normalized.slice(0, maxChars - 120).trimEnd()}\n\n[Context item truncated to fit budget.]`,
    truncated: true,
  };
}

export function createContextItem(params: {
  id: string;
  kind: ContextItemKind;
  title: string;
  content: string;
  source?: string;
  target?: ContextItemTarget;
  priority: number;
  maxTokens: number;
}): ContextItem | undefined {
  const trimmed = trimToEstimatedTokens(params.content, params.maxTokens);
  if (!trimmed.content) return undefined;

  return {
    id: params.id,
    kind: params.kind,
    title: params.title,
    content: trimmed.content,
    source: params.source,
    target: params.target,
    priority: params.priority,
    estimatedTokens: estimateContextTokens(trimmed.content),
    truncated: trimmed.truncated,
  };
}

export function isSameCurrentUserMessage(
  message: DatabaseMessageLike,
  userMessage: string
): boolean {
  return (
    message.role === 'user' &&
    normalizeWhitespace(message.content) === normalizeWhitespace(userMessage)
  );
}

export function safeResolveInside(rootPath: string, relativePath: string): string | undefined {
  const root = path.resolve(rootPath);
  const target = path.resolve(root, relativePath);
  const relative = path.relative(root, target);
  if (relative.startsWith('..') || path.isAbsolute(relative)) return undefined;
  return target;
}

export async function readTextFileIfExists(
  filePath: string,
  maxChars: number
): Promise<string | undefined> {
  try {
    const stat = await fs.stat(filePath);
    if (!stat.isFile()) return undefined;
    if (stat.size > MAX_TEXT_FILE_BYTES) return undefined;
    const content = await fs.readFile(filePath, 'utf8');
    return content.slice(0, maxChars);
    // Unreadable text file is treated as absent context.
  } catch {
    return undefined;
  }
}

export async function readAttachmentContextIfExists(
  filePath: string,
  maxChars: number
): Promise<string | undefined> {
  try {
    const stat = await fs.stat(filePath);
    if (!stat.isFile()) return undefined;
    if (stat.size > MAX_ATTACHMENT_METADATA_BYTES) {
      return `[attachment unavailable: ${path.basename(filePath)}, ${formatBytes(
        stat.size
      )} exceeds the local context metadata limit]`;
    }

    const bytes = await fs.readFile(filePath);
    const meta = inspectAttachment(bytes);
    if (meta.kind === 'text') {
      return bytes.toString('utf8').slice(0, maxChars);
    }

    const ref: AttachmentRef = {
      id: `path:${path.basename(filePath)}`,
      filename: path.basename(filePath),
      meta,
    };
    return describeAttachmentForText(ref);
    // Unreadable attachment is treated as absent context.
  } catch {
    return undefined;
  }
}

export function isAttachmentStoreId(value: string): boolean {
  return ATTACHMENT_STORE_ID_PATTERN.test(value);
}

export async function readStoredAttachmentContextIfExists(
  store: AttachmentStore,
  id: string,
  maxChars: number
): Promise<{ ref: AttachmentRef; content: string } | undefined> {
  if (!isAttachmentStoreId(id)) return undefined;
  const ref = await store.get(id);
  if (!ref) return undefined;
  const bytes = await store.getBytes(id);
  if (!bytes) {
    return {
      ref,
      content: `[attachment unavailable: ${ref.filename ?? id}, stored object missing]`,
    };
  }
  if (ref.meta.kind !== 'text') {
    return { ref, content: describeAttachmentForText(ref) };
  }

  return { ref, content: Buffer.from(bytes).toString('utf8').slice(0, maxChars) };
}

export async function collectWorkspaceRuleFiles(
  project: ContextProject
): Promise<Array<{ source: string; content: string }>> {
  const relativeDir = workspaceDotfileRelativePath(project.rootPath, 'rules');
  const rulesDir = safeResolveInside(project.rootPath, relativeDir);
  if (!rulesDir) return [];

  try {
    const entries = await fs.readdir(rulesDir, { withFileTypes: true });
    const markdownFiles = entries
      .filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith('.md'))
      .slice(0, 8);

    const files = await Promise.all(
      markdownFiles.map(async (entry) => {
        const fullPath = safeResolveInside(project.rootPath, path.join(relativeDir, entry.name));
        if (!fullPath) return undefined;
        const content = await readTextFileIfExists(fullPath, MAX_CONTEXT_FILE_CHARS);
        if (!content) return undefined;
        return { source: path.relative(project.rootPath, fullPath), content };
      })
    );

    return files.filter((item): item is { source: string; content: string } => Boolean(item));
    // Batch file read failure returns an empty context list.
  } catch {
    return [];
  }
}

export function buildBudget(items: ContextItem[], budgetTokens: number): ContextBudgetReport {
  const byKind: Partial<Record<ContextItemKind, number>> = {};
  for (const item of items) {
    byKind[item.kind] = (byKind[item.kind] ?? 0) + item.estimatedTokens;
  }

  const estimatedTokens = items.reduce((total, item) => total + item.estimatedTokens, 0);
  const usageRatio = budgetTokens > 0 ? estimatedTokens / budgetTokens : 0;
  const pressure =
    usageRatio >= 1
      ? 'over-limit'
      : usageRatio >= CONTEXT_COMPACT_THRESHOLD
        ? 'critical'
        : usageRatio >= CONTEXT_WARNING_THRESHOLD
          ? 'warning'
          : 'normal';
  const bucketForKind = (kind: ContextItemKind): ContextBudgetBucket => {
    if (kind === 'system') return 'systemRules';
    if (kind === 'project' || kind === 'project-instruction' || kind === 'memory')
      return 'projectInstructions';
    if (kind === 'history' || kind === 'active-request') return 'recentMessages';
    if (kind === 'compact-summary') return 'compactSummaries';
    if (kind === 'attachment' || kind === 'tool-digest' || kind === 'repo-map')
      return 'filesAndTools';
    return 'reserved';
  };
  const usedByBucket = items.reduce(
    (acc, item) => {
      const bucket = bucketForKind(item.kind);
      acc[bucket] = (acc[bucket] ?? 0) + item.estimatedTokens;
      return acc;
    },
    {} as Partial<Record<ContextBudgetBucket, number>>
  );
  const byBucket = Object.fromEntries(
    Object.entries(BUDGET_BUCKETS).map(([bucket, config]) => {
      const usedTokens = usedByBucket[bucket as ContextBudgetBucket] ?? 0;
      const bucketBudget = Math.max(1, Math.round(budgetTokens * config.ratio));
      return [
        bucket,
        {
          label: config.label,
          budgetTokens: bucketBudget,
          usedTokens,
          ratio: usedTokens / bucketBudget,
          overBudget: usedTokens > bucketBudget,
        },
      ];
    })
  ) as ContextBudgetReport['byBucket'];

  return {
    budgetTokens,
    estimatedTokens,
    remainingTokens: Math.max(0, budgetTokens - estimatedTokens),
    usageRatio,
    warningThreshold: CONTEXT_WARNING_THRESHOLD,
    compactThreshold: CONTEXT_COMPACT_THRESHOLD,
    pressure,
    itemCount: items.length,
    truncatedItemCount: items.filter((item) => item.truncated).length,
    byKind,
    byBucket,
  };
}

export interface AutoCompactionPlan {
  reason: 'warning-threshold' | 'force-threshold';
  strategy: 'extractive' | 'hybrid';
  keepRecentMessages: number;
}

/**
 * Single source of truth for the auto-compaction decision.
 *
 * Thresholds (shared with `buildBudget`'s pressure mapping):
 *   - `normal`   (< 70%)          → no compaction.
 *   - `warning`  (>= 70%, < 85%)  → cheap extractive pass, keep the full recent window.
 *   - `critical` / `over-limit` (>= 85%) → LLM-assisted (hybrid) pass, keep half the recent
 *      window so the force pass actually frees budget. Hybrid falls back to extractive
 *      automatically inside `compactSession` when no model/key is available.
 *
 * Returns `null` when no compaction should run.
 */
export function decideAutoCompaction(pressure: ContextBudgetPressure): AutoCompactionPlan | null {
  if (pressure === 'warning') {
    return {
      reason: 'warning-threshold',
      strategy: 'extractive',
      keepRecentMessages: RECENT_MESSAGE_LIMIT,
    };
  }
  if (pressure === 'critical' || pressure === 'over-limit') {
    return {
      reason: 'force-threshold',
      strategy: 'hybrid',
      keepRecentMessages: Math.max(4, Math.floor(RECENT_MESSAGE_LIMIT / 2)),
    };
  }
  return null;
}

export function summarizeBudget(budget: ContextBudgetReport): string {
  const parts = Object.entries(budget.byKind)
    .filter(([, tokens]) => tokens && tokens > 0)
    .map(([kind, tokens]) => `${kind}:${tokens}`)
    .join(', ');
  const suffix = budget.truncatedItemCount > 0 ? `, ${budget.truncatedItemCount} truncated` : '';
  return `Loaded ${budget.itemCount} context item(s), ~${budget.estimatedTokens}/${budget.budgetTokens} tokens${suffix}${parts ? ` (${parts})` : ''}.`;
}

export function isLockedContextItem(item: ContextItem): boolean {
  return LOCKED_CONTEXT_ITEM_KINDS.has(item.kind);
}

export function applyContextControls(
  items: ContextItem[],
  controls?: ContextControlState
): ContextItem[] {
  const excludedIds = new Set(controls?.excludedItemIds ?? []);
  const pinnedIds = new Set(controls?.pinnedItemIds ?? []);

  return items.flatMap((item) => {
    const locked = isLockedContextItem(item);
    const requestedExclude = excludedIds.has(item.id);
    const pinned = pinnedIds.has(item.id);

    if (requestedExclude && !locked) {
      return [];
    }

    if (!locked && !pinned && !requestedExclude) {
      return [item];
    }

    const reason =
      locked && requestedExclude ? 'locked-system-item' : pinned ? 'user-pinned' : undefined;

    return [
      {
        ...item,
        priority: pinned && !locked ? Math.min(98, item.priority + 12) : item.priority,
        control: {
          pinned,
          locked,
          ...(reason ? { reason } : {}),
        },
      },
    ];
  });
}

export function toOneLine(value: string, maxLength: number): string {
  const compacted = normalizeWhitespace(value).replace(/\n/g, ' ');
  if (compacted.length <= maxLength) return compacted;
  return `${compacted.slice(0, maxLength - 3).trimEnd()}...`;
}

export function uniqueValues(values: string[], limit: number): string[] {
  return Array.from(new Set(values.filter(Boolean))).slice(0, limit);
}

export function extractInterestingLines(
  messages: DatabaseMessageLike[],
  pattern: RegExp,
  limit: number
): string[] {
  const lines: string[] = [];
  for (const message of messages) {
    const candidates = message.content
      .split(/\n+/)
      .map((line) => line.trim())
      .filter(Boolean);
    for (const line of candidates) {
      if (pattern.test(line)) {
        lines.push(toOneLine(line, 180));
      }
      if (lines.length >= limit) return uniqueValues(lines, limit);
    }
  }
  return uniqueValues(lines, limit);
}

export function extractFileRefs(messages: DatabaseMessageLike[]): string[] {
  const refs: string[] = [];
  const pattern =
    /(?:[\w.-]+[\\/])+[\w .-]+\.(?:ts|tsx|js|jsx|mjs|cjs|json|md|css|scss|html|yml|yaml|toml|sql|ps1|bat|sh)/gi;
  for (const message of messages) {
    refs.push(...(message.content.match(pattern) ?? []).map((ref) => ref.trim()));
  }
  return uniqueValues(refs, 16);
}

export function extractExplicitFileRefsFromText(value: string): string[] {
  const pattern =
    /(?:[\w.-]+[\\/])+[\w .-]+\.(?:ts|tsx|js|jsx|mjs|cjs|json|md|css|scss|html|yml|yaml|toml|sql|ps1|bat|sh)/gi;
  return uniqueValues(
    (value.match(pattern) ?? []).map((ref) => ref.trim()),
    MAX_EXPLICIT_FILE_ITEMS
  );
}

export function uniqueFilePaths(values: string[], limit: number): string[] {
  return uniqueValues(values.map((value) => value.trim()).filter(Boolean), limit);
}

export function resolveContextFilePath(
  project: ContextProject | undefined,
  filePath: string
): { fullPath: string; relativePath?: string } | undefined {
  const isAbsolute = path.isAbsolute(filePath);
  if (isAbsolute) {
    const fullPath = path.resolve(filePath);
    const relativePath = project ? path.relative(project.rootPath, fullPath) : undefined;
    return {
      fullPath,
      relativePath:
        relativePath && !relativePath.startsWith('..') && !path.isAbsolute(relativePath)
          ? relativePath.replaceAll('\\', '/')
          : undefined,
    };
  }

  if (!project) return undefined;
  const logicalPath = filePath.replaceAll('\\', '/');
  const fullPath = safeResolveInside(project.rootPath, logicalPath);
  if (!fullPath) return undefined;
  return { fullPath, relativePath: logicalPath };
}

export function extractQuotedSearchPatterns(value: string): string[] {
  const patterns: string[] = [];
  const regexp = /[`"""']([^`""']{3,80})[`""']/g;
  let match: RegExpExecArray | null;
  while ((match = regexp.exec(value)) !== null) {
    const pattern = match[1]?.trim();
    if (pattern && !/[\\/]/.test(pattern)) patterns.push(pattern);
  }
  return uniqueValues(patterns, MAX_RG_SNIPPETS);
}

export async function searchProjectSnippet(
  rootPath: string,
  pattern: string
): Promise<string | undefined> {
  try {
    const { stdout } = await execFileAsync(
      'rg',
      [
        '--fixed-strings',
        '--line-number',
        '--no-heading',
        '--color',
        'never',
        '--max-count',
        '6',
        '--max-filesize',
        '256K',
        '--glob',
        '!node_modules/**',
        '--glob',
        '!dist/**',
        '--glob',
        '!build/**',
        pattern,
        rootPath,
      ],
      {
        timeout: 3500,
        maxBuffer: 64 * 1024,
        windowsHide: true,
      }
    );
    return stdout.trim();
    // External command failure returns no output.
  } catch {
    return undefined;
  }
}

export function stableSummaryId(sessionId: string, startId: string, endId: string): string {
  const raw = `ctxsum:${sessionId}:${startId}:${endId}`;
  return raw.replace(/[^a-zA-Z0-9:_-]/g, '_').slice(0, 240);
}

export function formatJsonList(values: string[]): string | undefined {
  return values.length > 0 ? JSON.stringify(values) : undefined;
}

export function stringifyToolPayload(value: unknown, maxLength: number): string | undefined {
  if (value === undefined || value === null) return undefined;
  const raw =
    typeof value === 'string'
      ? value
      : (() => {
          try {
            return JSON.stringify(value, null, 2);
            // Unserializable tool payload falls back to String(value).
          } catch {
            return String(value);
          }
        })();
  const normalized = normalizeWhitespace(raw);
  if (!normalized) return undefined;
  return normalized.length > maxLength
    ? `${normalized.slice(0, maxLength - 32).trimEnd()}\n[truncated]`
    : normalized;
}

export function pickToolTarget(input: unknown): string | undefined {
  const record =
    input && typeof input === 'object' && !Array.isArray(input)
      ? (input as Record<string, unknown>)
      : undefined;
  if (!record) return undefined;

  for (const key of [
    'path',
    'filePath',
    'relativePath',
    'rootPath',
    'command',
    'query',
    'pattern',
    'url',
  ]) {
    const value = record[key];
    if (typeof value === 'string' && value.trim()) return toOneLine(value, 220);
  }

  return undefined;
}

export function extractImportantToolLines(rawResult?: string, limit = 5): string[] {
  if (!rawResult) return [];
  const candidates = rawResult
    .split(/\n+/)
    .map((line) => line.trim())
    .filter(Boolean)
    .filter((line) =>
      /error|failed|warning|changed|created|updated|deleted|passed|failed|success|diff|files?|insert|delete|\+\d+|-\d+/i.test(
        line
      )
    )
    .map((line) => toOneLine(line, 180));
  return uniqueValues(candidates, limit);
}

export function buildToolDigestContent(request: RecordToolDigestRequest): string {
  const inputJson = stringifyToolPayload(request.input, MAX_TOOL_INPUT_CHARS);
  const rawResult = stringifyToolPayload(request.error || request.rawResult, MAX_TOOL_RAW_CHARS);
  const target = pickToolTarget(request.input);
  const importantLines = extractImportantToolLines(rawResult);
  const lines = [`Tool: ${request.toolName}`, `Status: ${request.status}`];

  if (target) lines.push(`Target: ${target}`);
  if (request.stepId) lines.push(`Step: ${request.stepId}`);
  if (inputJson) lines.push(`Input: ${toOneLine(inputJson, 360)}`);
  if (request.error) lines.push(`Error: ${toOneLine(request.error, 360)}`);
  if (rawResult && !request.error) lines.push(`Result: ${toOneLine(rawResult, 520)}`);
  if (importantLines.length > 0) {
    lines.push('Important lines:');
    lines.push(...importantLines.map((line) => `- ${line}`));
  }

  return lines.join('\n');
}

export function stableToolDigestId(request: RecordToolDigestRequest): string {
  const base = [
    'tooldig',
    request.sessionId,
    request.runId ?? 'run',
    request.stepId ?? `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    request.toolName,
  ].join(':');
  return base.replace(/[^a-zA-Z0-9:_-]/g, '_').slice(0, 240);
}

export function buildExtractiveSummary(
  sessionId: string,
  messages: DatabaseMessageLike[]
): Omit<ContextSummaryDB, 'created_at'> | undefined {
  const first = messages[0];
  const last = messages[messages.length - 1];
  if (!first?.id || !last?.id || messages.length === 0) return undefined;

  const decisions = extractInterestingLines(
    messages,
    /decision|decided|choose|approved|confirmed|决定|方案|选择|确认|同意|采用/i,
    8
  );
  const todos = extractInterestingLines(
    messages,
    /todo|next|follow|fix|implement|refactor|待办|下一步|继续|修复|实现|重构|补全|处理/i,
    10
  );
  const openQuestions = extractInterestingLines(messages, /[?？]$|question|疑问|问题/i, 6);
  const files = extractFileRefs(messages);
  const messageDigest = messages.slice(-8).map((message) => {
    const role = message.role === 'assistant' ? 'Assistant' : 'User';
    return `- ${role}: ${toOneLine(message.content, 220)}`;
  });

  const sections = [
    `Compressed ${messages.length} earlier message(s) for this session.`,
    `Range: ${first.id} -> ${last.id}`,
    '',
    'Recent compressed digest:',
    ...messageDigest,
  ];

  if (decisions.length > 0) {
    sections.push('', 'Decisions / accepted direction:', ...decisions.map((item) => `- ${item}`));
  }
  if (todos.length > 0) {
    sections.push('', 'Open tasks / follow-ups:', ...todos.map((item) => `- ${item}`));
  }
  if (files.length > 0) {
    sections.push('', 'Referenced files:', ...files.map((item) => `- ${item}`));
  }
  if (openQuestions.length > 0) {
    sections.push('', 'Open questions:', ...openQuestions.map((item) => `- ${item}`));
  }

  const summary = sections.join('\n');
  const tokensBefore = estimateContextTokens(
    messages.map((message) => message.content).join('\n\n')
  );
  const tokensAfter = estimateContextTokens(summary);

  return {
    id: stableSummaryId(sessionId, first.id, last.id),
    session_id: sessionId,
    range_start_message_id: first.id,
    range_end_message_id: last.id,
    summary,
    decisions_json: formatJsonList(decisions),
    todos_json: formatJsonList(todos),
    files_json: formatJsonList(files),
    open_questions_json: formatJsonList(openQuestions),
    tokens_before: tokensBefore,
    tokens_after: tokensAfter,
  };
}

export function countJsonList(value?: string | null): number {
  if (!value) return 0;
  try {
    const parsed = JSON.parse(value) as unknown;
    return Array.isArray(parsed) ? parsed.length : 0;
    // Malformed JSON list counts as zero.
  } catch {
    return 0;
  }
}

export function parseJsonList(value?: string | null, limit = 5): string[] {
  if (!value) return [];
  try {
    const parsed = JSON.parse(value) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item): item is string => typeof item === 'string' && Boolean(item.trim()))
      .map((item) => toOneLine(item, 180))
      .slice(0, limit);
    // Malformed JSON list is treated as empty.
  } catch {
    return [];
  }
}

export function contextSummaryToCompactionResult(
  summary: ContextSummaryDB,
  reason: ContextCompactionResult['reason'],
  status: ContextCompactionResult['status'],
  compressedMessageCount: number
): ContextCompactionResult {
  return {
    status,
    reason,
    sessionId: summary.session_id,
    summaryId: summary.id,
    rangeStartMessageId: summary.range_start_message_id,
    rangeEndMessageId: summary.range_end_message_id,
    compressedMessageCount,
    tokensBefore: summary.tokens_before ?? undefined,
    tokensAfter: summary.tokens_after ?? undefined,
    decisionsCount: countJsonList(summary.decisions_json),
    todosCount: countJsonList(summary.todos_json),
    filesCount: countJsonList(summary.files_json),
    openQuestionsCount: countJsonList(summary.open_questions_json),
    decisions: parseJsonList(summary.decisions_json),
    todos: parseJsonList(summary.todos_json),
    files: parseJsonList(summary.files_json),
    openQuestions: parseJsonList(summary.open_questions_json),
  };
}
