import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { link, lstat, mkdir, open, readdir, realpath, rm } from 'node:fs/promises';
import path from 'node:path';
import { stringify } from 'yaml';

import type {
  WorkspaceMigrationCategory,
  WorkspaceMigrationImportResult,
  WorkspaceMigrationSource,
  WorkspaceMigrationSourceId,
} from '../../../src/types/electron-api-features';

import { renameWithRetry } from '../../shared/durable-fs';
import { pathsReferToSameLocation } from '../../shared/path-identity';
import { classifyMemoryCandidate, withVault } from './vault';

export type {
  WorkspaceMigrationCategory,
  WorkspaceMigrationImportResult,
  WorkspaceMigrationSource,
  WorkspaceMigrationSourceId,
};

// ── Constants ─────────────────────────────────────────────────────────────

const MAX_CONFIG_BYTES = 512 * 1024;
const MAX_MEMORY_BYTES = 1024 * 1024;
const MAX_HISTORY_FILES = 50;
const MAX_CANDIDATE_BYTES = 4096;
const SECRET_KEY = /key|token|secret|password|auth|bearer/i;
const sentences = new Intl.Segmenter(undefined, { granularity: 'sentence' });

// ── FS helpers ────────────────────────────────────────────────────────────

function unavailable(err: unknown): boolean {
  const code = (err as NodeJS.ErrnoException | undefined)?.code;
  return code === 'ENOENT' || code === 'ENOTDIR' || code === 'ELOOP' || code === 'EACCES';
}

async function safeRead(filePath: string, maxBytes = MAX_CONFIG_BYTES): Promise<string | null> {
  try {
    const directory = path.dirname(filePath);
    if (!pathsReferToSameLocation(await realpath(directory), directory)) return null;
    const info = await lstat(filePath);
    if (!info.isFile() || info.size > maxBytes) return null;
    const fh = await open(
      filePath,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
    );
    try {
      const { size } = await fh.stat();
      if (size > maxBytes) return null;
      const buf = Buffer.alloc(size);
      let off = 0;
      while (off < size) {
        const { bytesRead } = await fh.read(buf, off, size - off, off);
        if (!bytesRead) break;
        off += bytesRead;
      }
      return off === size ? buf.toString('utf8') : null;
    } finally {
      await fh.close();
    }
  } catch (e) {
    if (unavailable(e)) return null;
    throw e;
  }
}

/** List non-hidden regular files matching ext; never follows symlinked directories. */
async function listFiles(dir: string, ext: RegExp, maxDepth = 1, depth = 0): Promise<string[]> {
  const results: string[] = [];
  try {
    if (!pathsReferToSameLocation(await realpath(dir), dir)) return results;
    const entries = await readdir(dir, { withFileTypes: true });
    for (const e of entries) {
      if (e.name.startsWith('.')) continue;
      const abs = path.join(dir, e.name);
      if (e.isDirectory() && depth < maxDepth) {
        results.push(...(await listFiles(abs, ext, maxDepth, depth + 1)));
      } else if (e.isFile() && ext.test(e.name)) {
        results.push(abs);
      }
    }
  } catch (e) {
    if (!unavailable(e)) throw e;
  }
  return results;
}

async function listDirs(dir: string): Promise<string[]> {
  try {
    if (!pathsReferToSameLocation(await realpath(dir), dir)) return [];
    const entries = await readdir(dir, { withFileTypes: true });
    return entries
      .filter((e) => !e.name.startsWith('.') && e.isDirectory())
      .map((e) => path.join(dir, e.name));
  } catch (e) {
    if (unavailable(e)) return [];
    throw e;
  }
}

async function recentFiles(files: string[], cap: number): Promise<string[]> {
  if (files.length <= cap) return files;
  const withTime = await Promise.all(
    files.map(async (f) => {
      try {
        return { f, t: (await lstat(f)).mtimeMs };
      } catch {
        return { f, t: 0 };
      }
    })
  );
  return withTime
    .sort((a, b) => b.t - a.t)
    .slice(0, cap)
    .map((x) => x.f);
}

// ── Secret redaction ──────────────────────────────────────────────────────

function redactSecretValues(obj: unknown, count: { n: number }): unknown {
  if (!obj || typeof obj !== 'object') return obj;
  if (Array.isArray(obj)) return obj.map((v) => redactSecretValues(v, count));
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
    if (SECRET_KEY.test(k) && typeof v === 'string' && v.trim()) {
      out[k] = '[REDACTED]';
      count.n++;
    } else {
      out[k] = redactSecretValues(v, count);
    }
  }
  return out;
}

// ── Config parsing ────────────────────────────────────────────────────────

type McpServer = Record<string, unknown> & { name: string };

function extractMcpServersJson(raw: string, count: { n: number }): McpServer[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return [];
  const map =
    (parsed as Record<string, unknown>).mcpServers ??
    // cursor mcp.json root may also be the map directly
    parsed;
  if (!map || typeof map !== 'object' || Array.isArray(map)) return [];
  const servers: McpServer[] = [];
  for (const [name, cfg] of Object.entries(map as Record<string, unknown>)) {
    if (!cfg || typeof cfg !== 'object') continue;
    servers.push({ name, ...(redactSecretValues(cfg, count) as Record<string, unknown>) });
  }
  return servers;
}

/** Minimal parser for [mcp_servers.<name>] sections in TOML. */
function extractMcpServersToml(raw: string, count: { n: number }): McpServer[] {
  const servers: McpServer[] = [];
  let cur: McpServer | null = null;
  for (const line of raw.split(/\r?\n/)) {
    const section = /^\[+mcp_servers\.([^\]]+?)\]+/.exec(line.trim());
    if (section) {
      cur = { name: section[1] };
      servers.push(cur);
      continue;
    }
    if (!cur) continue;
    const kv = /^(\w+)\s*=\s*(.+)$/.exec(line.trim());
    if (!kv) continue;
    const [, k, v] = kv;
    let val: unknown = v.trim();
    if (typeof val === 'string') {
      if (val.startsWith('[')) {
        try {
          val = JSON.parse(val.replace(/'/g, '"'));
        } catch {
          /* keep raw */
        }
      } else if (/^["']/.test(val)) {
        val = val.slice(1, -1);
      }
    }
    if (SECRET_KEY.test(k) && typeof val === 'string' && val.trim()) {
      cur[k] = '[REDACTED]';
      count.n++;
    } else {
      cur[k] = val;
    }
  }
  return servers;
}

// ── Memory distillation ───────────────────────────────────────────────────

interface DistilledMemory {
  body: string;
  contentHash: string;
  title: string;
  source: string;
  category: string;
  confidence: number;
  ruleId: string;
}

function hashBody(body: string): string {
  return createHash('sha256').update(body).digest('hex');
}

function stripFrontmatter(text: string): string {
  const t = text.replace(/^\uFEFF/, '');
  if (!/^---[ \t]*\r?\n/.test(t)) return t;
  const m = /^---[ \t]*\r?\n[\s\S]*?^(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/m.exec(t);
  return m ? t.slice(m[0].length) : t;
}

function* proseBlocks(text: string): Generator<string> {
  const body = stripFrontmatter(text);
  const lines = body.replace(/<!--[\s\S]*?(?:-->|$)/g, '\n\n').split(/\r?\n/);
  let block: string[] = [];
  let fence = '';
  for (const line of lines) {
    const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (fence) {
      if (marker?.[0] === fence[0] && marker.length >= fence.length && line.trim() === marker)
        fence = '';
      continue;
    }
    const heading = /^ {0,3}#{1,6}\s+(.*)$/.exec(line);
    const item = /^ {0,3}(?:[-+*]|\d+[.)])\s+(?:\[[ xX]\]\s+)?(.*)$/.exec(line);
    const boundary =
      line.trim() === '' || line.trim() === '§' || Boolean(marker || heading || item);
    if (boundary && block.length) {
      yield block.join('\n');
      block = [];
    }
    if (marker) {
      fence = marker;
    } else if (heading) {
      yield heading[1].replace(/\s+#+\s*$/, '');
    } else if (item || !boundary) {
      block.push(item ? item[1] : line.trim());
    }
  }
  if (block.length) yield block.join('\n');
}

function* distillMarkdown(text: string, source: string): Generator<DistilledMemory> {
  for (const block of proseBlocks(text)) {
    // Check the intact block before splitting so a secret keeps its context.
    const whole = classifyMemoryCandidate({ body: block });
    if (whole.ruleId === 'reject-secret' || whole.ruleId === 'reject-transient') continue;
    for (const { segment } of sentences.segment(block)) {
      const t = segment.replace(/\s*\n\s*/g, ' ').trim();
      if (!t || Buffer.byteLength(t) > MAX_CANDIDATE_BYTES) continue;
      const body = t + '\n';
      const title = Array.from(t).slice(0, 90).join('');
      const cls = classifyMemoryCandidate({ body, title, source });
      if (cls.accepted) {
        yield {
          body,
          contentHash: hashBody(body),
          title,
          source,
          category: cls.category,
          confidence: cls.confidence,
          ruleId: cls.ruleId,
        };
      }
    }
  }
}

// ── Vault / filesystem writes ─────────────────────────────────────────────

async function writeDistilledNote(dir: string, id: string, m: DistilledMemory): Promise<boolean> {
  const now = new Date().toISOString();
  const markdown = `---\n${stringify({ id, title: m.title, category: m.category, source: m.source, confidence: m.confidence, classifier_rule: m.ruleId, created_at: now, updated_at: now, content_hash: m.contentHash })}---\n${m.body}`;
  if (!pathsReferToSameLocation(await realpath(dir), dir)) {
    throw new Error('Vault directory changed.');
  }
  const destination = path.join(dir, `${id}.md`);
  const tmp = path.join(dir, `.oria-wsmig-${randomUUID()}.tmp`);
  const fh = await open(tmp, 'wx', 0o600);
  try {
    try {
      await fh.writeFile(markdown, 'utf8');
      await fh.sync();
    } finally {
      await fh.close();
    }
    try {
      await link(tmp, destination);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'EEXIST') return false;
      if (code !== 'EPERM' && code !== 'EXDEV' && code !== 'ENOTSUP') throw error;

      // The vault queue excludes other local publishers during this fallback.
      // lstat also treats a dangling symlink as an existing destination.
      try {
        await lstat(destination);
        return false;
      } catch (statError) {
        if ((statError as NodeJS.ErrnoException).code !== 'ENOENT') throw statError;
      }
      await renameWithRetry(tmp, destination);
    }
    return true;
  } finally {
    await rm(tmp, { force: true });
  }
}

async function writeFileAtomic(filePath: string, content: string): Promise<void> {
  const dir = path.dirname(filePath);
  const tmp = path.join(dir, `.oria-wsmig-${randomUUID()}.tmp`);
  const fh = await open(tmp, 'wx', 0o600);
  try {
    try {
      await fh.writeFile(content, 'utf8');
      await fh.sync();
    } finally {
      await fh.close();
    }
    await renameWithRetry(tmp, filePath);
  } catch (e) {
    await rm(tmp, { force: true });
    throw e;
  }
}

// ── Source definitions ────────────────────────────────────────────────────

interface SourceDef {
  id: WorkspaceMigrationSourceId;
  label: string;
  configFiles: (h: string) => string[];
  parseConfig: (raw: string, count: { n: number }) => McpServer[];
  historyFiles: (h: string) => Promise<string[]>;
  memoryFiles: (h: string) => Promise<string[]>;
  taskFiles: (h: string) => Promise<string[]>;
}

const MD = /\.md$/i;
const MDC = /\.mdc?$/i;
const JSONL = /\.jsonl$/i;

const SOURCES: SourceDef[] = [
  {
    id: 'claude-code',
    label: 'Claude Code',
    configFiles: (h) => [path.join(h, '.claude.json'), path.join(h, '.claude', 'settings.json')],
    parseConfig: extractMcpServersJson,
    historyFiles: async (h) => {
      const dirs = await listDirs(path.join(h, '.claude', 'projects'));
      const all = (await Promise.all(dirs.map((d) => listFiles(d, JSONL)))).flat();
      return recentFiles(all, MAX_HISTORY_FILES);
    },
    memoryFiles: async (h) => {
      const dirs = await listDirs(path.join(h, '.claude', 'projects'));
      const proj = (
        await Promise.all(dirs.map((d) => listFiles(path.join(d, 'memory'), MD)))
      ).flat();
      return [path.join(h, '.claude', 'CLAUDE.md'), ...proj];
    },
    taskFiles: async (h) => [
      ...(await listFiles(path.join(h, '.claude', 'skills'), MD)),
      ...(await listFiles(path.join(h, '.claude', 'commands'), MD)),
    ],
  },
  {
    id: 'codex',
    label: 'Codex CLI',
    configFiles: (h) => [path.join(h, '.codex', 'config.toml')],
    parseConfig: extractMcpServersToml,
    historyFiles: async (h) =>
      recentFiles(await listFiles(path.join(h, '.codex', 'sessions'), JSONL, 4), MAX_HISTORY_FILES),
    memoryFiles: async (h) => [
      path.join(h, '.codex', 'AGENTS.md'),
      ...(await listFiles(path.join(h, '.codex', 'memories'), MD)),
    ],
    taskFiles: async (h) => listFiles(path.join(h, '.codex', 'skills'), MD),
  },
  {
    id: 'cursor',
    label: 'Cursor',
    configFiles: (h) => [path.join(h, '.cursor', 'mcp.json')],
    parseConfig: extractMcpServersJson,
    historyFiles: async () => [],
    memoryFiles: async (h) => listFiles(path.join(h, '.cursor', 'rules'), MDC),
    taskFiles: async (h) => listFiles(path.join(h, '.cursor', 'skills'), MD),
  },
  {
    id: 'openclaw',
    label: 'OpenClaw / Agent',
    configFiles: (h) => [
      path.join(h, '.openclaw', 'config.json'),
      path.join(h, '.openclaw', 'mcp.json'),
    ],
    parseConfig: extractMcpServersJson,
    historyFiles: async (h) =>
      recentFiles(
        await listFiles(path.join(h, '.openclaw', 'sessions'), /\.(jsonl|json)$/i),
        MAX_HISTORY_FILES
      ),
    memoryFiles: async (h) => [
      path.join(h, '.openclaw', 'MEMORY.md'),
      path.join(h, '.openclaw', 'SOUL.md'),
      ...(await listFiles(path.join(h, '.openclaw', 'memories'), MD)),
    ],
    taskFiles: async (h) => [
      ...(await listFiles(path.join(h, '.openclaw', 'skills'), MD)),
      ...(await listFiles(path.join(h, '.agents', 'skills'), /SKILL\.md$/i)),
    ],
  },
  {
    id: 'windsurf',
    label: 'Windsurf',
    configFiles: (h) => [path.join(h, '.codeium', 'windsurf', 'mcp_config.json')],
    parseConfig: extractMcpServersJson,
    historyFiles: async () => [],
    memoryFiles: async (h) => listFiles(path.join(h, '.codeium', 'windsurf', 'memories'), MD),
    taskFiles: async () => [],
  },
];

// ── Scan ──────────────────────────────────────────────────────────────────

async function scanSource(def: SourceDef, homeDir: string): Promise<WorkspaceMigrationSource> {
  const redactCount = { n: 0 };
  let configCount = 0;
  for (const cfgPath of def.configFiles(homeDir)) {
    const raw = await safeRead(cfgPath);
    if (raw === null) continue;
    configCount += def.parseConfig(raw, redactCount).length;
  }
  const hf = await def.historyFiles(homeDir);
  const mf = await def.memoryFiles(homeDir);
  let memoryCount = 0;
  for (const p of mf) {
    try {
      if ((await lstat(p)).isFile()) memoryCount++;
    } catch {
      /* skip */
    }
  }
  const tf = await def.taskFiles(homeDir);
  return {
    id: def.id,
    label: def.label,
    detected: configCount > 0 || hf.length > 0 || memoryCount > 0 || tf.length > 0,
    configCount,
    historyFileCount: hf.length,
    memoryCount,
    skillCount: tf.length,
    redactedSecretCount: redactCount.n,
  };
}

export async function scanWorkspaceMigrationSources({
  homeDir,
}: {
  homeDir: string;
  userDataDir: string;
}): Promise<WorkspaceMigrationSource[]> {
  const h = await realpath(homeDir).catch((e: unknown) => {
    if (unavailable(e)) return path.resolve(homeDir);
    throw e;
  });
  return Promise.all(SOURCES.map((def) => scanSource(def, h)));
}

// ── Import ─────────────────────────────────────────────────────────────────

async function existingVaultNoteIds(vaultDir: string): Promise<string[]> {
  const entries = await readdir(vaultDir, { withFileTypes: true }).catch(() => []);
  return entries
    .filter((e) => e.isFile() && /^agent-[a-f\d]{64}\.md$/.test(e.name))
    .map((e) => e.name);
}

export async function importWorkspaceMigration({
  homeDir,
  userDataDir,
  vaultPath,
  sourceIds,
  categories = ['config', 'history', 'memories', 'tasks'],
}: {
  homeDir: string;
  userDataDir: string;
  vaultPath: string;
  sourceIds?: WorkspaceMigrationSourceId[];
  categories?: WorkspaceMigrationCategory[];
}): Promise<WorkspaceMigrationImportResult> {
  const h = await realpath(homeDir).catch((e: unknown) => {
    if (unavailable(e)) return path.resolve(homeDir);
    throw e;
  });
  const active = sourceIds ? SOURCES.filter((def) => sourceIds.includes(def.id)) : SOURCES;
  const outRoot = path.join(await realpath(userDataDir), 'imported-workspaces');
  const now = new Date().toISOString();

  let imported = 0;
  let duplicates = 0;
  let memoriesDistilled = 0;
  const totalRedacted = { n: 0 };

  // Prepare vault (same approach as migration.ts).
  await mkdir(vaultPath, { recursive: true, mode: 0o700 });
  const vaultDir = await realpath(vaultPath);
  if (vaultDir === path.parse(vaultDir).root) throw new Error('Invalid vault path.');
  // Existing vault note ids (dedup) — pre-populate for memory distillation.
  const existingIds = new Set(await existingVaultNoteIds(vaultDir));

  for (const def of active) {
    const base = path.join(outRoot, def.id);

    if (categories.includes('config')) {
      const redact = { n: 0 };
      const servers: McpServer[] = [];
      for (const cfgPath of def.configFiles(h)) {
        const raw = await safeRead(cfgPath);
        if (raw === null) continue;
        servers.push(...def.parseConfig(raw, redact));
      }
      if (servers.length > 0) {
        await mkdir(base, { recursive: true, mode: 0o700 });
        await writeFileAtomic(
          path.join(base, 'mcp-servers.json'),
          JSON.stringify({ servers }, null, 2) + '\n'
        );
        imported += servers.length;
        totalRedacted.n += redact.n;
      }
    }

    if (categories.includes('history')) {
      const hist = await def.historyFiles(h);
      if (hist.length > 0) {
        await mkdir(path.join(base, 'sessions'), { recursive: true, mode: 0o700 });
        const index = hist.map((f) => ({ path: f, importedAt: now }));
        await writeFileAtomic(
          path.join(base, 'sessions', 'index.json'),
          JSON.stringify(index, null, 2) + '\n'
        );
        imported += hist.length;
      }
    }

    if (categories.includes('memories')) {
      const mem = await def.memoryFiles(h);
      for (const filePath of mem) {
        const raw = await safeRead(filePath, MAX_MEMORY_BYTES);
        if (raw === null) continue;
        for (const candidate of distillMarkdown(raw, def.id)) {
          const id = `agent-${candidate.contentHash}`;
          if (existingIds.has(`${id}.md`)) {
            duplicates++;
            continue;
          }
          if (await withVault(vaultDir, () => writeDistilledNote(vaultDir, id, candidate))) {
            memoriesDistilled++;
            existingIds.add(`${id}.md`);
          } else duplicates++;
        }
      }
    }

    if (categories.includes('tasks')) {
      const tasks = await def.taskFiles(h);
      if (tasks.length > 0) {
        const skillsDir = path.join(base, 'skills');
        await mkdir(skillsDir, { recursive: true, mode: 0o700 });
        for (const filePath of tasks) {
          const raw = await safeRead(filePath, MAX_MEMORY_BYTES);
          if (raw === null) continue;
          // Imported skills land disabled by default.
          const content = /^---[ \t]*\r?\n/.test(raw)
            ? raw.replace(/^---[ \t]*\r?\n/, '---\ndisabled: true\n')
            : `---\ndisabled: true\n---\n${raw}`;
          await writeFileAtomic(path.join(skillsDir, path.basename(filePath)), content);
          imported++;
        }
      }
    }
  }

  return { imported, duplicates, memoriesDistilled, redactedSecretCount: totalRedacted.n };
}
