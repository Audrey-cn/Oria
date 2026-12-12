import { createHash, randomUUID } from 'node:crypto';
import { constants, type Stats } from 'node:fs';
import { lstat, mkdir, open, readFile, readdir, realpath, rm } from 'node:fs/promises';
import path from 'node:path';
import { isSeq, parseDocument, stringify } from 'yaml';
import { z } from 'zod';
import { renameWithRetry } from '../../shared/durable-fs';
import { normalizePathForComparison, pathsReferToSameLocation } from '../../shared/path-identity';
import { redactSecrets } from '../../shared/secret-redaction';
import { resolveNewCCOriaCoreInstance } from '../oria-engine/instance';
import { isKnownInternalMemoryArtifact } from './extractor';
import { estimateContextTokens } from '../context-engine/context-utils';

import type {
  VaultCategory,
  VaultConfig,
  VaultListing,
  VaultInjectionRecord,
  VaultNote,
  VaultOpenResult,
  VaultSaveInput,
} from '../../../src/types/electron-api-features';

export type {
  VaultCategory,
  VaultConfig,
  VaultListing,
  VaultNote,
  VaultOpenResult,
  VaultSaveInput,
} from '../../../src/types/electron-api-features';

const categories = ['preference', 'project', 'artifact', 'conversation', 'workflow'] as const;

const MAX_NOTE_BYTES = 1024 * 1024;
const INDEX_FILENAME = 'index.md';
const idSchema = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/);
const refsSchema = z.array(z.string().trim().min(1).max(2048)).max(128);
const saveSchema = z.object({
  id: idSchema.optional(),
  title: z.string().trim().min(1).max(200).optional(),
  body: z
    .string()
    .max(MAX_NOTE_BYTES)
    .refine((body) => Boolean(body.trim())),
  category: z.enum(categories).optional(),
  source: z.string().trim().min(1).max(200).optional(),
  tags: refsSchema.optional(),
  artifact_refs: refsSchema.optional(),
  thread_refs: refsSchema.optional(),
  source_refs: refsSchema.optional(),
  artifactVerified: z.boolean().optional(),
  userCreated: z.boolean().optional(),
});

/** `artifactVerified` records the caller's verification of a referenced deliverable. */
export type VaultCandidate = Partial<VaultSaveInput> & { text?: string };

export type VaultClassification =
  | { accepted: true; category: VaultCategory; ruleId: string; confidence: number; reason: string }
  | { accepted: false; category: null; ruleId: string; confidence: 0; reason: string };

const credentialPatterns = [
  /\b(?:sk[-_]|rk_(?:live|test)_|gh[pours]_|github_pat_|glpat-|npm_|hf_)[\w-]+/i,
  /\b(?:bearer\s+|authorization["'`]?\s*:\s*["'`]?basic\s+)[\w./+=-]+/i,
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----/i,
  /(?:sshpass\s+-p\s+|--(?:password|token|api-key)(?:=|\s+))\S+/i,
  /\b[\w+.-]+:\/\/[^\s/@:]+:[^\s/@]+@/i,
  /\b(?:[\w-]*[_-])?(?:api[ _-]?key|client[ _-]?secret|access[ _-]?token|auth[ _-]?token|refresh[ _-]?token|token|secret|password|passwd|pwd|private[ _-]?key)["'`]?\s*[:=]\s*\S/i,
  /(?:密码|口令|私钥|令牌|密钥)\s*[:：=]\s*\S/u,
  /\b(?:password|passphrase|api key|(?:access |auth )?token|client secret)\s+(?:is|was)\s+\S/i,
];

function containsCredential(value: string): boolean {
  const normalized = value.normalize('NFKC').replace(/[\u200B-\u200D\uFEFF]/g, '');
  return (
    redactSecrets(normalized) !== normalized ||
    credentialPatterns.some((pattern) => pattern.test(normalized))
  );
}

const diagnostics = [
  /^\s*(?:[-*]\s+)?(?:\[?\d{4}-\d{2}-\d{2}[^\n]*?\s+)?(?:\[\s*(?:trace|debug|info|warn(?:ing)?|error|fatal)\s*\]|(?:trace|debug|info|warn(?:ing)?|error|fatal)\s*[:|])/im,
  /^[ \t]*(?:\[?\d{4}-\d{2}-\d{2}[^\n]*?[ \t]+)?(?:TRACE|DEBUG|INFO|WARN(?:ING)?|ERROR|FATAL)[ \t]+/m,
  /^\s*(?:Traceback \(most recent call last\):|(?:[\w.]*Error|[\w.]*Exception):\s|at\s+\S+.*:\d+:\d+\)?\s*$|File "[^"]+", line \d+|goroutine \d+ \[)/im,
  /\b(?:temporary debug|debug log|raw stack trace|repro output)\b|(?:临时调试|调试日志|原始堆栈)/i,
];

const durableRules: Array<{
  category: VaultCategory;
  ruleId: string;
  confidence: number;
  reason: string;
  pattern: RegExp;
}> = [
  {
    category: 'workflow',
    ruleId: 'reusable-workflow',
    confidence: 0.9,
    reason: 'Describes a reusable procedure.',
    pattern:
      /\b(?:checklist|runbook|standard operating procedure|reusable workflow|(?:release|deployment|build|review|onboarding) (?:workflow|procedure|process))\s*(?::|\bis\b|\balways\b)|(?:工作|发布|部署|构建|验收|复用)流程\s*(?:[:：]|是|为)|(?:每次|例行).{0,24}(?:先.{1,40}再|步骤)/i,
  },
  {
    category: 'project',
    ruleId: 'project-decision',
    confidence: 0.92,
    reason: 'Records an architecture or product decision.',
    pattern:
      /\b(?:we|the (?:team|project))\s+(?:decided|agreed|chose|adopted)\b|\b(?:architecture|product|design) decision\s*[:—-]\s*\S|(?:我(?:们)?|项目|团队|产品|架构)(?:已经|已)?(?:决定|选定|敲定|约定)/i,
  },
  {
    category: 'preference',
    ruleId: 'durable-preference',
    confidence: 0.9,
    reason: 'States a standing preference.',
    pattern:
      /\b(?:i|we)\s+(?:prefer|generally prefer|always use|usually use|like to use)\s+\S|\bthe user prefers\s+\S|\b(?:from now on|going forward|by default)\b.{2,}|\b(?:always|never)\s+(?:use|include|write|name|format|reply|respond|call|verify)\b|(?:以后|今后|从现在起|默认情况下|始终|一律).{2,}|(?:我|我们|咱们|用户)(?:更)?(?:喜欢|偏好|习惯|倾向于).{2,}/i,
  },
  {
    category: 'project',
    ruleId: 'project-fact',
    confidence: 0.84,
    reason: 'States an enduring fact or convention about the project.',
    pattern:
      /\b(?:project|codebase|team|repository|repo|app|application|service|backend|frontend|database|architecture)\s+(?:uses|requires|follows|runs on|stores|lives in|is located at|is built (?:on|with))\s+\S|\b(?:project fact|repository convention)\s*:\s*\S|(?:项目|代码库|仓库|服务|后端|前端|数据库)(?:采用|使用|依赖|位于|存放在|遵循).{2,}/i,
  },
];

function reject(ruleId: string, reason: string): VaultClassification {
  return { accepted: false, category: null, ruleId, confidence: 0, reason };
}

export function classifyMemoryCandidate(candidate: VaultCandidate): VaultClassification {
  const body = (candidate.body ?? candidate.text ?? '').trim();
  const fields = [
    body,
    candidate.title,
    candidate.source,
    candidate.id,
    ...(candidate.tags ?? []),
    ...(candidate.artifact_refs ?? []),
    ...(candidate.thread_refs ?? []),
    ...(candidate.source_refs ?? []),
  ];
  if (fields.some((field) => field && containsCredential(field))) {
    return reject('reject-secret', 'Remove credentials before saving this memory.');
  }
  if (
    !body ||
    isKnownInternalMemoryArtifact(body) ||
    /[?？]$/.test(body) ||
    /^(?:(?:hi|hello|hey|good (?:morning|afternoon|evening)|thanks|thank you|ok(?:ay)?|你好|嗨|早上好|谢谢|好的)[\s!！,，.。]*)+$/iu.test(
      body
    ) ||
    /\b(?:just for now|for this (?:turn|test)|just this once|today only)\b|^(?:try this\b|暂时|先临时)/i.test(
      body
    ) ||
    /^(?:thanks? for (?:the|your) help|thank you so much|nice to meet you)[.!！。]*$/i.test(body) ||
    diagnostics.some((pattern) => pattern.test(body) || pattern.test(candidate.title ?? ''))
  ) {
    return reject('reject-transient', 'This looks like transient conversation or diagnostics.');
  }
  if (
    candidate.artifactVerified === true &&
    candidate.artifact_refs?.some((reference) => reference.trim())
  ) {
    return {
      accepted: true,
      category: 'artifact',
      ruleId: 'verified-artifact',
      confidence: 0.95,
      reason: 'A verified deliverable has an artifact reference.',
    };
  }
  for (const { pattern, ...rule } of durableRules) {
    if (pattern.test(body)) return { accepted: true, ...rule };
  }
  return reject('reject-no-durable-signal', 'No durable memory rule matched this content.');
}

function hash(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function markdownLinks(body: string): string[] {
  const links = new Set<string>();
  let fence = '';
  for (const line of body.split('\n')) {
    const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (fence) {
      if (
        marker?.[0] === fence[0] &&
        marker.length >= fence.length &&
        /^ {0,3}[`~]+\s*$/.test(line)
      )
        fence = '';
      continue;
    }
    if (marker) {
      fence = marker;
      continue;
    }
    if (!line.includes('[[')) continue;
    const text = line.replace(/(?<!`)(`+)(?!`).*?(?<!`)\1(?!`)/g, '');
    for (const match of text.matchAll(/(?<!\\)\[\[([^\][\r\n]+)\]\]/g)) {
      const target = match[1].split(/[|#]/, 1)[0].trim();
      if (target) links.add(target);
    }
  }
  return [...links];
}

function tokenEstimate(body: string): number {
  let cjk = 0;
  let other = body.length;
  for (const [character] of body.matchAll(
    /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu
  )) {
    cjk++;
    other -= character.length;
  }
  return cjk + Math.ceil(other / 4);
}

function bodyFields(body: string) {
  return {
    body,
    content_hash: hash(body),
    links: markdownLinks(body),
    tokenEstimate: tokenEstimate(body),
  };
}

const frontmatterPattern = /^---[ \t]*\r?\n([\s\S]*?)^---[ \t]*(?:\r?\n|$)/m;

function splitMarkdown(raw: string): { fields: Record<string, unknown>; body: string } | null {
  const text = raw.replace(/^\uFEFF/, '');
  if (!/^---[ \t]*\r?\n/.test(text)) return { fields: {}, body: text };
  const frontmatter = frontmatterPattern.exec(text);
  if (!frontmatter) return { fields: {}, body: text };
  try {
    const document = parseDocument(frontmatter[1], { logLevel: 'silent' });
    if (document.errors.length) return null;
    const fields: unknown = document.toJS({ maxAliasCount: 0 });
    if (fields === null) return { fields: {}, body: text.slice(frontmatter[0].length) };
    if (typeof fields !== 'object' || Array.isArray(fields)) return null;
    return { fields: fields as Record<string, unknown>, body: text.slice(frontmatter[0].length) };
  } catch {
    return null;
  }
}

function strings(value: unknown): string[] {
  const parsed = refsSchema.safeParse(value);
  return parsed.success ? [...new Set(parsed.data)] : [];
}

function frontmatterLinks(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((link: unknown) => {
    if (typeof link !== 'string' || !link.trim()) return [];
    const text = link.trim();
    return text.startsWith('[[') && text.endsWith(']]') ? markdownLinks(text) : [text];
  });
}

function dateOr(value: unknown, fallback: string): string {
  if (typeof value !== 'string') return fallback;
  const parsed = new Date(value);
  return Number.isNaN(parsed.valueOf()) ? fallback : parsed.toISOString();
}

export interface StoredNote {
  note: VaultNote;
  fields: Record<string, unknown>;
  hasCredential: boolean;
  rawHash: string;
}

function parseNote(
  raw: string,
  relativePath: string,
  created: string,
  modified: string
): StoredNote | null {
  const parsed = splitMarkdown(raw);
  if (!parsed) return null;
  const { fields, body } = parsed;
  const deleted = typeof fields.deleted_at === 'string' && fields.deleted_at.trim();
  const category = saveSchema.shape.category.safeParse(fields.category);
  const id = idSchema.safeParse(fields.id);
  const content = bodyFields(body);
  return {
    fields,
    rawHash: hash(raw),
    hasCredential:
      containsCredential(raw) ||
      containsCredential(relativePath) ||
      Object.values(fields).some((value) =>
        typeof value === 'string'
          ? containsCredential(value)
          : Array.isArray(value) &&
            value.some((item) => typeof item === 'string' && containsCredential(item))
      ),
    note: {
      id: id.success ? id.data : `external-${hash(relativePath).slice(0, 32)}`,
      title:
        typeof fields.title === 'string' && fields.title.trim()
          ? fields.title.trim()
          : body.match(/^#\s+(.+)$/m)?.[1].trim() || path.parse(relativePath).name,
      category: category.data ?? 'conversation',
      source: typeof fields.source === 'string' ? fields.source : 'markdown',
      confidence:
        typeof fields.confidence === 'number' && Number.isFinite(fields.confidence)
          ? Math.max(0, Math.min(1, fields.confidence))
          : 1,
      tags: strings(fields.tags),
      artifact_refs: strings(fields.artifact_refs),
      thread_refs: strings(fields.thread_refs),
      ...(fields.source_refs === undefined ? {} : { source_refs: strings(fields.source_refs) }),
      classifier_rule:
        typeof fields.classifier_rule === 'string' ? fields.classifier_rule : 'external-markdown',
      created_at: dateOr(fields.created_at, created),
      updated_at: dateOr(fields.updated_at, modified),
      ...(deleted ? { deleted_at: dateOr(deleted, modified) } : {}),
      ...content,
      links: [...new Set([...content.links, ...frontmatterLinks(fields.links)])],
      relativePath,
      backlinks: [],
    },
  };
}

function hasCode(error: unknown, code: string): boolean {
  return (error as NodeJS.ErrnoException | undefined)?.code === code;
}

/** Open only a regular, bounded file. Do not follow a symlink swapped in after readdir. */
async function readVaultFile(filePath: string, maxBytes: number) {
  try {
    const initial = await lstat(filePath);
    if (!initial.isFile() || initial.size > maxBytes) return null;
    const file = await open(
      filePath,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
    );
    try {
      const stat = await file.stat();
      if (!stat.isFile() || stat.size > maxBytes) return null;
      const buffer = Buffer.alloc(stat.size + 1);
      let length = 0;
      while (length < buffer.length) {
        const { bytesRead } = await file.read(buffer, length, buffer.length - length, length);
        if (!bytesRead) break;
        length += bytesRead;
      }
      if (length > stat.size) return null;
      return { raw: buffer.toString('utf8', 0, length), stat };
    } finally {
      await file.close();
    }
  } catch (error) {
    if (hasCode(error, 'ENOENT') || hasCode(error, 'ELOOP')) return null;
    throw error;
  }
}

function readMarkdown(filePath: string) {
  return readVaultFile(filePath, MAX_NOTE_BYTES);
}

/** A null result represents an absent sidecar. Invalid files must not be overwritten. */
export async function readVaultSidecar(
  filePath: string,
  maxBytes = Number.POSITIVE_INFINITY
): Promise<string | null> {
  const file = await readVaultFile(filePath, maxBytes);
  if (file) return file.raw;
  try {
    await lstat(filePath);
  } catch (error) {
    if (hasCode(error, 'ENOENT')) return null;
    throw error;
  }
  throw new Error('Unable to read memory vault sidecar.');
}

function isLegacyRootFile(relativePath: string): boolean {
  return relativePath === 'MEMORY.md' || relativePath === 'USER.md';
}

async function scanVault(vaultDir: string, signal?: AbortSignal) {
  const entries = new Map<string, StoredNote>();
  let populated = false;
  async function scan(directory: string) {
    signal?.throwIfAborted();
    // Skip symlinked directories, including ones replaced during a sync update.
    if (!pathsReferToSameLocation(await realpath(directory), directory)) return;
    const files = await readdir(directory, { withFileTypes: true });
    files.sort((a, b) => a.name.localeCompare(b.name));
    for (const file of files) {
      signal?.throwIfAborted();
      if (file.name.startsWith('.')) continue;
      const absolute = path.join(directory, file.name);
      if (file.isDirectory()) {
        try {
          await scan(absolute);
        } catch (error) {
          if (!hasCode(error, 'ENOENT')) throw error;
        }
      } else if (file.isFile() && /\.md$/i.test(file.name)) {
        const relative = path.relative(vaultDir, absolute).split(path.sep).join('/');
        if (relative.toLowerCase() === INDEX_FILENAME) continue;
        const legacy = isLegacyRootFile(relative);
        if (!legacy) populated = true;
        const content = await readMarkdown(absolute);
        if (!content) continue;
        const { raw, stat } = content;
        const entry = parseNote(
          raw,
          relative,
          stat.birthtime.toISOString(),
          stat.mtime.toISOString()
        );
        if (!entry || (legacy && !idSchema.safeParse(entry.fields.id).success)) continue;
        populated = true;
        const previous = entries.get(entry.note.id)?.note;
        // Cloud sync can create two files for one note. Same-time tombstones win.
        const order = previous
          ? Date.parse(entry.note.updated_at) - Date.parse(previous.updated_at)
          : 1;
        if (order > 0 || (order === 0 && entry.note.deleted_at)) {
          entries.set(entry.note.id, entry);
        }
      }
    }
  }
  await scan(vaultDir);
  return { entries, populated };
}

async function ensureDirectory(directory: string): Promise<string> {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  return realpath(directory);
}

const pendingOperations = new Map<string, Promise<unknown>>();

async function serialize<T>(key: string, operation: () => Promise<T>): Promise<T> {
  const previous = pendingOperations.get(key) ?? Promise.resolve();
  const current = previous.catch(() => undefined).then(operation);
  pendingOperations.set(key, current);
  try {
    return await current;
  } finally {
    if (pendingOperations.get(key) === current) pendingOperations.delete(key);
  }
}

export async function withVault<T>(
  vaultDir: string,
  operation: (directory: string) => Promise<T>
): Promise<T> {
  const directory = await ensureDirectory(vaultDir);
  return serialize(normalizePathForComparison(directory), () => operation(directory));
}

export async function writeAtomic(
  filePath: string,
  content: string,
  verifyCurrent?: () => Promise<void>,
  timestamps?: Pick<Stats, 'atime' | 'mtime'>
): Promise<void> {
  const directory = path.dirname(filePath);
  if (!pathsReferToSameLocation(await realpath(directory), directory)) {
    throw new Error('Vault directory changed.');
  }
  const temporary = path.join(directory, `.oria-${randomUUID()}.tmp`);
  const file = await open(temporary, 'wx', 0o600);
  try {
    try {
      await file.writeFile(content, 'utf8');
      if (timestamps) await file.utimes(timestamps.atime, timestamps.mtime);
      await file.sync();
    } finally {
      await file.close();
    }
    await verifyCurrent?.();
    await renameWithRetry(temporary, filePath);
  } finally {
    await rm(temporary, { force: true });
  }
}

async function writeNote(
  directory: string,
  note: VaultNote,
  original?: StoredNote,
  preserveMetadata = true
) {
  const { body, relativePath, backlinks: _backlinks, tokenEstimate: _tokens, ...metadata } = note;
  const document = `---\n${stringify({ ...(preserveMetadata ? original?.fields : {}), ...metadata })}---\n${body}`;
  if (Buffer.byteLength(document) > MAX_NOTE_BYTES) throw new Error('Memory note is too large.');
  const target = path.join(directory, relativePath);
  await writeAtomic(target, document, async () => {
    if (original) {
      const current = await readMarkdown(target);
      if (current && hash(current.raw) === original.rawHash) return;
    } else {
      try {
        await lstat(target);
      } catch (error) {
        if (hasCode(error, 'ENOENT')) return;
        throw error;
      }
    }
    throw new Error('The memory note changed on disk. Reload the vault and retry.');
  });
  return hash(document);
}

export async function addVaultNoteLinks(
  directory: string,
  entry: StoredNote,
  links: string[],
  signal?: AbortSignal
): Promise<void> {
  const target = path.join(directory, entry.note.relativePath);
  const changed = new Error('The memory note changed on disk. Reload the vault and retry.');
  const current = await readMarkdown(target);
  if (!current || hash(current.raw) !== entry.rawHash) throw changed;

  const bom = current.raw.startsWith('\uFEFF') ? '\uFEFF' : '';
  const text = current.raw.slice(bom.length);
  const match = frontmatterPattern.exec(text);
  const frontmatter = match?.index === 0 ? match : null;
  const document = parseDocument(frontmatter?.[1] ?? '');
  const existing = document.get('links', true);
  if (isSeq(existing)) {
    for (const link of links) existing.add(link);
  } else {
    document.set('links', links);
  }
  const newline = frontmatter?.[0].includes('\r\n') ? '\r\n' : '\n';
  const header = `---\n${document.toString()}---\n`.replaceAll('\n', newline);
  const updated = bom + header + text.slice(frontmatter?.[0].length ?? 0);
  if (Buffer.byteLength(updated) > MAX_NOTE_BYTES) throw new Error('Memory note is too large.');
  // File mtime serves as updated_at for notes authored outside the vault API.
  await writeAtomic(
    target,
    updated,
    async () => {
      const latest = await readMarkdown(target);
      if (!latest || hash(latest.raw) !== entry.rawHash) throw changed;
      signal?.throwIfAborted();
    },
    current.stat
  );
}

async function availableFilename(directory: string, title: string, id: string): Promise<string> {
  const safe = title.replace(/[<>:"/\\|?*[\]#^\p{Cc}]/gu, '-').replace(/^[. ]+|[. ]+$/g, '');
  const stem = Array.from(safe).slice(0, 48).join('');
  if (stem.toLowerCase() === 'index') return `${stem}-${id}.md`;
  if (!stem || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(stem)) return `${id}.md`;
  try {
    await lstat(path.join(directory, `${stem}.md`));
  } catch (error) {
    if (hasCode(error, 'ENOENT')) return `${stem}.md`;
    throw error;
  }
  return `${stem}-${id}.md`;
}

function noteBody(value: string): string {
  const normalized = value.replace(/\r\n/g, '\n');
  return normalized.endsWith('\n') ? normalized : `${normalized}\n`;
}

function nextTimestamp(previous?: string): string {
  return new Date(Math.max(Date.now(), previous ? Date.parse(previous) + 1 : 0)).toISOString();
}

async function seedVault(
  directory: string,
  entries: Map<string, StoredNote>,
  populated: boolean,
  signal?: AbortSignal
) {
  const marker = path.join(directory, '.oria-memory-seeding');
  const pending = await lstat(marker).then(
    (info) => info.isFile(),
    (error: unknown) => {
      if (hasCode(error, 'ENOENT')) return false;
      throw error;
    }
  );
  if (populated && !pending) return;

  const { app } = await import('electron');
  const userDataPath = app?.getPath('userData');
  const roots = [directory];
  if (userDataPath) {
    const oriaCoreHome = resolveNewCCOriaCoreInstance({ userDataPath }).home;
    roots.push(userDataPath, path.join(oriaCoreHome, 'memories'), oriaCoreHome);
  }
  let started = pending;
  for (const filename of ['USER.md', 'MEMORY.md']) {
    for (const root of new Set(roots)) {
      signal?.throwIfAborted();
      const legacy = await readMarkdown(path.join(root, filename));
      if (!legacy) continue;
      const parsed = splitMarkdown(legacy.raw);
      if (!parsed || idSchema.safeParse(parsed.fields.id).success) continue;
      const sections = parsed.body.includes('\n§\n')
        ? parsed.body.split('\n§\n')
        : parsed.body.split(/^#{1,6}[ \t]+.*$|^[-*+][ \t]+/m);
      for (const section of sections) {
        signal?.throwIfAborted();
        const text = section.trim();
        const classification = classifyMemoryCandidate({ body: text });
        if (
          classification.ruleId === 'reject-secret' ||
          classification.ruleId === 'reject-transient'
        )
          continue;
        // Legacy files contain curated facts that predate the classifier's wording rules.
        const category = filename === 'USER.md' ? 'preference' : 'project';
        const body = noteBody(text);
        const id = `legacy-${hash(`${filename}\n${body}`).slice(0, 36)}`;
        if (entries.has(id)) continue;
        if (!started) {
          await writeAtomic(marker, '');
          started = true;
        }
        const title = Array.from(text.split('\n', 1)[0]).slice(0, 90).join('');
        const timestamp = legacy.stat.mtime.toISOString();
        const note: VaultNote = {
          id,
          title,
          category: classification.category ?? category,
          source: filename,
          confidence: classification.accepted ? classification.confidence : 0.7,
          tags: [],
          artifact_refs: [],
          thread_refs: [],
          classifier_rule: classification.accepted ? classification.ruleId : 'legacy-curated',
          created_at: timestamp,
          updated_at: timestamp,
          relativePath: await availableFilename(directory, title, id),
          backlinks: [],
          ...bodyFields(body),
        };
        signal?.throwIfAborted();
        const rawHash = await writeNote(directory, note);
        entries.set(id, { note, fields: {}, hasCredential: false, rawHash });
      }
    }
  }
  if (started) await rm(marker, { force: true });
}

export function makeGraph(notes: VaultNote[]) {
  const identities = new Map(notes.map((note) => [note.id, note]));
  const names = new Map<string, VaultNote | null>();
  const normalize = (name: string) => name.replace(/\.md$/i, '').normalize('NFC').toLowerCase();
  const paths = new Map(notes.map((note) => [normalize(note.relativePath), note]));
  for (const note of notes) {
    const aliases = new Set(
      [note.title, note.relativePath, path.basename(note.relativePath)].map(normalize)
    );
    for (const alias of aliases) names.set(alias, names.has(alias) ? null : note);
  }
  const edges: VaultListing['edges'] = [];
  for (const note of notes) {
    const targets = new Set<VaultNote>();
    for (const link of note.links) {
      const normalized = normalize(link);
      const target = identities.get(link) ?? paths.get(normalized) ?? names.get(normalized);
      if (target && target !== note) targets.add(target);
    }
    for (const target of targets) {
      target.backlinks.push(note.id);
      edges.push({ source: note.id, target: target.id });
    }
  }
  return { nodes: notes.map(({ id, title, category }) => ({ id, label: title, category })), edges };
}

function activeEntries(entries: Map<string, StoredNote>): StoredNote[] {
  return [...entries.values()]
    .filter(({ note, hasCredential }) => !note.deleted_at && !hasCredential)
    .sort(
      ({ note: a }, { note: b }) =>
        b.updated_at.localeCompare(a.updated_at) || a.id.localeCompare(b.id)
    );
}

export async function loadVaultEntries(
  directory: string,
  signal?: AbortSignal
): Promise<StoredNote[]> {
  const { entries, populated } = await scanVault(directory, signal);
  signal?.throwIfAborted();
  await seedVault(directory, entries, populated, signal);
  return activeEntries(entries);
}

export function compactNoteText(value: string, limit: number): string {
  const text = value.replace(/[\s\p{Cc}]+/gu, ' ').trim();
  if (text.length <= limit) return text;
  const characters = Array.from(text.slice(0, limit * 2));
  return characters.length <= limit
    ? text
    : characters
        .slice(0, limit - 1)
        .join('')
        .trimEnd() + '…';
}

export function noteSummary(body: string, limit: number): string {
  const prose = body
    .replace(/^ {0,3}(`{3,}|~{3,})[^\n]*\n[\s\S]*?^ {0,3}\1[`~]*[^\S\n]*(?:\n|$)/gm, '')
    .replace(/^\s*#{1,6}\s+.*$/gm, '')
    .replace(/!?\[([^\]]*)\]\([^\n)]*\)/g, '$1')
    .replace(/\[\[([^\]\n]+)\]\]/g, (_, target: string) => target.split('|').at(-1) ?? '')
    .replace(/^\s*[-*>]\s+/gm, '');
  return compactNoteText(prose, limit);
}

export async function writeVaultIndex(directory: string, notes: VaultNote[], signal?: AbortSignal) {
  let noteCount = 0;
  let content = '';
  for (const note of notes.slice(0, 40)) {
    const title =
      compactNoteText(note.title, 200)
        .replace(/[[\]|#]/g, ' ')
        .trim() || note.id;
    const summary = noteSummary(note.body, 60);
    const line = `- [[${title}]] (${note.category}) — ${summary}\n`;
    if (tokenEstimate(content + line) > 300) break;
    noteCount++;
    content += line;
  }
  const indexPath = path.join(directory, INDEX_FILENAME);
  await writeAtomic(indexPath, content, signal ? async () => signal.throwIfAborted() : undefined);
  return { path: indexPath, noteCount, tokenEstimate: tokenEstimate(content) };
}

/** Read the generated index without scanning notes or creating an empty vault. */
export async function readVaultIndex(): Promise<string | undefined> {
  const { vaultPath } = await getVaultConfig();
  const index = await readMarkdown(path.join(vaultPath, INDEX_FILENAME));
  if (!index) return undefined;
  const excerpt = redactSecrets(index.raw)
    .trim()
    .slice(0, 1200)
    .replace(/[\uD800-\uDBFF]$/u, '');
  return excerpt.trimEnd() || undefined;
}

export async function rebuildVaultIndex(vaultPath: string): Promise<{
  path: string;
  noteCount: number;
  tokenEstimate: number;
}> {
  return withVault(vaultPath, async (directory) => {
    const entries = await loadVaultEntries(directory);
    return writeVaultIndex(
      directory,
      entries.map(({ note }) => note)
    );
  });
}

export const VAULT_INJECTION_TOKEN_BUDGET = 1200;
const INJECTION_LEDGER_FILENAME = '.oria-memory-injections.json';
const memoryPayloadSchema = z.object({
  id: idSchema,
  type: z.enum(categories),
  scope: z.literal('global'),
  confidence: z.number(),
  tokens: z.number().int().positive(),
  text: z.string(),
  links: z.array(z.string()),
});

const injectionLedgerSchema = z.object({
  notes: z.record(
    idSchema,
    z.object({
      payload: z.string(),
      tokens: z.number().int().positive(),
      confidence: z.number(),
      lastInjectedAt: z.string(),
      injectionCount: z.number().int().positive(),
      conversationCount: z.number().int().positive(),
      contextTokens: z.number().int().positive().optional(),
      sessionIds: z.array(z.string()),
    })
  ),
  recentTurnIds: z.array(z.string()),
});
type InjectionLedger = z.infer<typeof injectionLedgerSchema>;

export type VaultInjectionTurn = {
  sessionId: string;
  turnId?: string;
  contextTokens?: number;
};

/** Emit only complete JSON records so successful pack construction does not alter any row. */
export function buildVaultInjection(notes: readonly VaultNote[], maxCharacters = Infinity): string {
  let content = '';
  for (const note of notes.slice(0, 40)) {
    const entry: z.infer<typeof memoryPayloadSchema> = {
      id: note.id,
      type: note.category,
      scope: 'global',
      confidence: note.confidence,
      tokens: 0,
      text: redactSecrets(compactNoteText(`${note.title} — ${noteSummary(note.body, 360)}`, 440)),
      links: note.links.slice(0, 8).map((link) => redactSecrets(compactNoteText(link, 100))),
    };
    let row = JSON.stringify(entry);
    // The one- to three-digit count is a single tokenizer token. Recount once if
    // the final string changes its encoded length, then preserve those bytes.
    entry.tokens = estimateContextTokens(row);
    row = JSON.stringify(entry);
    const tokenCount = estimateContextTokens(row);
    if (tokenCount !== entry.tokens) {
      entry.tokens = tokenCount;
      row = JSON.stringify(entry);
    }
    const next = content ? `${content}\n${row}` : row;
    if (next.length <= maxCharacters && estimateContextTokens(next) <= VAULT_INJECTION_TOKEN_BUDGET)
      content = next;
  }
  return content;
}

export async function prepareVaultInjection(
  maxCharacters?: number
): Promise<{ vaultPath: string; content: string } | undefined> {
  const { vaultPath } = await getVaultConfig();
  const directory = await realpath(vaultPath).catch((error: unknown) => {
    if (hasCode(error, 'ENOENT')) return undefined;
    throw error;
  });
  if (!directory) return undefined;
  const { entries } = await scanVault(directory);
  const content = buildVaultInjection(
    activeEntries(entries).map(({ note }) => note),
    maxCharacters
  );
  return content ? { vaultPath: directory, content } : undefined;
}

async function readInjectionLedger(directory: string): Promise<InjectionLedger> {
  const raw = await readVaultSidecar(path.join(directory, INJECTION_LEDGER_FILENAME));
  return raw ? injectionLedgerSchema.parse(JSON.parse(raw)) : { notes: {}, recentTurnIds: [] };
}

/** Save the actual JSON rows admitted by the runtime, independently of live note edits. */
export async function recordVaultInjection(
  vaultDir: string,
  content: string,
  turn: VaultInjectionTurn
): Promise<void> {
  if (!content) return;
  const entries = content
    .split('\n')
    .map((row) => ({ row, payload: memoryPayloadSchema.parse(JSON.parse(row)) }));
  await withVault(vaultDir, async (directory) => {
    const ledger = await readInjectionLedger(directory);
    const turnKey = turn.turnId && JSON.stringify([turn.sessionId, turn.turnId]);
    if (turnKey && ledger.recentTurnIds.includes(turnKey)) return;
    const now = new Date().toISOString();
    for (const { row, payload } of entries) {
      const previous = Object.hasOwn(ledger.notes, payload.id)
        ? ledger.notes[payload.id]
        : undefined;
      const sessionIds = [...new Set([...(previous?.sessionIds ?? []), turn.sessionId])];
      Object.defineProperty(ledger.notes, payload.id, {
        value: {
          payload: row,
          tokens: payload.tokens,
          confidence: payload.confidence,
          lastInjectedAt: now,
          injectionCount: (previous?.injectionCount ?? 0) + 1,
          conversationCount: sessionIds.length,
          ...(turn.contextTokens ? { contextTokens: turn.contextTokens } : {}),
          sessionIds,
        },
        enumerable: true,
        configurable: true,
        writable: true,
      });
    }
    if (turnKey) ledger.recentTurnIds = [...ledger.recentTurnIds.slice(-255), turnKey];
    await writeAtomic(path.join(directory, INJECTION_LEDGER_FILENAME), JSON.stringify(ledger));
  });
}

export async function listVaultNotes(vaultDir: string): Promise<VaultListing> {
  return withVault(vaultDir, async (directory) => {
    const notes = (await loadVaultEntries(directory)).map(({ note }) => note);
    const ledger = await readInjectionLedger(directory).catch(() => undefined);
    const injections: Record<string, VaultInjectionRecord> = Object.fromEntries(
      notes.flatMap(({ id }) => {
        if (!ledger || !Object.hasOwn(ledger.notes, id)) return [];
        const { sessionIds: _, ...record } = ledger.notes[id];
        return [[id, record]];
      })
    );
    return { vaultPath: vaultDir, notes, ...makeGraph(notes), injections };
  });
}

export async function saveVaultNote(vaultDir: string, input: VaultSaveInput): Promise<VaultNote> {
  const result = saveSchema.safeParse(input);
  if (!result.success) throw new Error('Invalid memory note input (id, content or metadata).');
  const request = result.data;
  return withVault(vaultDir, async (directory) => {
    const { entries, populated } = await scanVault(directory);
    const existing = request.id ? entries.get(request.id) : undefined;
    if (request.id && !existing) throw new Error('Memory note not found.');
    const original = existing?.note;
    if (original?.deleted_at) throw new Error('This memory note has been deleted.');
    const body = noteBody(request.body);
    const title =
      request.title ??
      original?.title ??
      Array.from(
        body
          .trimStart()
          .split('\n', 1)[0]
          .replace(/^#+\s+/, '')
          .trim()
      )
        .slice(0, 90)
        .join('');
    const source =
      request.source ?? original?.source ?? (request.userCreated ? 'user' : 'classifier');
    const tags = strings(request.tags ?? original?.tags);
    const artifact_refs = strings(request.artifact_refs ?? original?.artifact_refs);
    const thread_refs = strings(request.thread_refs ?? original?.thread_refs);
    const source_refs = request.source_refs ?? original?.source_refs;
    const classification = classifyMemoryCandidate({
      ...request,
      title,
      body,
      source,
      tags,
      artifact_refs,
      thread_refs,
      source_refs,
    });
    if (classification.ruleId === 'reject-secret' || existing?.hasCredential) {
      throw new Error('Remove credentials before saving this memory.');
    }
    const category = request.userCreated
      ? (request.category ?? original?.category ?? classification.category ?? 'conversation')
      : classification.category;
    if (!category) throw new Error(classification.reason);
    if (!original) await seedVault(directory, entries, populated);

    const id = original?.id ?? randomUUID();
    const now = nextTimestamp(original?.updated_at);
    const followsRule = category === classification.category;
    const content = bodyFields(body);
    const previousBodyLinks = new Set(original ? markdownLinks(original.body) : []);
    const metadataLinks = (original?.links ?? []).filter((link) => !previousBodyLinks.has(link));
    const note: VaultNote = {
      id,
      title,
      source,
      tags,
      artifact_refs,
      thread_refs,
      ...(source_refs === undefined ? {} : { source_refs: strings(source_refs) }),
      category,
      confidence: followsRule ? classification.confidence : 1,
      classifier_rule: followsRule ? classification.ruleId : 'user-created',
      created_at: original?.created_at ?? now,
      updated_at: now,
      relativePath: original?.relativePath ?? (await availableFilename(directory, title, id)),
      backlinks: [],
      ...content,
      links: [...new Set([...content.links, ...metadataLinks])],
    };
    const rawHash = await writeNote(directory, note, existing);
    entries.set(id, { note, fields: {}, hasCredential: false, rawHash });
    await writeVaultIndex(
      directory,
      activeEntries(entries).map((entry) => entry.note)
    );
    return note;
  });
}

export async function deleteVaultNote(vaultDir: string, id: string): Promise<{ ok: boolean }> {
  if (!idSchema.safeParse(id).success) throw new Error('Invalid memory note id.');
  return withVault(vaultDir, async (directory) => {
    const { entries } = await scanVault(directory);
    const entry = entries.get(id);
    if (!entry) return { ok: false };
    const { note } = entry;
    if (note.deleted_at) {
      await writeVaultIndex(
        directory,
        activeEntries(entries).map((item) => item.note)
      );
      return { ok: true };
    }
    const now = nextTimestamp(note.updated_at);
    await writeNote(
      directory,
      {
        ...note,
        title: 'Deleted memory',
        source: 'deleted',
        tags: [],
        artifact_refs: [],
        thread_refs: [],
        source_refs: undefined,
        backlinks: [],
        classifier_rule: 'deleted',
        updated_at: now,
        deleted_at: now,
        ...bodyFields(''),
      },
      entry,
      false
    );
    entries.delete(id);
    await writeVaultIndex(
      directory,
      activeEntries(entries).map((item) => item.note)
    );
    return { ok: true };
  });
}

export async function openVaultInFinder(vaultDir: string): Promise<VaultOpenResult> {
  await ensureDirectory(vaultDir);
  const { shell } = await import('electron');
  const error = await shell.openPath(vaultDir);
  return { ok: !error, vaultPath: vaultDir, ...(error ? { error } : {}) };
}

async function configPaths() {
  const { app } = await import('electron');
  const userData = app.getPath('userData');
  return {
    defaultPath: path.join(userData, 'memory-vault'),
    configPath: path.join(userData, 'memory-vault-settings.json'),
  };
}

function normalizeCustomPath(value: unknown): string | null {
  if (value === null) return null;
  if (typeof value !== 'string' || !path.isAbsolute(value.trim()) || value.includes('\0')) {
    throw new Error('Expected an absolute memory vault path.');
  }
  const normalized = path.resolve(value.trim());
  if (normalized === path.parse(normalized).root)
    throw new Error('Choose a folder for the memory vault.');
  return normalized;
}

export async function getVaultConfig(): Promise<VaultConfig> {
  const { configPath, defaultPath } = await configPaths();
  let customPath = null;
  try {
    customPath = normalizeCustomPath(JSON.parse(await readFile(configPath, 'utf8')).customPath);
  } catch (error) {
    if (!hasCode(error, 'ENOENT')) throw new Error('Unable to read memory vault settings.');
  }
  return { vaultPath: customPath ?? defaultPath, customPath };
}

export async function setVaultPath(value: string | null): Promise<VaultConfig> {
  const customPath = normalizeCustomPath(value);
  const { configPath, defaultPath } = await configPaths();
  const vaultPath = customPath ?? defaultPath;
  return serialize(configPath, async () => {
    const directory = await ensureDirectory(vaultPath);
    if (directory === path.parse(directory).root)
      throw new Error('Choose a folder for the memory vault.');
    const settingsDirectory = await ensureDirectory(path.dirname(configPath));
    await writeAtomic(
      path.join(settingsDirectory, path.basename(configPath)),
      JSON.stringify({ customPath }) + '\n'
    );
    return { vaultPath, customPath };
  });
}
