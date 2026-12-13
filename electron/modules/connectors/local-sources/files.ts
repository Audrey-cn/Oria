import { constants } from 'node:fs';
import { lstat, open, opendir } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';

const MAX_CONFIG_BYTES = 1024 * 1024;
const MAX_MANIFEST_BYTES = 32 * 1024;

function invalid(): never {
  throw new Error('Invalid connector source');
}

// Only home/appData are trusted roots. Check every descendant, including cache parents.
async function checkedDirectory(root: string, parts: readonly string[]) {
  if (!isAbsolute(root)) invalid();
  let path = root;
  for (const part of parts) {
    path = join(path, part);
    if (!(await lstat(path)).isDirectory()) invalid();
  }
  return path;
}

export async function readConfig(root: string, relative: string) {
  const parts = relative.split('/');
  if (parts.some((part) => !part || part === '.' || part === '..' || /[\\:]/.test(part))) invalid();
  const file = parts.pop()!;
  const path = join(await checkedDirectory(root, parts), file);
  const before = await lstat(path);
  const limit = file === '.app.json' ? MAX_MANIFEST_BYTES : MAX_CONFIG_BYTES;
  if (!before.isFile() || before.size > limit || before.nlink !== 1) invalid();
  const handle = await open(
    path,
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)
  );
  try {
    const opened = await handle.stat();
    if (
      !opened.isFile() ||
      opened.dev !== before.dev ||
      opened.ino !== before.ino ||
      opened.size !== before.size ||
      opened.ctimeMs !== before.ctimeMs
    )
      invalid();
    // Check parents again after opening, before reading from the bounded descriptor.
    await checkedDirectory(root, parts);
    const current = await lstat(path);
    if (!current.isFile() || opened.dev !== current.dev || opened.ino !== current.ino) invalid();
    const bytes = Buffer.alloc(opened.size);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset);
      if (!bytesRead) invalid();
      offset += bytesRead;
    }
    const after = await handle.stat();
    if (after.size !== before.size || after.ctimeMs !== before.ctimeMs) invalid();
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } finally {
    await handle.close();
  }
}

// Codex cache layout is fixed: marketplace/plugin/version/.app.json.
// Bound the *whole* traversal, including unrelated entries and non-directories.
export async function* codexManifests(home: string) {
  const root = ['.codex', 'plugins', 'cache'];
  let remaining = 384;
  let manifests = 96;
  async function* walk(parts: string[]): AsyncGenerator<string[]> {
    const directory = await opendir(await checkedDirectory(home, parts));
    for await (const entry of directory) {
      if (--remaining < 0) invalid();
      if (!entry.isDirectory() || !/^[a-z0-9_-][a-z0-9._-]{0,127}$/i.test(entry.name)) continue;
      const next = [...parts, entry.name];
      if (next.length < root.length + 3) yield* walk(next);
      else {
        if (--manifests < 0) invalid();
        yield next;
      }
    }
  }
  for await (const parts of walk(root)) {
    yield {
      marketplace: parts.at(-3)!,
      plugin: parts.at(-2)!,
      file: [...parts, '.app.json'].join('/'),
    };
  }
}
