import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { link, lstat, mkdir, open, readdir, realpath, rm } from 'node:fs/promises';
import path from 'node:path';
import { parseDocument, stringify } from 'yaml';

import type {
  AgentMemoryImportResult,
  AgentMemorySource,
} from '../../../src/types/electron-api-features';
import { classifyMemoryCandidate, type VaultClassification } from './vault';

interface AgentMemoryPaths {
  homeDir: string;
  userDataDir: string;
}

interface DistilledMemory {
  body: string;
  contentHash: string;
  title: string;
  classification: Extract<VaultClassification, { accepted: true }>;
  source: AgentMemorySource['id'];
}

const MAX_MARKDOWN_BYTES = 1024 * 1024;
const MAX_CANDIDATE_BYTES = 4096;
const sentences = new Intl.Segmenter(undefined, { granularity: 'sentence' });

function unavailablePath(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  return code === 'ENOENT' || code === 'ENOTDIR' || code === 'ELOOP';
}

async function directoryEntries(directory: string) {
  try {
    if ((await realpath(directory)) !== directory) return [];
    const entries = await readdir(directory, { withFileTypes: true });
    return entries
      .filter((entry) => !entry.name.startsWith('.'))
      .sort((left, right) => left.name.localeCompare(right.name));
  } catch (error) {
    if (unavailablePath(error)) return [];
    throw error;
  }
}

async function readMarkdown(filePath: string) {
  try {
    if ((await realpath(path.dirname(filePath))) !== path.dirname(filePath)) return null;
    if (!(await lstat(filePath)).isFile()) return null;
    const handle = await open(
      filePath,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
    );
    try {
      const stat = await handle.stat();
      if (!stat.isFile() || stat.size > MAX_MARKDOWN_BYTES) return null;
      const buffer = Buffer.alloc(stat.size + 1);
      let offset = 0;
      while (offset < buffer.length) {
        const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset, offset);
        if (!bytesRead) break;
        offset += bytesRead;
      }
      return offset > stat.size ? null : buffer.toString('utf8', 0, offset);
    } finally {
      await handle.close();
    }
  } catch (error) {
    if (unavailablePath(error)) return null;
    throw error;
  }
}

function splitFrontmatter(text: string) {
  if (!/^---[ \t]*\r?\n/.test(text)) return { metadata: '', body: text };
  const header = /^---[ \t]*\r?\n([\s\S]*?)^(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/m.exec(text);
  return header
    ? { metadata: header[1], body: text.slice(header[0].length) }
    : { metadata: '', body: '' };
}

function* proseBlocks(text: string) {
  const { body } = splitFrontmatter(text.replace(/^\uFEFF/, ''));
  const lines = body.replace(/<!--[\s\S]*?(?:-->|$)/g, '\n\n').split(/\r?\n/);
  let block: string[] = [];
  let fence = '';
  for (const line of lines) {
    const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (fence) {
      if (marker?.[0] === fence[0] && marker.length >= fence.length && line.trim() === marker) {
        fence = '';
      }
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

function hashBody(body: string): string {
  return createHash('sha256').update(body).digest('hex');
}

function* distillMarkdown(
  text: string,
  source: AgentMemorySource['id']
): Generator<DistilledMemory> {
  for (const block of proseBlocks(text)) {
    // Check the intact block before splitting so a secret or log cannot lose its context.
    const whole = classifyMemoryCandidate({ body: block });
    if (whole.ruleId === 'reject-secret' || whole.ruleId === 'reject-transient') continue;
    for (const { segment } of sentences.segment(block)) {
      const text = segment.replace(/\s*\n\s*/g, ' ').trim();
      if (!text || Buffer.byteLength(text) > MAX_CANDIDATE_BYTES) continue;
      const body = text + '\n';
      const title = Array.from(text).slice(0, 90).join('');
      const classification = classifyMemoryCandidate({ body, title, source });
      if (classification.accepted) {
        yield { body, contentHash: hashBody(body), title, classification, source };
      }
    }
  }
}

async function markdownFiles(directory: string, extension = /\.md$/i) {
  return (await directoryEntries(directory))
    .filter((entry) => entry.isFile() && extension.test(entry.name))
    .map((entry) => path.join(directory, entry.name));
}

async function* agentFiles({ homeDir, userDataDir }: AgentMemoryPaths) {
  const claude = path.join(homeDir, '.claude');
  const projects = path.join(claude, 'projects');
  const projectDirectories = (await directoryEntries(projects)).filter((entry) =>
    entry.isDirectory()
  );
  const projectMemory = await Promise.all(
    projectDirectories.map(({ name }) => markdownFiles(path.join(projects, name, 'memory')))
  );

  yield {
    id: 'claude-code',
    label: 'Claude Code',
    files: [path.join(claude, 'CLAUDE.md'), ...projectMemory.flat()],
  } as const;
  yield {
    id: 'codex',
    label: 'Codex',
    files: [
      path.join(homeDir, '.codex', 'memories', 'MEMORY.md'),
      path.join(homeDir, '.codex', 'AGENTS.md'),
    ],
  } as const;
  yield {
    id: 'cursor',
    label: 'Cursor',
    files: await markdownFiles(path.join(homeDir, '.cursor', 'rules'), /\.mdc?$/i),
  } as const;
  yield {
    id: 'local-legacy',
    label: 'Local legacy memory',
    files: [
      ...(await markdownFiles(path.join(homeDir, '.hermes', 'memories'))),
      path.join(userDataDir, 'MEMORY.md'),
    ],
  } as const;
}

async function collectMemories(paths: AgentMemoryPaths) {
  const canonicalRoot = (directory: string) =>
    realpath(directory).catch((error: unknown) => {
      if (unavailablePath(error)) return path.resolve(directory);
      throw error;
    });

  const candidates = new Map<string, DistilledMemory>();
  const sources: AgentMemorySource[] = [];
  for await (const { id, label, files } of agentFiles({
    homeDir: await canonicalRoot(paths.homeDir),
    userDataDir: await canonicalRoot(paths.userDataDir),
  })) {
    let detected = false;
    const previousCount = candidates.size;
    for (const file of files) {
      const markdown = await readMarkdown(file);
      if (markdown === null) continue;
      detected = true;
      for (const candidate of distillMarkdown(markdown, id)) {
        if (!candidates.has(candidate.contentHash))
          candidates.set(candidate.contentHash, candidate);
      }
    }
    if (detected) sources.push({ id, label, candidateCount: candidates.size - previousCount });
  }
  return { sources, candidates };
}

export async function scanAgentMemories(paths: AgentMemoryPaths): Promise<AgentMemorySource[]> {
  return (await collectMemories(paths)).sources;
}

async function existingVaultNotes(directory: string) {
  const hashes = new Set<string>();
  const migratedIds = new Set<string>();

  async function visit(folder: string) {
    for (const entry of await directoryEntries(folder)) {
      const file = path.join(folder, entry.name);
      if (entry.isDirectory()) {
        await visit(file);
      } else if (entry.isFile() && /\.md$/i.test(entry.name)) {
        const markdown = await readMarkdown(file);
        if (markdown === null) continue;
        const { metadata, body } = splitFrontmatter(markdown.replace(/^\uFEFF/, ''));
        if (metadata) {
          const fields = parseDocument(metadata, { logLevel: 'silent' });
          if (fields.errors.length) continue;
          const id = fields.get('id');
          if (typeof id === 'string' && /^agent-[a-f\d]{64}$/.test(id)) migratedIds.add(id);
          if (fields.get('deleted_at')) continue;
        } else if (folder === directory && /^(MEMORY|USER)\.md$/.test(entry.name)) {
          // Vault listing reserves these filenames for its older seed format.
          continue;
        }
        hashes.add(hashBody(body));
      }
    }
  }

  await visit(directory);
  return { hashes, migratedIds };
}

async function writeDistilledNote(directory: string, id: string, candidate: DistilledMemory) {
  const { body, classification, contentHash, source, title } = candidate;
  const now = new Date().toISOString();
  const markdown = `---\n${stringify({
    id,
    title,
    category: classification.category,
    source,
    confidence: classification.confidence,
    classifier_rule: classification.ruleId,
    created_at: now,
    updated_at: now,
    content_hash: contentHash,
  })}---\n${body}`;

  // Publish a complete note atomically, without overwriting a concurrent import or tombstone.
  if ((await realpath(directory)) !== directory) throw new Error('Vault directory changed.');
  const temporary = path.join(directory, `.oria-migration-${randomUUID()}.tmp`);
  const handle = await open(temporary, 'wx', 0o600);
  try {
    try {
      await handle.writeFile(markdown, 'utf8');
      await handle.sync();
    } finally {
      await handle.close();
    }
    try {
      await link(temporary, path.join(directory, `${id}.md`));
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException | undefined)?.code === 'EEXIST') return false;
      throw error;
    }
  } finally {
    await rm(temporary, { force: true });
  }
}

export async function importAgentMemories(
  vaultDir: string,
  paths: AgentMemoryPaths
): Promise<AgentMemoryImportResult> {
  const { candidates } = await collectMemories(paths);
  if (!candidates.size) return { imported: 0, duplicates: 0 };

  // The regular vault list/save calls can seed unclassified legacy data on first use.
  await mkdir(vaultDir, { recursive: true, mode: 0o700 });
  const directory = await realpath(vaultDir);
  if (directory === path.parse(directory).root)
    throw new Error('Choose a folder for the memory vault.');
  const { hashes, migratedIds } = await existingVaultNotes(directory);
  let imported = 0;
  for (const candidate of candidates.values()) {
    const id = `agent-${candidate.contentHash}`;
    if (hashes.has(candidate.contentHash) || migratedIds.has(id)) continue;
    if (await writeDistilledNote(directory, id, candidate)) imported++;
  }
  return { imported, duplicates: candidates.size - imported };
}
