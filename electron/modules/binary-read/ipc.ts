import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { app, ipcMain } from 'electron';

import { fsyncDirectorySync, fsyncFileSync } from '../../shared/durable-fs';
import {
  resolveSessionWorkspaceRoot,
  validateActiveWorkspacePath,
  validateSessionAccessiblePathDetailed,
} from '../workspace-fs/root-registry';
import { ensureSessionToolWrittenHydrated } from '../oria-engine/session-tool-written-paths';
import { resolveOriaCoreSessionCwd } from '../oria-engine/session-cwd-resolver';
import { windowRegistryService } from '../window-registry';
import {
  ATTACHMENT_UPLOAD_DEFAULT_MAX_BYTES,
  clampDataUrlReadMaxMb,
  DATA_URL_READ_DEFAULT_MAX_MB,
  DATA_URL_READ_MAX_CONFIG_FILE,
  dataUrlReadMaxBytesFromMb,
  loadPersistedDataUrlReadMaxMb,
  parseDataUrlReadMaxInput,
  readFileDataUrlViaPort,
  serializeDataUrlReadMax,
  type BinaryReadFsPort,
  type DataUrlReadMaxStorePort,
} from './index';

/** Real node:fs binding of the read port (path trust is upstream). */
const nodeBinaryReadFs: BinaryReadFsPort = {
  async stat(filePath) {
    const stat = await fs.stat(filePath);
    return {
      size: stat.size,
      isFile: () => stat.isFile(),
      isDirectory: () => stat.isDirectory(),
    };
  },
  async readFile(filePath) {
    return fs.readFile(filePath);
  },
};

let activeFsPort: BinaryReadFsPort = nodeBinaryReadFs;

/**
 * Test-only seam: swap the fs port used by the readers; pass `null` to
 * restore the real node:fs binding. IPC tests drive deterministic content
 * through the port instead of relying on OS binary I/O timing. Production
 * callers never use this.
 */
export function setBinaryReadFsForTesting(port: BinaryReadFsPort | null): void {
  activeFsPort = port ?? nodeBinaryReadFs;
}

/**
 * Real userData persistence for the cap (official file name under
 * `app.getPath('userData')`). Writes are atomic: temp file in the same
 * directory → fsync → rename over the target → fsync the directory entry.
 * A null store (userData unavailable) keeps the cap in memory only.
 */
function createUserDataStore(configPath: string): DataUrlReadMaxStorePort {
  return {
    readText() {
      try {
        return fsSync.readFileSync(configPath, 'utf8');
      } catch {
        return null;
      }
    },
    writeAtomic(json) {
      const directory = path.dirname(configPath);
      fsSync.mkdirSync(directory, { recursive: true });
      const temporary = path.join(directory, `.${path.basename(configPath)}.${process.pid}.tmp`);
      try {
        fsSync.writeFileSync(temporary, json, 'utf8');
        fsyncFileSync(temporary);
        fsSync.renameSync(temporary, configPath);
        fsyncDirectorySync(directory);
      } finally {
        if (fsSync.existsSync(temporary)) fsSync.unlinkSync(temporary);
      }
    },
  };
}

let activeStore: DataUrlReadMaxStorePort | null = null;
let dataUrlReadMaxMb = DATA_URL_READ_DEFAULT_MAX_MB;
let initialized = false;

function ensureInitialized(): void {
  if (initialized) return;
  initialized = true;
  try {
    const configPath = path.join(app.getPath('userData'), DATA_URL_READ_MAX_CONFIG_FILE);
    activeStore = createUserDataStore(configPath);
    dataUrlReadMaxMb = loadPersistedDataUrlReadMaxMb(activeStore);
  } catch {
    // userData unavailable — keep the ship default in memory only.
    activeStore = null;
    dataUrlReadMaxMb = DATA_URL_READ_DEFAULT_MAX_MB;
  }
}

/**
 * Test-only seam: replace the persistence store and reset the in-memory
 * cap; pass `null` to restore lazy userData initialization on the next
 * registration.
 */
export function setBinaryReadMaxStoreForTesting(store: DataUrlReadMaxStorePort | null): void {
  activeStore = store;
  initialized = true;
  dataUrlReadMaxMb = store ? loadPersistedDataUrlReadMaxMb(store) : DATA_URL_READ_DEFAULT_MAX_MB;
}

/** Current effective cap in MB (test/diagnostic accessor). */
export function getCurrentDataUrlReadMaxMb(): number {
  ensureInitialized();
  return dataUrlReadMaxMb;
}

/**
 * Test-only seam: forget the lazy userData initialization so the next
 * registration re-reads `app.getPath('userData')` (mocked in tests).
 */
export function resetBinaryReadIpcForTesting(): void {
  initialized = false;
  activeStore = null;
  dataUrlReadMaxMb = DATA_URL_READ_DEFAULT_MAX_MB;
}

function maxSummary(maxMb: number): { maxMb: number; defaultMaxMb: number; maxBytes: number } {
  return {
    maxMb,
    defaultMaxMb: DATA_URL_READ_DEFAULT_MAX_MB,
    maxBytes: dataUrlReadMaxBytesFromMb(maxMb),
  };
}

/**
 * Same path-trust posture as `filesystem:readFile`: the target must resolve
 * inside a workspace root bound to the requesting webContents
 * (`workspace-fs/root-registry`). Oria Core sessions bind their session root
 * via `oria-engine:activateWorkspace`, so a session id scopes the read
 * to exactly that session's workspace; without one the sender's active
 * workspace root is used. Anything outside returns the same error envelope
 * readFile produces — never a read.
 */
async function resolveBinaryReadPath(
  sender: Electron.WebContents,
  filePath: unknown,
  sessionId: unknown
): Promise<{ status: 'allowed'; path: string } | { status: 'missing' } | { status: 'denied' }> {
  if (typeof filePath !== 'string' || !filePath.trim()) return { status: 'denied' };
  if (typeof sessionId === 'string' && sessionId.trim()) {
    const sid = sessionId.trim();
    if (!sender.isDestroyed() && windowRegistryService.isSessionAuthorized(sender.id, sid)) {
      const cwd =
        resolveSessionWorkspaceRoot(sender, sid) ?? (await resolveOriaCoreSessionCwd(sender, sid));
      await ensureSessionToolWrittenHydrated(sender.id, sid, cwd);
    }
    return validateSessionAccessiblePathDetailed(sender, sid, filePath);
  }
  const active = validateActiveWorkspacePath(sender, filePath);
  return active ? { status: 'allowed', path: active } : { status: 'denied' };
}

export function registerBinaryReadIpc(): void {
  ensureInitialized();

  // Read a workspace file as a base64 data URL for the right-rail preview,
  // bounded by the persisted Settings cap (official default 16 MB).
  ipcMain.handle(
    'filesystem:readFileDataUrl',
    async (event, filePath: unknown, sessionId: unknown) => {
      const access = await resolveBinaryReadPath(event.sender, filePath, sessionId);
      if (access.status === 'missing')
        return {
          ok: false as const,
          code: 'missing',
          error: 'File is missing or was moved.',
        };
      if (access.status !== 'allowed')
        return {
          ok: false as const,
          code: 'outside-workspace',
          error: 'File path is outside the workspace.',
        };
      return readFileDataUrlViaPort(access.path, {
        fs: activeFsPort,
        maxBytes: dataUrlReadMaxBytesFromMb(dataUrlReadMaxMb),
        purpose: 'File preview',
      });
    }
  );

  // Dedicated attachment reader: fixed official 256 MiB cap, independent of
  // the Settings-configurable preview cap.
  ipcMain.handle(
    'filesystem:readFileDataUrlForAttach',
    async (event, filePath: unknown, sessionId: unknown) => {
      const access = await resolveBinaryReadPath(event.sender, filePath, sessionId);
      if (access.status === 'missing')
        return {
          ok: false as const,
          code: 'missing',
          error: 'File is missing or was moved.',
        };
      if (access.status !== 'allowed')
        return {
          ok: false as const,
          code: 'outside-workspace',
          error: 'File path is outside the workspace.',
        };
      return readFileDataUrlViaPort(access.path, {
        fs: activeFsPort,
        maxBytes: ATTACHMENT_UPLOAD_DEFAULT_MAX_BYTES,
        purpose: 'Attachment upload',
      });
    }
  );

  // Official get shape plus the New CC envelope flag.
  ipcMain.handle('filesystem:dataUrlReadMax:get', () => {
    ensureInitialized();
    return { ok: true as const, ...maxSummary(dataUrlReadMaxMb) };
  });

  // Clamp to the official bounds, reject non-numbers, persist atomically.
  // A persistence failure reports an error envelope and keeps the previous
  // in-memory cap (fail-closed; the official logs and continues, the typed
  // bridge refuses to claim success it cannot prove).
  ipcMain.handle('filesystem:dataUrlReadMax:set', (_event, maxMb: unknown) => {
    ensureInitialized();
    const parsed = parseDataUrlReadMaxInput(maxMb);
    if (!parsed.ok) return parsed;

    const next = clampDataUrlReadMaxMb(parsed.maxMb);
    if (!activeStore) {
      dataUrlReadMaxMb = next;
      return { ok: true as const, ...maxSummary(next) };
    }

    try {
      activeStore.writeAtomic(serializeDataUrlReadMax(next));
    } catch (error) {
      return {
        ok: false as const,
        code: 'persist-failed',
        error: `Failed to persist the max data-URL read size: ${
          error instanceof Error ? error.message : String(error)
        }`,
      };
    }
    dataUrlReadMaxMb = next;
    return { ok: true as const, ...maxSummary(next) };
  });
}
