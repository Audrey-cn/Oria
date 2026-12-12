import { app, dialog, session, webContents, type Session } from 'electron';
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'fs';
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
  'new-cc.db',
  'new-cc.db-wal',
  'new-cc.db-shm',
  'new-cc-store.json',
  'proposal-ledger.json',
];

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

  for (const name of EXPORT_DATA_FILES) {
    const filePath = join(root, name);
    if (!existsSync(filePath)) continue;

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
