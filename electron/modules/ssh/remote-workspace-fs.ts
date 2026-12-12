import { constants as bufferConstants } from 'node:buffer';
import { posix } from 'node:path';
import { quotePosix, type SshTransport } from './connection';

export type RemoteWorkspaceExec = SshTransport['runWorkspaceCommand'];
type WorkspaceTransport = Pick<SshTransport, 'runWorkspaceCommand' | 'remoteDirectory'>;
type ExecSource = RemoteWorkspaceExec | WorkspaceTransport;

export interface RemoteDirectoryEntry {
  name: string;
  path: string;
  type: 'file' | 'dir' | 'symlink';
  size: number;
  mtimeMs: number;
}

export interface RemoteDirectoryOptions {
  /** Absolute POSIX workspace root. Relative requests are resolved against it. */
  rootDir?: string;
}

/** Adapter for an authenticated SFTP session. Times are in milliseconds. */
export interface RemoteWorkspaceSftp {
  realpath(path: string): Promise<string>;
  readdir(path: string): Promise<Omit<RemoteDirectoryEntry, 'path'>[]>;
  /** Read up to length bytes from a regular file, without following the final symlink. */
  readFilePrefix(path: string, length: number): Promise<Uint8Array>;
}

export interface RemoteFileSnippet {
  content: string;
  truncated: boolean;
}

// Structurally compatible with the renderer's DiffSummaryFile and DiffSummary.
export interface RemoteGitDiffFile {
  path: string;
  kind: 'added' | 'modified' | 'deleted' | 'renamed' | 'untracked';
  previousPath?: string;
  additions?: number;
  deletions?: number;
  binary?: boolean;
}

export interface RemoteGitDiffSummary {
  fileCount: number;
  additions: number;
  deletions: number;
  hasChanges: boolean;
  files: RemoteGitDiffFile[];
}

const DEFAULT_MAX_BYTES = 256 * 1024;
// The existing SSH transport caps command output at 64 KiB. Leave room for
// base64 expansion and the JSON receipt around each chunk.
const EXEC_READ_CHUNK = 32 * 1024;

function validatePath(path: string): void {
  if (!path || path.includes('\0') || Buffer.from(path).toString('utf8') !== path) {
    throw new Error('Invalid remote POSIX path.');
  }
}

function pathSegments(path: string): string[] {
  return path.split('/').filter((segment) => segment && segment !== '.');
}

function isWithinRoot(path: string, root: string): boolean {
  return path === root || path.startsWith(root === '/' ? '/' : root + '/');
}

function workspacePath(path: string, rootDir?: string): { path: string; root?: string } {
  validatePath(path);
  if (rootDir === undefined) return { path: posix.normalize(path).replace(/\/$/u, '') || '/' };
  validatePath(rootDir);
  if (!posix.isAbsolute(rootDir)) throw new Error('Remote workspace root must be absolute.');
  const rootSegments = pathSegments(posix.resolve('/', rootDir));
  const segments = pathSegments(path);
  if (posix.isAbsolute(path)) {
    const prefix = segments.splice(0, rootSegments.length);
    if (
      prefix.length !== rootSegments.length ||
      prefix.some((part, i) => part !== rootSegments[i])
    ) {
      throw new Error('Remote path escapes the workspace root.');
    }
  }
  const relative: string[] = [];
  for (const segment of segments) {
    if (segment === '..') {
      if (!relative.length) throw new Error('Remote path escapes the workspace root.');
      relative.pop();
    } else {
      relative.push(segment);
    }
  }
  return {
    path: '/' + [...rootSegments, ...relative].join('/'),
    root: '/' + rootSegments.join('/'),
  };
}

function transportRoot(transport: ExecSource | RemoteWorkspaceSftp): string | undefined {
  return typeof transport !== 'function' && 'runWorkspaceCommand' in transport
    ? transport.remoteDirectory
    : undefined;
}

async function runRemote(exec: ExecSource, command: string, operation: string): Promise<string> {
  const result = await (typeof exec === 'function'
    ? exec(command)
    : exec.runWorkspaceCommand(command));
  if (result.outcome !== 'exited' || result.exitCode !== 0) {
    throw new Error(`Remote ${operation} failed (${result.outcome}, exit ${result.exitCode}).`);
  }
  return result.output;
}

function pythonCommand(script: string, ...args: string[]): string {
  return ['command python3 -I -B -c', quotePosix(script), ...args.map(quotePosix)].join(' ');
}

const CHECK_PYTHON_ROOT = [
  'def check_root(path, root):',
  '    if root:',
  '        root = os.path.realpath(root)',
  '        if os.path.commonpath([os.path.realpath(path), root]) != root:',
  '            sys.exit("Remote path escapes the workspace root.")',
].join('\n');

const LIST_DIRECTORY_SCRIPT = [
  'import json, os, stat, sys',
  CHECK_PYTHON_ROOT,
  'path, root = sys.argv[1:]',
  'check_root(path, root)',
  'entries = []',
  'with os.scandir(path) as directory:',
  '    for entry in directory:',
  '        try:',
  '            info = entry.stat(follow_symlinks=False)',
  '        except FileNotFoundError:',
  '            continue',
  '        kind = {stat.S_IFREG: "file", stat.S_IFDIR: "dir", stat.S_IFLNK: "symlink"}.get(stat.S_IFMT(info.st_mode))',
  '        if kind:',
  '            entries.append(dict(name=entry.name, type=kind, size=info.st_size, mtimeMs=info.st_mtime_ns // 1000000))',
  'print(json.dumps(entries, separators=(",", ":")))',
].join('\n');

function isDirectoryEntry(entry: unknown): entry is Omit<RemoteDirectoryEntry, 'path'> {
  if (!entry || typeof entry !== 'object') return false;
  const { name, type, size, mtimeMs } = entry as Partial<RemoteDirectoryEntry>;
  return (
    typeof name === 'string' &&
    !!name &&
    name !== '.' &&
    name !== '..' &&
    !name.includes('/') &&
    !name.includes('\0') &&
    Buffer.from(name).toString('utf8') === name &&
    (type === 'file' || type === 'dir' || type === 'symlink') &&
    typeof size === 'number' &&
    Number.isSafeInteger(size) &&
    size >= 0 &&
    typeof mtimeMs === 'number' &&
    Number.isFinite(mtimeMs)
  );
}

/** List one directory, including hidden entries, with symlinks reported as leaves. */
export async function listRemoteDirectory(
  execOrSftp: ExecSource | RemoteWorkspaceSftp,
  remoteDir: string,
  options: RemoteDirectoryOptions = {}
): Promise<RemoteDirectoryEntry[]> {
  const { path, root } = workspacePath(remoteDir, options.rootDir ?? transportRoot(execOrSftp));
  let entries: unknown;
  if (typeof execOrSftp !== 'function' && 'readdir' in execOrSftp) {
    if (root) {
      const [realRoot, realDir] = await Promise.all([
        execOrSftp.realpath(root),
        execOrSftp.realpath(path),
      ]);
      if (!isWithinRoot(workspacePath(realDir).path, workspacePath(realRoot).path)) {
        throw new Error('Remote path escapes the workspace root.');
      }
      entries = await execOrSftp.readdir(realDir);
    } else {
      entries = await execOrSftp.readdir(path);
    }
  } else {
    const command = pythonCommand(LIST_DIRECTORY_SCRIPT, path, root ?? '');
    entries = JSON.parse(await runRemote(execOrSftp, command, 'directory listing'));
  }
  if (!Array.isArray(entries) || !entries.every(isDirectoryEntry)) {
    throw new Error('Invalid remote directory listing.');
  }
  return entries
    .map(({ name, type, size, mtimeMs }) => ({
      name,
      type,
      size,
      mtimeMs,
      path: posix.join(path, name),
    }))
    .sort((a, b) => comparePaths(a.name, b.name));
}

const READ_FILE_SCRIPT = [
  'import base64, json, os, stat, sys',
  CHECK_PYTHON_ROOT,
  'path, root, offset, count = sys.argv[1:]',
  'check_root(path, root)',
  'def version(info):',
  '    return ":".join(map(str, (info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns)))',
  'if not stat.S_ISREG(os.lstat(path).st_mode):',
  '    sys.exit("Remote path is not a regular file.")',
  'fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)',
  'with os.fdopen(fd, "rb") as file:',
  '    info = os.fstat(file.fileno())',
  '    if not stat.S_ISREG(info.st_mode):',
  '        sys.exit("Remote path is not a regular file.")',
  '    file.seek(int(offset))',
  '    data = file.read(int(count))',
  '    if version(os.fstat(file.fileno())) != version(info):',
  '        sys.exit("Remote file changed during the read.")',
  '    print(json.dumps([version(info), base64.b64encode(data).decode("ascii")]))',
].join('\n');

async function readExecPrefix(
  exec: ExecSource,
  path: string,
  root: string | undefined,
  length: number
): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let version: string | undefined;
  let offset = 0;
  while (offset < length) {
    const count = Math.min(length - offset, EXEC_READ_CHUNK);
    const command = pythonCommand(
      READ_FILE_SCRIPT,
      path,
      root ?? '',
      String(offset),
      String(count)
    );
    const receipt: unknown = JSON.parse(await runRemote(exec, command, 'file read'));
    if (
      !Array.isArray(receipt) ||
      receipt.length !== 2 ||
      typeof receipt[0] !== 'string' ||
      typeof receipt[1] !== 'string'
    ) {
      throw new Error('Invalid remote file response.');
    }
    const [currentVersion, encoded] = receipt;
    const chunk = Buffer.from(encoded, 'base64');
    if (chunk.length > count || chunk.toString('base64') !== encoded) {
      throw new Error('Invalid remote file response.');
    }
    if (version !== undefined && version !== currentVersion) {
      throw new Error('Remote file changed during the read.');
    }
    version = currentVersion;
    if (chunk.includes(0)) throw new Error('Remote file is binary or is not valid UTF-8.');
    chunks.push(chunk);
    offset += chunk.length;
    if (chunk.length < count) break;
  }
  return Buffer.concat(chunks, offset);
}

/** Decode a bounded UTF-8 prefix. Binary and non-UTF-8 files reject. */
export async function readRemoteFileSnippet(
  execOrSftp: ExecSource | RemoteWorkspaceSftp,
  remotePath: string,
  maxBytes = DEFAULT_MAX_BYTES
): Promise<RemoteFileSnippet> {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 0 || maxBytes >= bufferConstants.MAX_LENGTH) {
    throw new RangeError('Invalid remote file preview size.');
  }
  const { path, root } = workspacePath(remotePath, transportRoot(execOrSftp));
  const length = maxBytes + 1;
  const bytes =
    typeof execOrSftp !== 'function' && 'readFilePrefix' in execOrSftp
      ? await execOrSftp.readFilePrefix(path, length)
      : await readExecPrefix(execOrSftp, path, root, length);
  if (bytes.length > length) throw new Error('Invalid remote file response.');
  if (bytes.includes(0)) throw new Error('Remote file is binary or is not valid UTF-8.');
  const truncated = bytes.length > maxBytes;
  try {
    const content = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
      bytes.subarray(0, maxBytes),
      { stream: truncated }
    );
    return { content, truncated };
  } catch {
    throw new Error('Remote file is binary or is not valid UTF-8.');
  }
}

function comparePaths(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function gitRecords(output: string): string[] {
  if (!output) return [];
  if (!output.endsWith('\0')) throw new Error('Incomplete remote Git response.');
  return output.slice(0, -1).split('\0');
}

function gitKind(status: string): RemoteGitDiffFile['kind'] {
  if (status === '??') return 'untracked';
  if (status.includes('U') || status === 'AA' || status === 'DD') return 'modified';
  if (status.includes('D')) return 'deleted';
  if (status.includes('R')) return 'renamed';
  if (/[AC]/u.test(status)) return 'added';
  return 'modified';
}

function parseGitStatus(output: string): Map<string, RemoteGitDiffFile> {
  const records = gitRecords(output);
  const files = new Map<string, RemoteGitDiffFile>();
  for (let index = 0; index < records.length; index++) {
    const record = records[index];
    if (!/^[ MADRCUT?!]{2} /u.test(record) || record.length < 4) {
      throw new Error('Invalid remote Git status.');
    }
    const status = record.slice(0, 2);
    if (status === '!!') continue;
    const path = record.slice(3);
    const file: RemoteGitDiffFile = { path, kind: gitKind(status) };
    if (/[RC]/u.test(status)) {
      const previousPath = records[++index];
      if (!previousPath) throw new Error('Invalid remote Git rename or copy.');
      file.previousPath = previousPath;
    }
    files.set(path, file);
  }
  return files;
}

function mergeGitNumstat(output: string, files: Map<string, RemoteGitDiffFile>): void {
  const records = gitRecords(output);
  for (let index = 0; index < records.length; index++) {
    const match = /^(\d+|-)\t(\d+|-)\t(.*)$/su.exec(records[index]);
    if (!match) throw new Error('Invalid remote Git numstat.');
    const [, added, removed, normalPath] = match;
    let path = normalPath;
    if (!path) {
      // Rename or copy records use an empty path followed by source then destination.
      const previousPath = records[++index];
      path = records[++index];
      if (!previousPath || !path) throw new Error('Invalid remote Git numstat rename or copy.');
    }
    const file = files.get(path);
    if (!file) continue;
    if (added === '-' && removed === '-') {
      file.binary = true;
    } else {
      const additions = Number(added);
      const deletions = Number(removed);
      if (!Number.isSafeInteger(additions) || !Number.isSafeInteger(deletions)) {
        throw new Error('Invalid remote Git numstat counts.');
      }
      file.additions = (file.additions ?? 0) + additions;
      file.deletions = (file.deletions ?? 0) + deletions;
    }
  }
}

/** Return repo-relative paths and combined staged and unstaged line counts. */
export async function getRemoteGitDiffSummary(
  exec: ExecSource,
  remoteDir: string
): Promise<RemoteGitDiffSummary> {
  const { path } = workspacePath(remoteDir, transportRoot(exec));
  const git = `GIT_OPTIONAL_LOCKS=0 git --no-pager -c core.fsmonitor=false -C ${quotePosix(path)}`;
  const status = await runRemote(
    exec,
    `${git} status --porcelain=v1 -z --untracked-files=all --find-renames -- .`,
    'Git status'
  );
  const files = parseGitStatus(status);
  if (files.size) {
    const diff = `${git} diff --numstat -z --no-relative --find-renames --no-ext-diff --no-textconv`;
    // The existing transport permits just one command in flight.
    mergeGitNumstat(await runRemote(exec, `${diff} -- .`, 'Git diff'), files);
    mergeGitNumstat(await runRemote(exec, `${diff} --cached -- .`, 'staged Git diff'), files);
  }
  const sorted = [...files.values()].sort((a, b) => comparePaths(a.path, b.path));
  return {
    files: sorted,
    fileCount: sorted.length,
    hasChanges: sorted.length > 0,
    additions: sorted.reduce((total, file) => total + (file.additions ?? 0), 0),
    deletions: sorted.reduce((total, file) => total + (file.deletions ?? 0), 0),
  };
}
