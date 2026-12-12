import { constants } from 'node:fs';
import { isUtf8 } from 'node:buffer';
import { lstat, open, realpath } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { validateExternalNavigationUrl } from '../../shared/url-safety';
import type { OriaCoreResolvedPreviewTarget } from './service-types';

const PREVIEW_FILE_MAX_BYTES = 1_048_576;

interface PreviewFileStat {
  dev: number | bigint;
  ino: number | bigint;
  size: number;
  isFile(): boolean;
}

interface PreviewFileHandle {
  stat(): Promise<PreviewFileStat>;
  read(
    buffer: Buffer,
    offset: number,
    length: number,
    position: number
  ): Promise<{ bytesRead: number; buffer: Buffer }>;
  close(): Promise<void>;
}

interface PreviewFileSystem {
  realpath(target: string): Promise<string>;
  lstat(target: string): Promise<PreviewFileStat>;
  open(target: string, flags: number): Promise<PreviewFileHandle>;
}

const nodePreviewFileSystem: PreviewFileSystem = { realpath, lstat, open };

export type VerifiedOriaCoreWorkspaceFile =
  | { status: 'missing'; path: string }
  | {
      status: 'available';
      path: string;
      bytes: Buffer;
      byteSize: number;
      truncated: boolean;
      containsNul: boolean;
    };

const LANGUAGE_BY_EXTENSION: Record<string, string> = {
  '.c': 'c',
  '.cc': 'cpp',
  '.cpp': 'cpp',
  '.css': 'css',
  '.go': 'go',
  '.h': 'c',
  '.hpp': 'cpp',
  '.htm': 'html',
  '.html': 'html',
  '.java': 'java',
  '.js': 'javascript',
  '.cjs': 'javascript',
  '.mjs': 'javascript',
  '.json': 'json',
  '.jsonc': 'jsonc',
  '.jsx': 'jsx',
  '.md': 'markdown',
  '.mdx': 'markdown',
  '.py': 'python',
  '.rs': 'rust',
  '.sh': 'shell',
  '.bash': 'bash',
  '.zsh': 'bash',
  '.sql': 'sql',
  '.toml': 'toml',
  '.ts': 'typescript',
  '.tsx': 'tsx',
  '.txt': 'text',
  '.xml': 'xml',
  '.yaml': 'yaml',
  '.yml': 'yaml',
};

function isInside(root: string, target: string): boolean {
  const relative = path.relative(root, target);
  return (
    relative === '' ||
    (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative))
  );
}

interface PreviewPathIdentity {
  expectedRoot?: string;
  expectedTarget?: string;
}

function sameIdentity(left: PreviewFileStat, right: PreviewFileStat): boolean {
  return left.dev === right.dev && left.ino === right.ino;
}

export async function readVerifiedOriaCoreWorkspaceFile(
  cwd: string,
  targetPath: string,
  fileSystem: PreviewFileSystem = nodePreviewFileSystem,
  maximumBytes?: number,
  identity: PreviewPathIdentity = {}
): Promise<VerifiedOriaCoreWorkspaceFile> {
  const lexicalRoot = path.resolve(cwd);
  const lexicalTarget = path.resolve(lexicalRoot, targetPath);
  if (!isInside(lexicalRoot, lexicalTarget)) {
    throw new Error('Workspace file is outside the workspace.');
  }
  const realCwd = await fileSystem.realpath(cwd);
  if (identity.expectedRoot && realCwd !== identity.expectedRoot) {
    throw new Error('Workspace root identity changed before preview.');
  }

  let realTarget: string;
  try {
    realTarget = await fileSystem.realpath(lexicalTarget);
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === 'ENOENT') {
      return {
        status: 'missing',
        path: path.join(realCwd, path.relative(lexicalRoot, lexicalTarget)),
      };
    }
    throw cause;
  }
  if (!isInside(realCwd, realTarget)) {
    throw new Error('Workspace file is outside the workspace.');
  }
  if (identity.expectedTarget && realTarget !== identity.expectedTarget) {
    throw new Error('Workspace target identity changed before preview.');
  }

  const targetIdentity = await fileSystem.lstat(realTarget);
  if (!targetIdentity.isFile()) throw new Error('Workspace target must be a regular file.');

  const handle = await fileSystem.open(realTarget, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const openedIdentity = await handle.stat();
    if (!openedIdentity.isFile() || !sameIdentity(openedIdentity, targetIdentity)) {
      throw new Error('Workspace target identity changed during open.');
    }

    const readLimit = maximumBytes === undefined ? openedIdentity.size : maximumBytes + 1;
    const buffer = Buffer.alloc(Math.max(0, readLimit));
    let bytesRead = 0;
    while (bytesRead < buffer.length) {
      const read = await handle.read(buffer, bytesRead, buffer.length - bytesRead, bytesRead);
      if (read.bytesRead <= 0) break;
      bytesRead += read.bytesRead;
    }

    const afterReadIdentity = await handle.stat();
    const afterPathIdentity = await fileSystem.lstat(realTarget);
    const afterRealTarget = await fileSystem.realpath(realTarget);
    if (
      !afterReadIdentity.isFile() ||
      !afterPathIdentity.isFile() ||
      !sameIdentity(openedIdentity, afterReadIdentity) ||
      !sameIdentity(openedIdentity, afterPathIdentity) ||
      afterRealTarget !== realTarget ||
      !isInside(realCwd, afterRealTarget)
    ) {
      throw new Error('Workspace target identity changed during read.');
    }

    const truncated = maximumBytes !== undefined && bytesRead > maximumBytes;
    const visibleLength =
      maximumBytes === undefined ? bytesRead : Math.min(bytesRead, maximumBytes);
    return {
      status: 'available',
      path: realTarget,
      bytes: buffer.subarray(0, visibleLength),
      byteSize: openedIdentity.size,
      truncated,
      containsNul: buffer.subarray(0, bytesRead).includes(0),
    };
  } finally {
    await handle.close();
  }
}

export async function resolveOriaCorePreviewTarget(
  cwd: string,
  rawTarget: string,
  fileSystem: PreviewFileSystem = nodePreviewFileSystem,
  identity: PreviewPathIdentity = {}
): Promise<OriaCoreResolvedPreviewTarget> {
  const source = rawTarget.trim();
  if (!source) throw new Error('Preview target is required.');

  let parsed: URL | null = null;
  try {
    // On Windows a native drive path also parses as a URL (protocol "c:").
    parsed = path.isAbsolute(source) ? null : new URL(source);
  } catch {
    parsed = null;
  }
  if (parsed && (parsed.protocol === 'http:' || parsed.protocol === 'https:')) {
    const validation = validateExternalNavigationUrl(source, { allowLocalHttp: true });
    if (!validation.ok) throw new Error(validation.error);
    return { kind: 'url', source, label: source, url: validation.url };
  }
  if (parsed && parsed.protocol !== 'file:') {
    throw new Error(`Unsupported preview target protocol: ${parsed.protocol}`);
  }

  const targetPath = parsed ? fileURLToPath(parsed) : path.resolve(cwd, source);
  const verified = await readVerifiedOriaCoreWorkspaceFile(
    cwd,
    targetPath,
    fileSystem,
    PREVIEW_FILE_MAX_BYTES,
    identity
  );
  if (verified.status === 'missing') throw new Error('Preview file was not found or was moved.');
  const binary = verified.containsNul;
  return {
    kind: 'file',
    source,
    label: path.basename(verified.path),
    path: verified.path,
    previewKind: binary ? 'binary' : 'text',
    language: LANGUAGE_BY_EXTENSION[path.extname(verified.path).toLowerCase()] ?? 'text',
    content: binary ? '' : verified.bytes.toString('utf8'),
    byteSize: verified.byteSize,
    truncated: verified.truncated,
    utf8Valid: isUtf8(verified.bytes),
  };
}
