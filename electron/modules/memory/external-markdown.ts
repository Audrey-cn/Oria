import { constants, type BigIntStats } from 'node:fs';
import { lstat, open, opendir, realpath } from 'node:fs/promises';
import path from 'node:path';
import { pathsReferToSameLocation } from '../../shared/path-identity';
import type { KnowledgeNote } from '../../../src/types/knowledge-sources';

const MAX_NOTE_BYTES = 1024 * 1024;
const MAX_SEARCH_BYTES = 32 * MAX_NOTE_BYTES;
const MAX_ENTRIES = 20_000;
const MAX_NOTES = 5_000;
const MAX_DEPTH = 24;
const MAX_RESULTS = 250;
const noFollow = constants.O_NOFOLLOW ?? 0;

function identity(stat: BigIntStats) {
  if (!stat.ino) throw new Error('Cannot verify filesystem identity.');
  return [stat.dev, stat.ino, stat.birthtimeNs].join('-');
}

export async function directoryIdentity(folder: string): Promise<string> {
  const stat = await lstat(folder, { bigint: true });
  if (!stat.isDirectory() || !pathsReferToSameLocation(folder, await realpath(folder)))
    throw new Error('Unsafe folder.');
  return identity(stat);
}

function safeSegment(name: string) {
  return Boolean(name) && !name.startsWith('.') && !/[\\/:\0]/u.test(name) && !/[. ]$/u.test(name);
}

function markdownPath(root: string, relative: string) {
  if (
    typeof relative !== 'string' ||
    relative.length > 4096 ||
    !/\.md$/i.test(relative) ||
    relative.split('/').length > MAX_DEPTH + 1 ||
    !relative.split('/').every(safeSegment)
  )
    throw new Error('Invalid Markdown path.');
  return path.join(root, relative);
}

async function checkedFile(file: string) {
  const stat = await lstat(file, { bigint: true });
  if (
    !stat.isFile() ||
    stat.nlink !== 1n ||
    stat.size > MAX_NOTE_BYTES ||
    !pathsReferToSameLocation(file, await realpath(file))
  )
    throw new Error('Unsafe or oversized Markdown file.');
  return stat;
}

async function readText(root: string, relative: string, budget = MAX_NOTE_BYTES) {
  const file = markdownPath(root, relative);
  const before = await checkedFile(file);
  if (before.size > budget) throw new Error('Search limit reached.');
  const handle = await open(file, constants.O_RDONLY | noFollow | (constants.O_NONBLOCK ?? 0));
  try {
    const stat = await handle.stat({ bigint: true });
    if (
      !stat.isFile() ||
      stat.nlink !== 1n ||
      identity(before) !== identity(stat) ||
      stat.size !== before.size ||
      identity(await checkedFile(file)) !== identity(stat)
    )
      throw new Error('File changed during open.');
    const content = Buffer.alloc(Number(stat.size));
    let offset = 0;
    while (offset < content.length) {
      const { bytesRead } = await handle.read(content, offset, content.length - offset, offset);
      if (!bytesRead) throw new Error('Incomplete file.');
      offset += bytesRead;
    }
    const after = await handle.stat({ bigint: true });
    if (after.size !== stat.size || after.mtimeNs !== stat.mtimeNs || content.includes(0))
      throw new Error('File changed or contains binary data.');
    return new TextDecoder('utf-8', { fatal: true }).decode(content);
  } finally {
    await handle.close();
  }
}

// A metadata-only walk for previews and link resolution. Search reads bounded UTF-8 content
// only when requested, and never writes an index or follows links into another folder.
export async function scanMarkdown(root: string, query?: string) {
  const keyword = query?.trim().toLowerCase();
  const paths: string[] = [];
  let remaining = MAX_SEARCH_BYTES;
  let entries = 0;
  let count = 0;
  let partial = false;
  let finished = false;
  async function scan(directory: string, depth: number) {
    const key = await directoryIdentity(directory);
    const dir = await opendir(directory);
    for await (const item of dir) {
      if (++entries > MAX_ENTRIES || finished) {
        partial = true;
        finished = true;
        break;
      }
      if (!safeSegment(item.name) || item.isSymbolicLink()) continue;
      const file = path.join(directory, item.name);
      try {
        if (item.isDirectory()) {
          if (depth === MAX_DEPTH) partial = true;
          else await scan(file, depth + 1);
          continue;
        }
        if (!item.isFile() || !/\.md$/i.test(item.name)) continue;
        const relative = path.relative(root, file).split(path.sep).join('/');
        markdownPath(root, relative);
        const stat = await checkedFile(file);
        if (++count > MAX_NOTES) {
          partial = true;
          finished = true;
          break;
        }
        if (keyword && !relative.toLowerCase().includes(keyword)) {
          if (stat.size > remaining) {
            partial = true;
            continue;
          }
          // Charge before reading so malformed, binary or concurrently changed files
          // cannot cause an unbounded scan through repeated decode failures.
          remaining -= Number(stat.size);
          const text = await readText(root, relative, Number(stat.size));
          if (!text.toLowerCase().includes(keyword)) continue;
        }
        if (query !== undefined && paths.length === MAX_RESULTS) {
          partial = true;
          finished = true;
          break;
        }
        paths.push(relative);
      } catch {
        // An unreadable, changing or oversized note cannot block access to other notes.
        partial = true;
      }
    }
    if (key !== (await directoryIdentity(directory)))
      throw new Error('Folder changed during scan.');
  }
  await scan(root, 0);
  return { paths: paths.sort(), partial };
}

export async function readMarkdownNote(root: string, relative: string): Promise<KnowledgeNote> {
  const text = await readText(root, relative);
  const targets = new Set<string>();
  for (const match of text.matchAll(/\[\[([^[\]\r\n]{1,512})\]\]/g)) {
    const target = match[1].split(/[|#]/)[0].trim().replace(/\.md$/i, '');
    if (target && target.split('/').every(safeSegment)) targets.add(target.toLowerCase());
    if (targets.size === 64) break;
  }
  const links = new Set<string>();
  if (targets.size) {
    const { paths, partial } = await scanMarkdown(root);
    for (const target of targets) {
      const name = target + '.md';
      const sibling = path.posix.join(path.posix.dirname(relative), name);
      const exact =
        paths.find((file) => file.toLowerCase() === sibling) ??
        paths.find((file) => file.toLowerCase() === name);
      const candidates = paths.filter((file) => file.toLowerCase().endsWith('/' + name));
      const match = exact ?? (!partial && candidates.length === 1 ? candidates[0] : undefined);
      if (match && match !== relative) links.add(match);
    }
  }
  return { path: relative, text, links: [...links] };
}

// New files only. Existing notes (including index.md) never enter a write or rename path.
export async function createMarkdownNote(
  root: string,
  rootId: string,
  title: string,
  text: string
) {
  const name = typeof title === 'string' ? title.trim().replace(/\.md$/i, '') : '';
  if (
    !safeSegment(name) ||
    /[<>?"*|]|\p{Cc}/u.test(name) ||
    /^(?:index|con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(name) ||
    Buffer.byteLength(name) > 220 ||
    typeof text !== 'string' ||
    !text.trim() ||
    text.includes('\0') ||
    Buffer.byteLength(text) > MAX_NOTE_BYTES
  )
    throw new Error('Invalid Markdown note.');
  const relative = name + '.md';
  const file = markdownPath(root, relative);
  if ((await directoryIdentity(root)) !== rootId) throw new Error('Folder changed.');
  const handle = await open(
    file,
    constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | noFollow,
    0o600
  );
  try {
    const stat = await handle.stat({ bigint: true });
    if (
      (await directoryIdentity(root)) !== rootId ||
      !stat.isFile() ||
      stat.nlink !== 1n ||
      identity(stat) !== identity(await checkedFile(file))
    )
      throw new Error('File changed during creation.');
    await handle.writeFile(text, 'utf8');
    await handle.sync();
    return relative;
  } finally {
    await handle.close();
  }
}
