import { readOriaEnv } from '../shared/oria-env';
import { app, dialog, ipcMain, nativeImage, shell } from 'electron';
import { pathsReferToSameLocation } from '../shared/path-identity';
import { execFile, spawn } from 'node:child_process';
import {
  closeSync,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  realpathSync,
  renameSync,
  rmdirSync,
  unlinkSync,
} from 'node:fs';
import { isUtf8 } from 'node:buffer';
import { homedir } from 'node:os';
import * as fs from 'fs/promises';
import * as path from 'path';
import {
  searchWorkspaceContent,
  type WorkspaceContentSearchResult,
} from './workspace-content-search';
import { watchWorkspace, unwatchWorkspace } from './workspace-watch';
import { wrapIpcHandler } from './ipc-logger';
import { validateInput } from '../shared/ipc-validation';
import { z } from 'zod';
import {
  DEFAULT_LOCAL_ATTACHMENT_LIMITS,
  getLocalAttachmentStoreRoot,
  storeLocalAttachmentBytes,
} from '../modules/attachments';
import { LocalAttachmentStore } from '../core/adapters/local-attachment-store';
import type { SessionWorkspaceAuthority } from '../modules/workspace-authority/service';
import { getDefaultSessionWorkspaceAuthority } from '../modules/workspace-authority/default';
import { windowRegistryService } from '../modules/window-registry';
import { getDefaultManagedWorktreeService } from '../modules/worktree/default';
import { loggerService } from '../modules/logger';
import { resolveOriaCoreSessionCwd } from '../modules/oria-engine/session-cwd-resolver';
import { accessSessionToolWrittenPath } from '../modules/oria-engine/session-tool-written-paths';
import {
  WORKSPACE_SEARCH_MAX_FILES,
  WORKSPACE_SEARCH_SKIP_SEGMENTS,
  isWorkspaceSearchPath,
  rankWorkspaceFilePaths,
} from './workspace-file-search';
import {
  bindActiveWorkspaceRoot,
  clearActiveWorkspaceRoot,
  resolveSessionWorkspaceRoot,
  validateSessionWorkspacePath,
  validateActiveWorkspaceDeletePath,
  validateActiveWorkspacePath,
} from '../modules/workspace-fs/root-registry';

const filesystemLog = loggerService.createModuleLogger('filesystem');
const FILE_EDITOR_MAX_BYTES = 1_048_576;

interface FileNode {
  name: string;
  path: string;
  isDirectory: boolean;
  children?: FileNode[];
  isExpanded?: boolean;
}

async function buildFolderManifest(folderPath: string): Promise<string> {
  const lines = [
    '# Folder attachment',
    '',
    `Full path: ${JSON.stringify(folderPath)}`,
    '',
    'Tree (maximum depth 2, up to 120 entries; deeper folders are not expanded):',
    '',
    '```text',
    `${(path.basename(folderPath) || folderPath).replace(/\p{Cc}/gu, ' ')}/`,
  ];
  const skipped = new Set(['.git', 'node_modules', '.DS_Store']);
  let count = 0;
  let truncated = false;
  const walk = async (directory: string, depth: number, prefix: string): Promise<void> => {
    // Dirents avoid following symlinks, including links back to an ancestor.
    const entries = (await fs.readdir(directory, { withFileTypes: true }))
      .filter((entry) => !skipped.has(entry.name))
      .sort(
        (a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name)
      );
    for (const [index, entry] of entries.entries()) {
      if (count >= 120) {
        truncated = true;
        break;
      }
      count += 1;
      const last = index === entries.length - 1;
      const name = entry.name.replace(/\p{Cc}/gu, ' ');
      lines.push(
        `${prefix}${last ? '└── ' : '├── '}${name}${entry.isDirectory() ? '/' : entry.isSymbolicLink() ? ' (symlink)' : ''}`
      );
      if (entry.isDirectory() && depth < 2 && count < 120) {
        try {
          await walk(
            path.join(directory, entry.name),
            depth + 1,
            `${prefix}${last ? '    ' : '│   '}`
          );
        } catch {
          lines.push(`${prefix}${last ? '    ' : '│   '}    [unreadable directory]`);
        }
      } else if (entry.isDirectory() && depth < 2) {
        truncated = true;
      }
    }
  };
  await walk(folderPath, 1, '');
  lines.push('```');
  if (truncated) lines.push('', 'Listing truncated at 120 entries.');
  return `${lines.join('\n')}\n`;
}

const IMAGE_MIME_BY_EXTENSION: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.bmp': 'image/bmp',
  '.avif': 'image/avif',
};

function buildImagePreview(bytes: Buffer, extension: string) {
  const mimeType = IMAGE_MIME_BY_EXTENSION[extension.toLowerCase()];
  if (!mimeType) return {};
  try {
    const image = nativeImage.createFromBuffer(bytes);
    if (image.isEmpty()) return {};
    const previewDataUrl = image.resize({ width: 160 }).toDataURL();
    if (!previewDataUrl) return {};
    return { previewDataUrl, mimeType };
  } catch {
    // Un-decodable image bytes must never fail the attachment selection.
    return {};
  }
}

async function storeSelectedFileBytes(bytes: Buffer, filename: string) {
  try {
    return await storeLocalAttachmentBytes(bytes, filename);
  } catch (error) {
    if (!(error instanceof Error) || !error.message.startsWith('Unsupported attachment type:')) {
      throw error;
    }
    // Explicit picker selections accept arbitrary formats. Keep this policy local:
    // clipboard/vision validation and the shared store's defaults stay intact.
    return new LocalAttachmentStore(getLocalAttachmentStoreRoot(), {
      ...DEFAULT_LOCAL_ATTACHMENT_LIMITS,
      allowedMimes: undefined,
    }).put(bytes, filename);
  }
}

async function readDirectory(dirPath: string, projectListing = false): Promise<FileNode[]> {
  try {
    const entries = await fs.readdir(dirPath, { withFileTypes: true });
    const nodes: FileNode[] = [];

    for (const entry of entries) {
      const fullPath = path.join(dirPath, entry.name);
      if (projectListing ? entry.name !== '.git' : !entry.name.startsWith('.')) {
        nodes.push({
          name: entry.name,
          path: fullPath,
          isDirectory: entry.isDirectory(),
        });
      }
    }

    nodes.sort((a, b) => {
      if (a.isDirectory && !b.isDirectory) return -1;
      if (!a.isDirectory && b.isDirectory) return 1;
      return a.name.localeCompare(b.name);
    });

    return nodes;
  } catch (error) {
    if (projectListing) throw error;
    return [];
  }
}

/**
 * Official Hermes Desktop rename rules (F12): the new name must be non-empty,
 * must not be '.' or '..', and must not contain a path separator. With the
 * same-parent destination rule this guarantees a rename never leaves the
 * source's directory.
 */
export function isValidRenameTargetName(name: string): boolean {
  return (
    name.length > 0 && name !== '.' && name !== '..' && !name.includes('/') && !name.includes('\\')
  );
}

/** Injectable fs seam for `findGitRoot` — the official `fsImpl` parameter. */
export interface GitRootFs {
  existsSync: (target: string) => boolean;
}

const defaultGitRootFs: GitRootFs = { existsSync };

/**
 * Official Hermes Desktop git-root walk (F23, git-root.ts): walk up from
 * `start` and return the first directory containing a `.git` entry. Stops at
 * the filesystem root (`dirname(dir) === dir`) or after 50 hops; any
 * `existsSync` throw returns null (official catch → null).
 */
export function findGitRoot(start: string, fsImpl: GitRootFs = defaultGitRootFs): string | null {
  let dir = start;

  for (let hops = 0; hops < 50; hops += 1) {
    try {
      if (fsImpl.existsSync(path.join(dir, '.git'))) {
        return dir;
      }
    } catch {
      return null;
    }

    const parent = path.dirname(dir);

    if (parent === dir) {
      return null;
    }

    dir = parent;
  }

  return null;
}

// Repo-wide `@` file search: bounded, ignore-aware, no shell.
const WORKSPACE_SEARCH_MAX_VISITED = 60_000;
const WORKSPACE_SEARCH_CACHE_MS = 5_000;
const workspaceSearchCache = new Map<string, { at: number; files: string[] }>();

function runProgram(command: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(command, args, { maxBuffer: 8 * 1024 * 1024 }, (error, stdout) => {
      if (error) reject(error);
      else resolve(stdout);
    });
  });
}

async function walkWorkspaceFilePaths(root: string): Promise<string[]> {
  const files: string[] = [];
  const pending = [root];
  let visited = 0;
  while (pending.length > 0 && files.length < WORKSPACE_SEARCH_MAX_FILES) {
    const directory = pending.pop() as string;
    let entries: import('node:fs').Dirent[];
    try {
      entries = await fs.readdir(directory, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      visited += 1;
      if (entry.isSymbolicLink()) continue;
      const absolute = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        if (!entry.name.startsWith('.') && !WORKSPACE_SEARCH_SKIP_SEGMENTS.has(entry.name)) {
          pending.push(absolute);
        }
      } else {
        files.push(path.relative(root, absolute).replaceAll(path.sep, '/'));
      }
      if (visited >= WORKSPACE_SEARCH_MAX_VISITED) return files;
    }
  }
  return files;
}

/**
 * Git's own ignore rules keep tracked + untracked (non-ignored) files only.
 * shortcut: the first uncached `git ls-files` can exceed 30ms on huge repos;
 * the 5s cache keeps every subsequent keystroke query fast.
 */
async function listWorkspaceSearchPaths(root: string): Promise<string[]> {
  const cached = workspaceSearchCache.get(root);
  if (cached && Date.now() - cached.at < WORKSPACE_SEARCH_CACHE_MS) return cached.files;
  let files: string[];
  try {
    const stdout = await runProgram('git', [
      '-C',
      root,
      'ls-files',
      '--cached',
      '--others',
      '--exclude-standard',
      '-z',
    ]);
    files = stdout.split('\0').filter(Boolean);
  } catch {
    files = await walkWorkspaceFilePaths(root);
  }
  const filtered = files.filter(isWorkspaceSearchPath).slice(0, WORKSPACE_SEARCH_MAX_FILES);
  workspaceSearchCache.set(root, { at: Date.now(), files: filtered });
  return filtered;
}

type EditorName = 'vscode' | 'cursor' | 'antigravity' | 'zed';
const EDITOR_BINARIES: Record<EditorName, string[]> = {
  vscode: ['code', '/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code'],
  cursor: ['cursor', '/Applications/Cursor.app/Contents/Resources/app/bin/cursor'],
  antigravity: ['agy', '/Applications/Antigravity.app/Contents/Resources/app/bin/antigravity'],
  zed: ['zed', '/Applications/Zed.app/Contents/MacOS/cli'],
};
const EDITOR_AUTO_ORDER: EditorName[] = ['vscode', 'cursor', 'antigravity', 'zed'];

/** `spawn` (never a shell) so an editor path can never become an argv injection. */
function launchDetached(command: string, args: string[]): Promise<boolean> {
  return new Promise((resolve) => {
    const child = spawn(command, args, { detached: true, stdio: 'ignore', shell: false });
    child.once('spawn', () => {
      child.unref();
      resolve(true);
    });
    child.once('error', () => resolve(false));
  });
}

function isWithinPath(root: string, target: string): boolean {
  const relative = path.relative(root, target);
  return relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

// Reserve the destination exclusively before POSIX rename, which otherwise
// overwrites existing files and empty directories. Windows refuses to replace
// a directory with another directory, so it needs no directory reservation.
function moveWithoutReplacing(source: string, destination: string, directory: boolean): void {
  if (directory && process.platform === 'win32') {
    renameSync(source, destination);
    return;
  }
  if (directory) mkdirSync(destination);
  else closeSync(openSync(destination, 'wx'));
  const reservation = lstatSync(destination);
  try {
    renameSync(source, destination);
  } catch (error) {
    try {
      const current = lstatSync(destination);
      if (current.dev === reservation.dev && current.ino === reservation.ino) {
        if (directory) rmdirSync(destination);
        else unlinkSync(destination);
      }
    } catch {
      // Preserve the original error if the reservation was removed or changed.
    }
    throw error;
  }
}

export function registerFilesystemIpcHandlers(
  options: { workspaceAuthority?: Pick<SessionWorkspaceAuthority, 'resolve'> } = {}
) {
  const workspaceAuthority = options.workspaceAuthority ?? getDefaultSessionWorkspaceAuthority();

  // An explicit session uses its main-owned project binding even when another
  // project's tab is active in this window.
  const scopedRoot = (event: Electron.IpcMainInvokeEvent, sessionId?: string) => {
    if (event.sender.isDestroyed?.() === true) return null;
    if (
      sessionId !== undefined &&
      (typeof sessionId !== 'string' ||
        !sessionId.trim() ||
        !windowRegistryService.isSessionAuthorized(event.sender.id, sessionId))
    )
      return null;
    const root =
      sessionId === undefined
        ? validateActiveWorkspacePath(event.sender, '.')
        : resolveSessionWorkspaceRoot(event.sender, sessionId);
    try {
      return root && pathsReferToSameLocation(realpathSync(root), root) ? root : null;
    } catch {
      return null;
    }
  };

  const scopedPath = async (
    event: Electron.IpcMainInvokeEvent,
    target: string,
    sessionId?: string
  ) => {
    if (typeof target !== 'string' || !target.trim() || target.includes('\0')) return null;
    const root = scopedRoot(event, sessionId);
    if (!root) return null;
    if (sessionId === undefined) return validateActiveWorkspacePath(event.sender, target);
    const safePath = await validateSessionWorkspacePath(event.sender, sessionId, target);
    return safePath && scopedRoot(event, sessionId) === root && isWithinPath(root, safePath)
      ? safePath
      : null;
  };

  const scopedDeletePath = async (
    event: Electron.IpcMainInvokeEvent,
    target: string,
    sessionId?: string
  ) => {
    if (typeof target !== 'string' || !target.trim() || target.includes('\0')) return null;
    const root = scopedRoot(event, sessionId);
    if (!root) return null;
    if (sessionId === undefined) return validateActiveWorkspaceDeletePath(event.sender, target);
    const lexical = path.resolve(root, target);
    const parent = await scopedPath(event, path.dirname(lexical), sessionId);
    const resolved = await scopedPath(event, lexical, sessionId);
    // Preserve the leaf name when it is an in-workspace symlink. Unlink,
    // rename and trash must operate on the link rather than its target.
    return parent && resolved && scopedRoot(event, sessionId) === root
      ? path.join(parent, path.basename(lexical))
      : null;
  };

  const scopedWritePath = async (
    event: Electron.IpcMainInvokeEvent,
    target: string,
    sessionId?: string
  ) => {
    const projectPath = await scopedPath(event, target, sessionId);
    if (projectPath || sessionId === undefined) return projectPath;
    if (
      typeof sessionId !== 'string' ||
      !sessionId.trim() ||
      target.split(/[\\/]/).includes('..') ||
      event.sender.isDestroyed?.() === true ||
      !windowRegistryService.isSessionAuthorized(event.sender.id, sessionId) ||
      resolveSessionWorkspaceRoot(event.sender, sessionId) !== null
    )
      return null;
    // Successful managed previews register the exact file in this main-owned
    // allowlist. Pair that capability with the backend's canonical managed
    // work layout; arbitrary legacy cwd values and external products grant no
    // write authority. Projectless saves never expand the project tree scope.
    const cwd = await resolveOriaCoreSessionCwd(event.sender, sessionId);
    const override = readOriaEnv('PROJECTLESS_ROOT');
    let outputBase = override;
    if (outputBase === undefined) {
      let documents: string;
      try {
        documents = app.getPath('documents');
      } catch {
        documents = path.join(homedir(), 'Documents');
      }
      outputBase = path.join(documents, 'Oria');
    }
    const base =
      override ??
      (process.platform === 'win32'
        ? path.join(process.env.LOCALAPPDATA || app.getPath('userData'), 'Oria', 'work')
        : outputBase);
    if (!cwd || !path.isAbsolute(cwd) || !path.isAbsolute(base) || !path.isAbsolute(outputBase))
      return null;
    const components = path.relative(base, cwd).split(path.sep);
    if (
      components.length !== 3 ||
      !/^\d{4}-\d{2}-\d{2}$/.test(components[0]) ||
      !/^chat-[A-Za-z0-9][A-Za-z0-9._-]*$/.test(components[1]) ||
      components[2] !== 'work'
    )
      return null;
    try {
      const parent = path.dirname(cwd);
      const outputParent = path.join(outputBase, components[0], components[1]);
      const outputs = path.join(outputParent, 'outputs');
      const stats = await Promise.all(
        [base, parent, cwd, outputBase, outputParent, outputs].map((directory) =>
          fs.lstat(directory)
        )
      );
      if (!stats.every((stat) => stat.isDirectory())) return null;
      const [
        canonicalBase,
        canonicalParent,
        root,
        canonicalOutputBase,
        canonicalOutputParent,
        canonicalOutputs,
      ] = await Promise.all(
        [base, parent, cwd, outputBase, outputParent, outputs].map((directory) =>
          fs.realpath(directory)
        )
      );
      if (
        !pathsReferToSameLocation(
          canonicalParent,
          path.join(canonicalBase, components[0], components[1])
        ) ||
        !pathsReferToSameLocation(root, path.join(canonicalParent, 'work')) ||
        !pathsReferToSameLocation(
          canonicalOutputParent,
          path.join(canonicalOutputBase, components[0], components[1])
        ) ||
        !pathsReferToSameLocation(canonicalOutputs, path.join(canonicalOutputParent, 'outputs')) ||
        !pathsReferToSameLocation(path.resolve(cwd), root)
      )
        return null;
      const safePath = await validateSessionWorkspacePath(event.sender, sessionId, target);
      if (!safePath) return null;
      const relative = path.relative(root, safePath);
      if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative))
        return null;
      const access = accessSessionToolWrittenPath(sessionId, safePath, cwd);
      if (access.status !== 'allowed' || !pathsReferToSameLocation(access.path, safePath))
        return null;
      const currentCwd = await resolveOriaCoreSessionCwd(event.sender, sessionId);
      const currentRoot = await fs.realpath(cwd);
      return event.sender.isDestroyed?.() !== true &&
        windowRegistryService.isSessionAuthorized(event.sender.id, sessionId) &&
        resolveSessionWorkspaceRoot(event.sender, sessionId) === null &&
        currentCwd !== null &&
        pathsReferToSameLocation(currentCwd, cwd) &&
        pathsReferToSameLocation(currentRoot, root)
        ? safePath
        : null;
    } catch {
      return null;
    }
  };

  ipcMain.handle(
    'filesystem:activate-session-workspace',
    wrapIpcHandler('filesystem:activate-session-workspace', async (event, sessionId: unknown) => {
      clearActiveWorkspaceRoot(event.sender);
      if (typeof sessionId !== 'string' || !sessionId.trim()) {
        return { ok: false, error: 'Invalid session id.' };
      }
      if (
        event.sender.isDestroyed?.() === true ||
        !windowRegistryService.isSessionAuthorized(event.sender.id, sessionId)
      ) {
        return { ok: false, error: 'Unauthorized session access.' };
      }
      try {
        const resolved = await workspaceAuthority.resolve(sessionId);
        if (resolved.workspaceRoot) {
          await bindActiveWorkspaceRoot(event.sender, resolved.workspaceRoot);
        }
        return { ok: true, workspaceKind: resolved.workspaceKind };
      } catch (error) {
        return {
          ok: false,
          error: error instanceof Error ? error.message : 'Workspace activation failed.',
        };
      }
    })
  );

  ipcMain.handle(
    'filesystem:selectWorkspace',
    wrapIpcHandler('filesystem:selectWorkspace', async (event) => {
      const result = await dialog.showOpenDialog({
        properties: ['openDirectory', 'createDirectory'],
        title: 'Select workspace',
      });

      if (!result.canceled && result.filePaths.length > 0) {
        await bindActiveWorkspaceRoot(event.sender, path.resolve(result.filePaths[0]));
        return result.filePaths[0];
      }
      return null;
    })
  );

  ipcMain.handle(
    'filesystem:closeWorkspace',
    wrapIpcHandler('filesystem:closeWorkspace', async (event) => {
      clearActiveWorkspaceRoot(event.sender);
      return { success: true };
    })
  );

  ipcMain.handle(
    'filesystem:selectFiles',
    wrapIpcHandler('filesystem:selectFiles', async () => {
      const result = await dialog.showOpenDialog({
        properties: ['openFile', 'openDirectory', 'multiSelections'],
        title: 'Select files or folders',
        filters: [{ name: 'All files', extensions: ['*'] }],
      });

      if (!result.canceled && result.filePaths.length > 0) {
        const attachments: Array<{
          id: string;
          filename: string;
          previewDataUrl?: string;
          mimeType?: string;
        }> = [];
        const rejected: Array<{
          path: string;
          reason: 'too-large' | 'read-error';
          message: string;
        }> = [];
        for (const filePath of result.filePaths) {
          try {
            const file = await fs.stat(filePath);
            if (file.isDirectory()) {
              const folderPath = path.resolve(filePath);
              const folderName = path.basename(folderPath) || 'root';
              const manifest = await buildFolderManifest(folderPath);
              const attachmentRef = await storeLocalAttachmentBytes(
                Buffer.from(manifest, 'utf8'),
                folderName + '.folder.md'
              );
              attachments.push({ id: attachmentRef.id, filename: folderName + '/' });
              continue;
            }
            if (!file.isFile()) continue;
            if (
              DEFAULT_LOCAL_ATTACHMENT_LIMITS.maxBytes !== undefined &&
              file.size > DEFAULT_LOCAL_ATTACHMENT_LIMITS.maxBytes
            ) {
              rejected.push({
                path: filePath,
                reason: 'too-large',
                message: `File exceeds the ${DEFAULT_LOCAL_ATTACHMENT_LIMITS.maxBytes}-byte attachment limit.`,
              });
              continue;
            }
            const filename = path.basename(filePath);
            const bytes = await fs.readFile(filePath);
            const attachmentRef = await storeSelectedFileBytes(bytes, filename);
            attachments.push({
              id: attachmentRef.id,
              filename,
              ...buildImagePreview(bytes, path.extname(filename)),
            });
          } catch (error) {
            rejected.push({
              path: filePath,
              reason: 'read-error',
              message: error instanceof Error ? error.message : String(error),
            });
          }
        }
        // Keep the picker array contract used by existing renderer callers. Report
        // omitted paths through structured logs instead of silently dropping them.
        if (rejected.length > 0) {
          filesystemLog.warn('[filesystem:selectFiles] Attachments rejected', { rejected });
        }
        return attachments;
      }
      return [];
    })
  );

  ipcMain.handle(
    'filesystem:saveClipboardFile',
    wrapIpcHandler(
      'filesystem:saveClipboardFile',
      async (_event, fileName: string, base64Data: string) => {
        const fileNameCheck = validateInput(z.string(), fileName);
        if (!fileNameCheck.ok) return fileNameCheck;
        const base64Check = validateInput(z.string(), base64Data);
        if (!base64Check.ok) return base64Check;
        try {
          const safeName = path.basename(fileName).replace(/[^a-zA-Z0-9._-]/g, '_') || 'attachment';
          const attachmentRef = await storeLocalAttachmentBytes(
            Buffer.from(base64Data, 'base64'),
            safeName
          );
          return {
            success: true,
            filePath: attachmentRef.id,
            attachmentId: attachmentRef.id,
            attachmentRef,
          };
        } catch (error) {
          return {
            success: false,
            error: error instanceof Error ? error.message : 'Unknown error',
          };
        }
      }
    )
  );

  ipcMain.handle(
    'filesystem:readDirectory',
    wrapIpcHandler(
      'filesystem:readDirectory',
      async (event, dirPath: string, sessionId?: string) => {
        const safePath = await scopedPath(event, dirPath, sessionId);
        if (!safePath) {
          if (sessionId !== undefined) throw new Error('Directory path is outside the workspace.');
          return [];
        }
        return await readDirectory(safePath, sessionId !== undefined);
      }
    )
  );

  ipcMain.handle(
    'filesystem:readFile',
    wrapIpcHandler('filesystem:readFile', async (event, filePath: string, sessionId?: string) => {
      const safePath = await scopedPath(event, filePath, sessionId);
      if (!safePath) return { success: false, error: 'File path is outside the workspace.' };
      try {
        const content = await fs.readFile(safePath, 'utf-8');
        return { success: true, content };
      } catch (error) {
        return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
      }
    })
  );

  ipcMain.handle(
    'filesystem:writeFile',
    wrapIpcHandler(
      'filesystem:writeFile',
      async (
        event,
        filePath: string,
        content: string,
        sessionId?: string,
        options?: { createOnly?: boolean }
      ) => {
        const filePathCheck = validateInput(z.string(), filePath);
        if (!filePathCheck.ok) return filePathCheck;
        const contentCheck = validateInput(z.string(), content);
        if (!contentCheck.ok) return contentCheck;
        const optionsCheck = validateInput(
          z.object({ createOnly: z.boolean().optional() }).strict().optional(),
          options
        );
        if (!optionsCheck.ok) return optionsCheck;
        const safePath = await scopedWritePath(event, filePath, sessionId);
        if (!safePath) return { success: false, error: 'File path is outside the workspace.' };
        try {
          if (optionsCheck.data?.createOnly) {
            // Explorer creation must not truncate a file that another writer
            // created after its directory read. Exclusive creation is atomic;
            // explicit session scope uses the same realpath/ownership guards.
            await fs.writeFile(safePath, content, { encoding: 'utf-8', flag: 'wx' });
          } else if (sessionId === undefined) {
            // Preserve the legacy create-file contract for existing callers.
            await fs.writeFile(safePath, content, 'utf-8');
          } else {
            // The editor saves existing regular files only. Open without truncating
            // first, refuse symlink replacement, then revalidate scope and identity
            // before mutating the pinned descriptor. A deleted file is not recreated.
            const file = await fs.open(
              safePath,
              fs.constants.O_RDWR | (fs.constants.O_NOFOLLOW ?? 0)
            );
            try {
              const opened = await file.stat();
              const confirmed = await scopedWritePath(event, filePath, sessionId);
              const current = confirmed === safePath ? await fs.stat(safePath) : null;
              if (
                !opened.isFile() ||
                !current ||
                opened.ino !== current.ino ||
                opened.dev !== current.dev
              ) {
                return { success: false, error: 'File changed or is outside the workspace.' };
              }
              // Preview metadata can be stale. Verify the pinned original bytes
              // before replacement so a legacy encoding or newly-binary file is
              // never silently rewritten through UTF-8 replacement characters.
              if (opened.size > FILE_EDITOR_MAX_BYTES) {
                return { success: false, error: 'File exceeds the complete text preview limit.' };
              }
              const originalBuffer = Buffer.alloc(FILE_EDITOR_MAX_BYTES + 1);
              let originalLength = 0;
              while (originalLength < originalBuffer.length) {
                const read = await file.read(
                  originalBuffer,
                  originalLength,
                  originalBuffer.length - originalLength,
                  originalLength
                );
                if (read.bytesRead <= 0) break;
                originalLength += read.bytesRead;
              }
              if (originalLength > FILE_EDITOR_MAX_BYTES) {
                return { success: false, error: 'File exceeds the complete text preview limit.' };
              }
              const original = originalBuffer.subarray(0, originalLength);
              if (!isUtf8(original) || original.includes(0)) {
                return {
                  success: false,
                  error: 'File is not UTF-8 text and cannot be edited safely.',
                };
              }
              if ((await scopedWritePath(event, filePath, sessionId)) !== safePath) {
                return { success: false, error: 'File changed or is outside the workspace.' };
              }
              const afterRead = await fs.stat(safePath);
              if (afterRead.ino !== opened.ino || afterRead.dev !== opened.dev) {
                return { success: false, error: 'File changed before saving.' };
              }
              const bytes = Buffer.from(content, 'utf-8');
              let offset = 0;
              while (offset < bytes.length) {
                const written = await file.write(bytes, offset, bytes.length - offset, offset);
                if (written.bytesWritten <= 0) throw new Error('Unable to finish saving file.');
                offset += written.bytesWritten;
              }
              await file.truncate(bytes.length);
            } finally {
              await file.close();
            }
          }
          return { success: true };
        } catch (error) {
          return {
            success: false,
            error: error instanceof Error ? error.message : 'Unknown error',
          };
        }
      }
    )
  );

  ipcMain.handle(
    'filesystem:deleteFile',
    wrapIpcHandler('filesystem:deleteFile', async (event, filePath: string, sessionId?: string) => {
      const filePathCheck = validateInput(z.string(), filePath);
      if (!filePathCheck.ok) return filePathCheck;
      const safePath = await scopedDeletePath(event, filePath, sessionId);
      if (!safePath) return { success: false, error: 'File path is outside the workspace.' };
      try {
        await fs.unlink(safePath);
        return { success: true };
      } catch (error) {
        return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
      }
    })
  );

  // F12 trash/rename — official Hermes Desktop parity (oriaCore:fs:rename / oriaCore:fs:trash).
  ipcMain.handle(
    'filesystem:renamePath',
    wrapIpcHandler(
      'filesystem:renamePath',
      async (event, targetPath: string, newName: string, sessionId?: string) => {
        const targetPathCheck = validateInput(z.string(), targetPath);
        if (!targetPathCheck.ok) return targetPathCheck;
        const newNameCheck = validateInput(z.string(), newName);
        if (!newNameCheck.ok) return newNameCheck;
        const src = targetPath.trim();
        const name = newName.trim();
        if (!src || !isValidRenameTargetName(name)) {
          return { success: false, error: 'Invalid rename' };
        }
        // Workspace scoping validates the SOURCE; the same-parent destination
        // rule below then keeps dst inside the workspace automatically.
        const safeSrc = await scopedDeletePath(event, src, sessionId);
        if (!safeSrc) return { success: false, error: 'File path is outside the workspace.' };
        const dst = path.join(path.dirname(safeSrc), name);
        if (dst === safeSrc) return { success: true, path: dst };
        try {
          await fs.access(dst);
          return { success: false, error: `"${name}" already exists` };
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
            return { success: false, error: 'Cannot check rename destination.' };
          }
          // access follows symlinks. Also reject an existing dangling link.
          if (lstatSync(dst, { throwIfNoEntry: false })) {
            return { success: false, error: `"${name}" already exists` };
          }
        }
        try {
          await fs.rename(safeSrc, dst);
          return { success: true, path: dst };
        } catch (error) {
          return {
            success: false,
            error: error instanceof Error ? error.message : 'Unknown error',
          };
        }
      }
    )
  );

  ipcMain.handle(
    'filesystem:trashPath',
    wrapIpcHandler(
      'filesystem:trashPath',
      async (event, targetPath: string, sessionId?: string) => {
        const targetPathCheck = validateInput(z.string(), targetPath);
        if (!targetPathCheck.ok) return targetPathCheck;
        const target = targetPath.trim();
        if (!target) return { success: false, error: 'Invalid delete' };
        const safeTarget = await scopedDeletePath(event, target, sessionId);
        if (!safeTarget) return { success: false, error: 'File path is outside the workspace.' };
        try {
          await shell.trashItem(safeTarget);
          return { success: true };
        } catch (error) {
          return {
            success: false,
            error: error instanceof Error ? error.message : 'Unknown error',
          };
        }
      }
    )
  );

  // F23 git root — official Hermes Desktop parity (oriaCore:fs:gitRoot).
  // Hardening adaptation: the official resolves ANY requested path via
  // resolveRequestedPathForIpc; New CC scopes the query to the sender's
  // active workspace with the read-style validator. Validation failure and
  // out-of-workspace paths resolve null (fail-closed), matching the official
  // catch → null shape. Returns the raw `string | null` read contract.
  ipcMain.handle(
    'filesystem:gitRoot',
    wrapIpcHandler('filesystem:gitRoot', async (event, startPath: string) => {
      const startPathCheck = validateInput(z.string(), startPath);
      if (!startPathCheck.ok) return null;
      const start = startPathCheck.data.trim();
      if (!start) return null;
      const safePath = validateActiveWorkspacePath(event.sender, start);
      if (!safePath) return null;
      try {
        const stats = await fs.stat(safePath);
        const walkStart = stats.isDirectory() ? safePath : path.dirname(safePath);
        return findGitRoot(walkStart);
      } catch {
        return findGitRoot(safePath);
      }
    })
  );

  ipcMain.handle(
    'filesystem:createDirectory',
    wrapIpcHandler(
      'filesystem:createDirectory',
      async (event, dirPath: string, sessionId?: string) => {
        const dirPathCheck = validateInput(z.string(), dirPath);
        if (!dirPathCheck.ok) return dirPathCheck;
        const safePath = await scopedPath(event, dirPath, sessionId);
        if (!safePath) return { success: false, error: 'Directory path is outside the workspace.' };
        try {
          await fs.mkdir(safePath, { recursive: true });
          return { success: true };
        } catch (error) {
          return {
            success: false,
            error: error instanceof Error ? error.message : 'Unknown error',
          };
        }
      }
    )
  );

  ipcMain.handle(
    'filesystem:movePath',
    wrapIpcHandler(
      'filesystem:movePath',
      async (event, sourcePath: string, destinationDir: string, sessionId?: string) => {
        const root = scopedRoot(event, sessionId);
        const source = await scopedDeletePath(event, sourcePath, sessionId);
        const directory = await scopedPath(event, destinationDir, sessionId);
        if (
          !root ||
          !source ||
          !directory ||
          source === root ||
          scopedRoot(event, sessionId) !== root ||
          !isWithinPath(root, source) ||
          !isWithinPath(root, directory)
        ) {
          return { ok: false, error: 'Move paths must be inside the workspace.' };
        }
        if (isWithinPath(source, directory)) {
          return { ok: false, error: 'Cannot move a path into itself.' };
        }
        const destination = path.join(directory, path.basename(source));
        if (destination === source) return { ok: false, error: 'Move destination already exists.' };
        try {
          const sourceStat = lstatSync(source);
          if (
            (!sourceStat.isFile() && !sourceStat.isDirectory()) ||
            !pathsReferToSameLocation(realpathSync(source), source) ||
            !pathsReferToSameLocation(realpathSync(directory), directory) ||
            !lstatSync(directory).isDirectory()
          ) {
            return { ok: false, error: 'Invalid move source or destination directory.' };
          }
          moveWithoutReplacing(source, destination, sourceStat.isDirectory());
          return { ok: true, newPath: destination };
        } catch (error) {
          return {
            ok: false,
            error:
              (error as NodeJS.ErrnoException).code === 'EEXIST'
                ? 'Move destination already exists.'
                : 'Could not move this path.',
          };
        }
      }
    )
  );

  ipcMain.handle(
    'filesystem:searchContent',
    wrapIpcHandler(
      'filesystem:searchContent',
      async (
        event,
        rootPath: string,
        query: unknown,
        options: unknown,
        sessionId?: string
      ): Promise<WorkspaceContentSearchResult> => {
        const optionsCheck = validateInput(
          z
            .object({
              limit: z.number().optional(),
              regex: z.boolean().optional(),
              caseSensitive: z.boolean().optional(),
              sessionId: z.string().optional(),
            })
            .strict()
            .optional(),
          options
        );
        const invalid: WorkspaceContentSearchResult = {
          ok: false,
          matches: [],
          truncated: false,
          error: 'Invalid workspace search request.',
        };
        if (!optionsCheck.ok || typeof query !== 'string') return invalid;
        const { sessionId: optionSessionId, ...searchOptions } = optionsCheck.data ?? {};
        if (
          sessionId !== undefined &&
          optionSessionId !== undefined &&
          sessionId !== optionSessionId
        )
          return invalid;
        const scope = sessionId === undefined ? optionSessionId : sessionId;
        const root = scopedRoot(event, scope);
        if (!root || (await scopedPath(event, rootPath, scope)) !== root) return invalid;
        return searchWorkspaceContent(root, query, searchOptions);
      }
    )
  );

  ipcMain.handle(
    'filesystem:watchWorkspace',
    wrapIpcHandler(
      'filesystem:watchWorkspace',
      async (event, rootPath: string, sessionId?: string) => {
        const root = scopedRoot(event, sessionId);
        if (!root || (await scopedPath(event, rootPath, sessionId)) !== root) {
          return { ok: false, error: 'Unauthorized workspace root.' };
        }
        return watchWorkspace(event.sender, root, () => scopedRoot(event, sessionId) === root);
      }
    )
  );

  ipcMain.handle(
    'filesystem:unwatchWorkspace',
    wrapIpcHandler('filesystem:unwatchWorkspace', (event, watchId: unknown) =>
      unwatchWorkspace(event.sender, watchId)
    )
  );

  ipcMain.handle(
    'filesystem:saveFile',
    wrapIpcHandler('filesystem:saveFile', async (_event, defaultPath: string, content: string) => {
      const defaultPathCheck = validateInput(z.string(), defaultPath);
      if (!defaultPathCheck.ok) return defaultPathCheck;
      const contentCheck = validateInput(z.string(), content);
      if (!contentCheck.ok) return contentCheck;
      try {
        const result = await dialog.showSaveDialog({
          defaultPath,
          filters: [
            { name: 'Markdown', extensions: ['md'] },
            { name: 'Text', extensions: ['txt'] },
            { name: 'All files', extensions: ['*'] },
          ],
        });

        if (!result.canceled && result.filePath) {
          await fs.writeFile(result.filePath, content, 'utf-8');
          return { success: true, filePath: result.filePath };
        }
        return { success: false, canceled: true };
      } catch (error) {
        return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
      }
    })
  );

  ipcMain.handle(
    'filesystem:searchWorkspaceFiles',
    wrapIpcHandler(
      'filesystem:searchWorkspaceFiles',
      async (
        event,
        rootPath: string,
        query: string,
        limit?: number,
        sessionId?: string
      ): Promise<{
        ok: boolean;
        files?: Array<{ relativePath: string; isDirectory: false }>;
        error?: string;
      }> => {
        const rootCheck = validateInput(z.string(), rootPath);
        if (!rootCheck.ok) return { ok: false, error: 'Invalid workspace root.' };
        const queryCheck = validateInput(z.string(), typeof query === 'string' ? query : '');
        if (!queryCheck.ok) return { ok: false, error: 'Invalid search query.' };
        if (sessionId !== undefined && typeof sessionId !== 'string') {
          return { ok: false, error: 'Invalid session id.' };
        }
        const requestedRoot = path.resolve(rootCheck.data);
        let safeRoot: string | null;
        if (typeof sessionId === 'string' && sessionId.trim()) {
          if (
            event.sender.isDestroyed?.() === true ||
            !windowRegistryService.isSessionAuthorized(event.sender.id, sessionId.trim())
          ) {
            return { ok: false, error: 'Unauthorized session access.' };
          }
          safeRoot = await validateSessionWorkspacePath(
            event.sender,
            sessionId.trim(),
            requestedRoot
          );
        } else {
          safeRoot = validateActiveWorkspacePath(event.sender, requestedRoot);
        }
        if (!safeRoot) return { ok: false, error: 'Workspace path is outside the workspace.' };
        try {
          if (!(await fs.stat(safeRoot)).isDirectory()) {
            return { ok: false, error: 'Workspace root must be a directory.' };
          }
          const files = await listWorkspaceSearchPaths(safeRoot);
          return {
            ok: true,
            files: rankWorkspaceFilePaths(files, queryCheck.data, limit ?? 30).map(
              (relativePath) => ({ relativePath, isDirectory: false as const })
            ),
          };
        } catch (error) {
          return {
            ok: false,
            error: error instanceof Error ? error.message : 'Workspace search failed.',
          };
        }
      }
    )
  );

  ipcMain.handle(
    'filesystem:openInEditor',
    wrapIpcHandler(
      'filesystem:openInEditor',
      async (
        event,
        targetPath: string,
        editor?: string,
        sessionId?: string
      ): Promise<{ ok: boolean; editor?: string; error?: string }> => {
        const targetCheck = validateInput(z.string(), targetPath);
        if (!targetCheck.ok) return { ok: false, error: 'Invalid file path.' };
        const requested = path.resolve(targetCheck.data);
        let safeTarget: string | null;
        if (typeof sessionId === 'string' && sessionId.trim()) {
          if (
            event.sender.isDestroyed?.() === true ||
            !windowRegistryService.isSessionAuthorized(event.sender.id, sessionId.trim())
          ) {
            return { ok: false, error: 'Unauthorized session access.' };
          }
          safeTarget = await validateSessionWorkspacePath(
            event.sender,
            sessionId.trim(),
            requested
          );
        } else {
          safeTarget = validateActiveWorkspacePath(event.sender, requested);
          if (
            !safeTarget &&
            !event.sender.isDestroyed() &&
            event.senderFrame &&
            event.senderFrame === event.sender.mainFrame &&
            windowRegistryService.getByWebContentsId(event.sender.id)?.type === 'main'
          ) {
            const realTarget = await fs.realpath(requested).catch(() => null);
            if (realTarget) {
              const worktrees = await getDefaultManagedWorktreeService().list();
              const binding = worktrees.find(({ worktreeRoot }) => {
                const relative = path.relative(worktreeRoot, realTarget);
                return (
                  relative === '' ||
                  (relative !== '..' &&
                    !relative.startsWith(`..${path.sep}`) &&
                    !path.isAbsolute(relative))
                );
              });
              // Registered roots are canonical. A replaced root must never grant access.
              if (
                binding &&
                (await fs.realpath(binding.worktreeRoot).catch(() => null)) === binding.worktreeRoot
              ) {
                safeTarget = realTarget;
              }
            }
          }
        }
        if (!safeTarget) return { ok: false, error: 'File is outside the workspace.' };
        try {
          const stats = await fs.stat(safeTarget);
          if (!stats.isFile() && !stats.isDirectory()) {
            return { ok: false, error: 'Target is not a file or directory.' };
          }
        } catch {
          return { ok: false, error: 'File is missing or was moved.' };
        }
        const choice = (['vscode', 'cursor', 'antigravity', 'zed'] as const).includes(
          editor as EditorName
        )
          ? (editor as EditorName)
          : null;
        for (const name of choice ? [choice] : EDITOR_AUTO_ORDER) {
          for (const binary of EDITOR_BINARIES[name]) {
            if (await launchDetached(binary, [safeTarget])) return { ok: true, editor: name };
          }
        }
        const failure = await shell.openPath(safeTarget);
        return failure ? { ok: false, error: failure } : { ok: true, editor: 'default' };
      }
    )
  );
}
