import { app, dialog, session, webContents, type Session } from 'electron';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'fs';
import { basename, dirname, join } from 'path';
import { redactSecretsDeep } from '../../shared/secret-redaction';
import { getVaultConfig, listVaultNotes } from '../memory/vault';

export interface SettingsMaintenanceResult {
  ok: boolean;
  error?: string;
}

export interface ExportLocalDataResult extends SettingsMaintenanceResult {
  filePath: string;
  cancelled?: boolean;
}

export interface ClearRuntimeCacheResult extends SettingsMaintenanceResult {
  removedPaths: string[];
}

export type ClearBrowsingDataResult = SettingsMaintenanceResult;

interface BundledDataFile {
  name: string;
  encoding: 'base64';
  content: string;
  size: number;
}

const SAFE_CACHE_PATHS = [
  'Cache',
  'Code Cache',
  'GPUCache',
  'DawnCache',
  'ShaderCache',
  'blob_storage',
  'logs',
  'Crashpad',
];

const EXPORT_DATA_FILES = [
  'oria.db',
  'oria.db-wal',
  'oria.db-shm',
  'oria-store.json',
  'proposal-ledger.json',
] as const;
const LEGACY_DATA_FILES = [
  'new-cc.db',
  'new-cc.db-wal',
  'new-cc.db-shm',
  'new-cc-store.json',
] as const;

function userDataPath(): string {
  return app.getPath('userData');
}

function readJsonFile(filePath: string): unknown {
  if (!existsSync(filePath)) return null;
  try {
    return JSON.parse(readFileSync(filePath, 'utf-8')) as unknown;
  } catch {
    return null;
  }
}

function ensureParentDir(filePath: string): void {
  mkdirSync(dirname(filePath), { recursive: true });
}

function redactSecretFields(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => redactSecretFields(item));
  }

  if (!value || typeof value !== 'object') {
    return value;
  }

  const output: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    const normalizedKey = key.toLowerCase();
    if (
      normalizedKey === 'apikey' ||
      normalizedKey === 'api_key' ||
      normalizedKey === 'encryptedapikey' ||
      normalizedKey === 'encrypted_api_key' ||
      normalizedKey.includes('secret') ||
      normalizedKey.includes('token') ||
      normalizedKey.includes('password')
    ) {
      continue;
    }
    output[key] = redactSecretFields(item);
  }
  return output;
}

function sanitizeModelSettings(settings: unknown): unknown {
  const redacted = redactSecretFields(settings);
  if (!redacted || typeof redacted !== 'object') return redacted;

  const next = redacted as Record<string, unknown>;
  const raw = settings && typeof settings === 'object' ? (settings as Record<string, unknown>) : {};
  const rawProviders =
    raw.providers && typeof raw.providers === 'object'
      ? (raw.providers as Record<string, Record<string, unknown>>)
      : {};
  const providers =
    next.providers && typeof next.providers === 'object'
      ? (next.providers as Record<string, Record<string, unknown>>)
      : {};

  for (const [providerId, provider] of Object.entries(providers)) {
    provider.apiKeyConfigured = Boolean(rawProviders[providerId]?.encryptedApiKey);
  }

  return next;
}

function defaultExportPath(): string {
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  return join(app.getPath('downloads'), `oria-export-${timestamp}.json`);
}

async function readMemoryVault(root: string) {
  const settings = readJsonFile(join(root, 'memory-vault-settings.json'));
  const config = await getVaultConfig().catch(() => null);
  const vaultPath = config?.vaultPath ?? join(root, 'memory-vault');
  const { notes } = statSync(vaultPath, { throwIfNoEntry: false })?.isDirectory()
    ? await listVaultNotes(vaultPath)
    : { notes: [] };

  return {
    notes: notes.map(({ tokenEstimate, ...note }) => ({
      ...(redactSecretsDeep(note) as typeof note),
      tokenEstimate,
    })),
    settings: redactSecretsDeep(redactSecretFields(settings)),
  };
}

function readBundledDataFiles(root: string): BundledDataFile[] {
  const files: BundledDataFile[] = [];
  const getFile = (name: string) => lstatSync(join(root, name), { throwIfNoEntry: false });
  const canonicalDb = getFile('oria.db');
  const databaseFiles = canonicalDb?.isFile()
    ? EXPORT_DATA_FILES.slice(0, 3)
    : !canonicalDb && getFile('new-cc.db')?.isFile()
      ? LEGACY_DATA_FILES.slice(0, 3)
      : [];
  const names: readonly string[] = [
    ...databaseFiles,
    getFile('oria-store.json') ? 'oria-store.json' : 'new-cc-store.json',
    'proposal-ledger.json',
  ];

  for (const name of names) {
    const filePath = join(root, name);
    if (!getFile(name)?.isFile()) continue;

    const raw = readFileSync(filePath);
    let content = raw;

    if (name.endsWith('.json')) {
      try {
        content = Buffer.from(
          JSON.stringify(redactSecretFields(JSON.parse(raw.toString('utf-8'))), null, 2),
          'utf-8'
        );
      } catch {
        content = raw;
      }
    }

    files.push({
      name,
      encoding: 'base64',
      content: content.toString('base64'),
      size: raw.byteLength,
    });
  }

  return files;
}

/** Restore bundled data files to a new, offline userData directory. */
export function importData(bundlePath: string, destination: string): SettingsMaintenanceResult {
  let staging: string | undefined;
  try {
    const bundle = JSON.parse(readFileSync(bundlePath, 'utf8'));
    if (bundle?.schemaVersion !== 1 || !Array.isArray(bundle.files)) {
      throw new Error('Unsupported Oria data bundle.');
    }
    const allowed: readonly string[] = [...EXPORT_DATA_FILES, ...LEGACY_DATA_FILES];
    const files = new Map<string, Buffer>();
    for (const file of bundle.files) {
      if (
        !file ||
        !allowed.includes(file.name) ||
        file.encoding !== 'base64' ||
        typeof file.content !== 'string' ||
        files.has(file.name)
      ) {
        throw new Error('Invalid or duplicate bundled data file.');
      }
      const bytes = Buffer.from(file.content, 'base64');
      if (bytes.toString('base64') !== file.content)
        throw new Error('Invalid bundled file content.');
      files.set(file.name, bytes);
    }
    for (const database of ['oria.db', 'new-cc.db']) {
      if (!files.has(database) && (files.has(database + '-wal') || files.has(database + '-shm'))) {
        throw new Error('Bundled SQLite sidecars require the matching database.');
      }
    }

    if (lstatSync(destination, { throwIfNoEntry: false })) {
      throw new Error('Import requires a new user data directory.');
    }
    ensureParentDir(destination);
    staging = mkdtempSync(join(dirname(destination), '.oria-import-'));
    const database = files.has('oria.db') ? 'oria.db' : 'new-cc.db';
    const names = [
      ['oria.db', database],
      ['oria.db-wal', database + '-wal'],
      ['oria.db-shm', database + '-shm'],
      ['oria-store.json', files.has('oria-store.json') ? 'oria-store.json' : 'new-cc-store.json'],
      ['proposal-ledger.json', 'proposal-ledger.json'],
    ];
    for (const [canonical, source] of names) {
      const content = files.get(source);
      if (content) writeFileSync(join(staging, canonical), content, { mode: 0o600 });
    }
    renameSync(staging, destination);
    return { ok: true };
  } catch (error) {
    if (staging) {
      try {
        rmSync(staging, { recursive: true, force: true });
      } catch (cleanupError) {
        console.warn(
          '[SettingsMaintenance] Could not remove the failed import stage:',
          cleanupError
        );
      }
    }
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

export async function exportLocalData(): Promise<ExportLocalDataResult> {
  try {
    const result = await dialog.showSaveDialog({
      title: 'Export Oria data',
      defaultPath: defaultExportPath(),
      filters: [{ name: 'JSON', extensions: ['json'] }],
    });

    if (result.canceled || !result.filePath) {
      return { ok: true, filePath: '', cancelled: true };
    }

    const root = userDataPath();
    const payload = {
      schemaVersion: 1,
      exportedAt: new Date().toISOString(),
      app: {
        name: 'Oria',
        version: app.getVersion?.() ?? 'unknown',
      },
      data: {
        modelSettings: sanitizeModelSettings(readJsonFile(join(root, 'model-settings.json'))),
        store: redactSecretFields(readJsonFile(join(root, 'store.json'))),
        automations: redactSecretFields(readJsonFile(join(root, 'automations.json'))),
        pluginRegistry: redactSecretFields(readJsonFile(join(root, 'plugins.json'))),
        mcpServers: redactSecretFields(readJsonFile(join(root, 'mcp-servers.json'))),
        agentKernels: redactSecretFields(readJsonFile(join(root, 'agent-kernels.json'))),
        memoryVault: await readMemoryVault(root),
      },
      files: readBundledDataFiles(root),
    };

    ensureParentDir(result.filePath);
    writeFileSync(result.filePath, JSON.stringify(payload, null, 2), 'utf-8');
    return { ok: true, filePath: result.filePath };
  } catch (error) {
    return {
      ok: false,
      filePath: '',
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

function isSafeCachePath(root: string, candidate: string): boolean {
  if (!candidate.startsWith(root)) return false;
  return SAFE_CACHE_PATHS.includes(basename(candidate));
}

export async function clearRuntimeCache(): Promise<ClearRuntimeCacheResult> {
  const root = userDataPath();
  const removedPaths: string[] = [];

  try {
    for (const relativePath of SAFE_CACHE_PATHS) {
      const target = join(root, relativePath);
      if (!existsSync(target) || !isSafeCachePath(root, target)) continue;
      const stats = statSync(target);
      rmSync(target, { recursive: stats.isDirectory(), force: true });
      removedPaths.push(target);
    }

    return { ok: true, removedPaths };
  } catch (error) {
    return {
      ok: false,
      removedPaths,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

async function clearBrowserPreviewData(
  clear: (preview: Session) => Promise<void>
): Promise<ClearBrowsingDataResult> {
  try {
    await clear(session.fromPartition('persist:browser-preview'));
    return { ok: true };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

export function clearBrowsingHistory(): Promise<ClearBrowsingDataResult> {
  return clearBrowserPreviewData(async (preview) => {
    for (const contents of webContents.getAllWebContents()) {
      if (!contents.isDestroyed() && contents.session === preview) {
        contents.navigationHistory.clear();
      }
    }
    await preview.clearCache();
  });
}

export function clearCookies(): Promise<ClearBrowsingDataResult> {
  return clearBrowserPreviewData((preview) => preview.clearStorageData({ storages: ['cookies'] }));
}

export function clearSiteData(): Promise<ClearBrowsingDataResult> {
  return clearBrowserPreviewData((preview) =>
    preview.clearStorageData({
      storages: ['localstorage', 'indexdb', 'cachestorage', 'serviceworkers'],
    })
  );
}

export function clearDownloads(): Promise<ClearBrowsingDataResult> {
  return clearBrowserPreviewData((preview) => preview.clearData({ dataTypes: ['downloads'] }));
}
