import { spawn } from 'node:child_process';
import { lstatSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { Worker } from 'node:worker_threads';
import { getResourcePaths } from '../app/resources';

export interface WorkspaceContentSearchOptions {
  limit?: number;
  regex?: boolean;
  caseSensitive?: boolean;
}

interface ContentMatch {
  path: string;
  relativePath: string;
  line: number;
  column: number;
  text: string;
}

export interface WorkspaceContentSearchResult {
  ok: boolean;
  matches: ContentMatch[];
  truncated: boolean;
  error?: string;
}

const TIMEOUT_MS = 5_000;
const MAX_COLUMNS = 240;
const MAX_FILE_BYTES = 1_048_576;
const SKIP_NAMES = ['.git', 'node_modules', 'dist', 'out'];

function failure(error: string): WorkspaceContentSearchResult {
  return { ok: false, matches: [], truncated: false, error };
}

function runRipgrep(
  binary: string,
  root: string,
  query: string,
  options: WorkspaceContentSearchOptions,
  limit: number,
  deadline: number
): Promise<WorkspaceContentSearchResult | null> {
  return new Promise((resolve) => {
    const child = spawn(
      binary,
      [
        '--no-config',
        '--json',
        `--max-columns=${MAX_COLUMNS}`,
        '--max-filesize=1M',
        '--hidden',
        '--no-follow',
        ...SKIP_NAMES.flatMap((name) => ['--glob', `!${name}`]),
        ...(options.regex ? [] : ['--fixed-strings']),
        options.caseSensitive ? '--case-sensitive' : '--ignore-case',
        '-e',
        query,
        '--',
        '.',
      ],
      { cwd: root, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true }
    );
    const lines = createInterface({ input: child.stdout });
    const matches: ContentMatch[] = [];
    const timer = setTimeout(
      () => finish({ ok: true, matches, truncated: true }),
      Math.max(0, deadline - Date.now())
    );
    let done = false;
    function finish(result: WorkspaceContentSearchResult | null) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      lines.close();
      child.stdout.destroy();
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      resolve(result);
    }
    child.once('error', (error: NodeJS.ErrnoException) =>
      finish(
        ['ENOENT', 'EACCES', 'ENOEXEC'].includes(error.code ?? '')
          ? null
          : failure('Could not start ripgrep.')
      )
    );
    child.once('close', (code) =>
      finish(
        code === 0 || code === 1
          ? { ok: true, matches, truncated: false }
          : failure('Ripgrep could not search this workspace. Check the search pattern.')
      )
    );
    lines.on('error', () => finish(failure('Could not read ripgrep output.')));
    lines.on('line', (record) => {
      if (done) return;
      try {
        const { type, data } = JSON.parse(record);
        if (type !== 'match' || typeof data.path.text !== 'string') return;
        const absolute = path.resolve(root, data.path.text);
        const relative = path.relative(root, absolute);
        if (
          !relative ||
          relative === '..' ||
          relative.startsWith(`..${path.sep}`) ||
          path.isAbsolute(relative) ||
          relative.split(path.sep).some((part) => SKIP_NAMES.includes(part)) ||
          realpathSync(absolute) !== absolute
        )
          return;
        if (typeof data.lines.text !== 'string') return;
        const line = data.lines.text.replace(/\r?\n$/, '');
        if (Buffer.byteLength(line) > MAX_COLUMNS) return;
        const bytes = Buffer.from(line);
        for (const { start } of data.submatches) {
          if (matches.length === limit) {
            finish({ ok: true, matches, truncated: true });
            return;
          }
          matches.push({
            path: absolute,
            relativePath: relative.split(path.sep).join('/'),
            line: data.line_number,
            column: bytes.subarray(0, start).toString().length + 1,
            text: line,
          });
        }
      } catch {
        // The file can disappear during a search.
      }
    });
  });
}

// The fallback runs in a worker so even a pathological JavaScript regexp can
// be terminated on deadline without blocking the Electron main process.
const fallbackSource = String.raw`
  const { parentPort, workerData } = require('node:worker_threads');
  const fs = require('node:fs');
  const path = require('node:path');
  const { isUtf8 } = require('node:buffer');
  const { root, query, options, limit, skipNames, maxFileBytes, maxColumns, deadline } = workerData;
  const skipped = new Set(skipNames);
  const source = options.regex ? query : query.replace(/[.*+?^$(){}|[\]\\]/g, '\\$&');
  const pattern = new RegExp(source, options.caseSensitive ? 'gu' : 'giu');
  let found = 0;
  let visited = 0;

  function scanFile(absolute, relativePath) {
    if (fs.realpathSync(absolute) !== absolute) return false;
    const fd = fs.openSync(absolute, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) |
      (fs.constants.O_NONBLOCK ?? 0));
    try {
      const stat = fs.fstatSync(fd);
      const current = fs.lstatSync(absolute);
      if (!stat.isFile() || stat.size > maxFileBytes || current.dev !== stat.dev ||
          current.ino !== stat.ino || fs.realpathSync(absolute) !== absolute) return false;
      const bytes = Buffer.alloc(stat.size + 1);
      let length = 0;
      while (length < bytes.length) {
        const count = fs.readSync(fd, bytes, length, bytes.length - length);
        if (!count) break;
        length += count;
      }
      if (length > maxFileBytes) return false;
      const content = bytes.subarray(0, length);
      if (content.includes(0) || !isUtf8(content)) return false;
      const lines = content.toString().split(/\r?\n/);
      if (lines.at(-1) === '') lines.pop();
      for (const [index, line] of lines.entries()) {
        if (Date.now() >= deadline) return true;
        if (Buffer.byteLength(line) > maxColumns) continue;
        for (const match of line.matchAll(pattern)) {
          if (found === limit) return true;
          found++;
          parentPort.postMessage({ path: absolute, relativePath, line: index + 1, column: match.index + 1, text: line });
        }
      }
      return false;
    } finally {
      fs.closeSync(fd);
    }
  }

  function walk(directory) {
    if (fs.realpathSync(directory) !== directory) return false;
    const dir = fs.opendirSync(directory);
    try {
      for (let entry; (entry = dir.readSync());) {
        if (Date.now() >= deadline || ++visited > 60000) return true;
        if (skipped.has(entry.name)) continue;
        const absolute = path.join(directory, entry.name);
        try {
          if (entry.isDirectory() && walk(absolute)) return true;
          if (entry.isFile() && scanFile(absolute, path.relative(root, absolute).split(path.sep).join('/'))) return true;
        } catch {
          // Skip files and directories that vanished or cannot be accessed.
        }
      }
      return false;
    } finally {
      dir.closeSync();
    }
  }
  parentPort.postMessage({ done: true, truncated: walk(root) });
`;

function runFallback(
  root: string,
  query: string,
  options: WorkspaceContentSearchOptions,
  limit: number,
  deadline: number
): Promise<WorkspaceContentSearchResult> {
  return new Promise((resolve) => {
    const matches: ContentMatch[] = [];
    const worker = new Worker(fallbackSource, {
      eval: true,
      workerData: {
        root,
        query,
        options,
        limit,
        deadline,
        skipNames: SKIP_NAMES,
        maxFileBytes: MAX_FILE_BYTES,
        maxColumns: MAX_COLUMNS,
      },
    });
    const timer = setTimeout(
      () => finish({ ok: true, matches, truncated: true }),
      Math.max(0, deadline - Date.now())
    );
    let done = false;
    function finish(result: WorkspaceContentSearchResult) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      void worker.terminate();
      resolve(result);
    }
    worker.on('message', (message: ContentMatch | { done: true; truncated: boolean }) => {
      if (done) return;
      if ('done' in message) finish({ ok: true, matches, truncated: message.truncated });
      else matches.push(message);
    });
    worker.once('error', () =>
      finish(failure('Could not search this workspace. Check the search pattern.'))
    );
    worker.once('exit', () => finish(failure('Workspace search stopped unexpectedly.')));
  });
}

export async function searchWorkspaceContent(
  rootPath: string,
  query: string,
  options: WorkspaceContentSearchOptions = {}
): Promise<WorkspaceContentSearchResult> {
  if (typeof query !== 'string' || query.length > 4096 || /[\0\r\n]/.test(query)) {
    return failure('Invalid search query.');
  }
  if (!query) return { ok: true, matches: [], truncated: false };
  const limit = Number.isFinite(options.limit)
    ? Math.max(1, Math.min(500, Math.floor(options.limit!)))
    : 150;
  const deadline = Date.now() + TIMEOUT_MS;
  try {
    if (!lstatSync(rootPath).isDirectory()) return failure('Workspace root must be a directory.');
    const root = realpathSync(rootPath);
    let bundled: string | undefined;
    try {
      bundled = getResourcePaths().rg;
    } catch {
      // Electron resources are unavailable when the helper runs outside Electron.
    }
    if (bundled) {
      const bundledResult = await runRipgrep(bundled, root, query, options, limit, deadline);
      if (bundledResult) return bundledResult;
    }
    return (
      (await runRipgrep('rg', root, query, options, limit, deadline)) ??
      (await runFallback(root, query, options, limit, deadline))
    );
  } catch {
    return failure('Could not search this workspace.');
  }
}
