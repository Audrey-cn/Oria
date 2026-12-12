import { randomUUID } from 'node:crypto';
import { lstatSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as electron from 'electron';
import { isMap, isSeq, parseDocument } from 'yaml';
import { z } from 'zod';
import {
  serializeConnectorSnapshot,
  type ConnectorSnapshotEnvelope,
} from '../../shared/connector-snapshot';
import {
  serializeConnectorHookAuditPage,
  serializeConnectorHookConsentResult,
  serializeConnectorHookRevokeResult,
} from '../../shared/connector-hook';
import type { ON_CHANNELS } from '../../shared/ipc-channels';
import { fsyncFileSync } from '../../shared/durable-fs';
import {
  cancelActiveMcpOAuthFlow,
  reloadActiveOriaCoreMcp,
} from '../oria-engine/service-capability-hubs';
import type { OriaCoreHostEvent } from '../oria-engine/service-types';
import { resolveActiveOriaCoreProfileHome } from '../skill-marketplace/service';
import { handleMainWindowIpc, isMainWindowSender, windowRegistryService } from '../window-registry';
import {
  buildConnectorInstallPreview,
  getConnectorDisabledTools,
  setConnectorDisabledTools,
  type ConnectorInstallManifest,
} from './connector-permission-policy';
import { loadConnectorRegistrySources } from './connector-registry-sources';
import {
  getConfiguredConnectorBroker,
  getConfiguredConnectorSnapshot,
  subscribeConfiguredConnectorSnapshots,
} from './index';

const { BrowserWindow, ipcMain } = electron;

type ConnectorIpcEvent = {
  sender?: { id?: number; isDestroyed?: () => boolean };
};

const registrySourcesSchema = z.array(
  z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('inline'), label: z.string(), json: z.string() }),
    z.object({ kind: z.literal('file'), label: z.string().optional(), path: z.string() }),
    z.object({ kind: z.literal('url'), label: z.string().optional(), url: z.string() }),
  ])
);

function registerAuthorized<Args extends unknown[], Result>(
  channel: string,
  handler: (...args: Args) => Result,
  access: 'read' | 'sensitive' = 'read'
): void {
  if (access === 'sensitive') {
    handleMainWindowIpc(channel, (_event, ...args: Args) => handler(...args));
    return;
  }
  ipcMain.handle(channel, async (event, ...args) => {
    if (!isMainWindowSender(event)) throw new Error('Main window access required.');
    return handler(...(args as Args));
  });
}

export interface ConnectorIpcSource {
  getSnapshot(): unknown;
  subscribe(listener: (snapshot: unknown) => void): () => void;
  grantHookConsent?(entryId: string, hookId: string): Promise<unknown>;
  revokeHookConsent?(entryId: string, hookId: string): Promise<unknown>;
  getHookAudit?(input: { cursor?: string; limit: number }): unknown;
}

const defaultSource: ConnectorIpcSource = {
  getSnapshot: getConfiguredConnectorSnapshot,
  subscribe: subscribeConfiguredConnectorSnapshots,
  grantHookConsent: async (entryId, hookId) => {
    const broker = getConfiguredConnectorBroker();
    if (!broker) throw new Error('Connector Hook adapter is unavailable.');
    return broker.grantHookConsent(entryId, hookId);
  },
  revokeHookConsent: async (entryId, hookId) => {
    const broker = getConfiguredConnectorBroker();
    if (!broker) throw new Error('Connector Hook adapter is unavailable.');
    return broker.revokeHookConsent(entryId, hookId);
  },
  getHookAudit: (input) => {
    const broker = getConfiguredConnectorBroker();
    if (!broker) throw new Error('Connector Hook adapter is unavailable.');
    return broker.getHookAudit(input);
  },
};

let currentSource = defaultSource;
let handlerRegistered = false;
let acceptedPublisherSnapshot: ConnectorSnapshotEnvelope | undefined;
let currentPublisher: { active: boolean; retired: boolean; dispose: () => void } | undefined;

function mainWindowAuthorized(event: ConnectorIpcEvent | null | undefined): boolean {
  const sender = event?.sender;
  return (
    sender?.isDestroyed?.() !== true &&
    typeof sender?.id === 'number' &&
    windowRegistryService.getByWebContentsId(sender.id)?.type === 'main'
  );
}

function consentRequest(value: unknown): { entryId: string; hookId: string } {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).some((key) => key !== 'entryId' && key !== 'hookId')
  ) {
    throw new TypeError('Invalid Connector Hook consent request.');
  }
  const { entryId, hookId } = value as Record<string, unknown>;
  if (
    typeof entryId !== 'string' ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(entryId) ||
    typeof hookId !== 'string' ||
    !/^[a-z0-9][a-z0-9-]{0,63}$/.test(hookId)
  ) {
    throw new TypeError('Invalid Connector Hook consent request.');
  }
  return { entryId, hookId };
}

function auditRequest(value: unknown): { cursor?: string; limit: number } {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).some((key) => key !== 'cursor' && key !== 'limit')
  ) {
    throw new TypeError('Invalid Connector Hook audit request.');
  }
  const { cursor, limit } = value as Record<string, unknown>;
  if (
    (cursor !== undefined &&
      (typeof cursor !== 'string' ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(cursor))) ||
    !Number.isSafeInteger(limit) ||
    Number(limit) < 1 ||
    Number(limit) > 100
  ) {
    throw new TypeError('Invalid Connector Hook audit request.');
  }
  return { ...(cursor === undefined ? {} : { cursor: cursor as string }), limit: Number(limit) };
}

function broadcast(channel: keyof typeof ON_CHANNELS, payload: (ownerId: number) => unknown): void {
  for (const window of BrowserWindow.getAllWindows()) {
    if (window.isDestroyed() || window.webContents.isDestroyed()) continue;
    if (windowRegistryService.getByWebContentsId(window.webContents.id)?.type !== 'main') continue;
    try {
      window.webContents.send(channel, payload(window.webContents.id));
    } catch {
      // A closing renderer must not block other authorized windows.
    }
  }
}

const PRUNING_EXCLUSIONS = 'oria_connector_exclusions';

function readToolExclusions(value: unknown): string[] {
  if (value == null) return [];
  if (typeof value === 'string') return [value];
  const entries: unknown = isSeq(value) ? value.toJSON() : value;
  if (!Array.isArray(entries) || entries.some((entry) => typeof entry !== 'string')) {
    throw new Error('Invalid engine MCP tool exclusions.');
  }
  return entries as string[];
}

function syncEngineToolPruning(
  home: string,
  connectorId: string,
  disabledTools: readonly string[]
): boolean {
  const config = join(home, 'config.yaml');
  const original = lstatSync(config, { throwIfNoEntry: false });
  if (!original) return false;
  if (!original.isFile()) throw new Error('Unsafe engine config file.');

  const raw = readFileSync(config, 'utf8');
  const document = parseDocument(raw, { logLevel: 'silent' });
  if (document.errors.length) throw new Error('Invalid engine config YAML.');
  const servers = document.getIn(['mcp_servers'], true);
  if (!isMap(servers)) return false;
  const name = servers.has(connectorId) ? connectorId : `${connectorId}-mcp`;
  if (!servers.has(name)) return false;
  if (!isMap(servers.get(name, true))) throw new Error('Invalid engine MCP server config.');
  const toolsPath = ['mcp_servers', name, 'tools'];
  const tools = document.getIn(toolsPath, true);
  if (tools != null && !isMap(tools)) throw new Error('Invalid engine MCP tool filters.');
  const include = document.getIn([...toolsPath, 'include']);
  // The engine gives include precedence over exclude, so this write could not enforce pruning.
  if (disabledTools.length && include != null && !(isSeq(include) && include.items.length === 0)) {
    throw new Error('Remove the engine MCP tool allowlist before changing connector pruning.');
  }

  const excludePath = [...toolsPath, 'exclude'];
  const ownershipPath = [...toolsPath, PRUNING_EXCLUSIONS];
  const previous = readToolExclusions(document.getIn(ownershipPath));
  const existing = readToolExclusions(document.getIn(excludePath));
  const independent = new Set(existing.filter((name) => !previous.includes(name)));
  // Engine exclusions accept globs. Escape glob syntax so a per-tool choice stays exact.
  const added = disabledTools
    .map((tool) => tool.replace(/[[*?]/gu, '[$&]'))
    .filter((pattern) => !independent.has(pattern));
  const hasEmptyTools = isMap(tools) && tools.items.length === 0;
  if (!previous.length && !added.length && !hasEmptyTools) return true;
  const next = [...independent, ...added];
  if (next.length) document.setIn(excludePath, next);
  else document.deleteIn(excludePath);
  // Keep track of the exclusions owned by this bridge so clearing its list preserves manual filters.
  if (added.length) document.setIn(ownershipPath, added);
  else document.deleteIn(ownershipPath);
  const remainingTools = document.getIn(toolsPath, true);
  if (isMap(remainingTools) && remainingTools.items.length === 0) document.deleteIn(toolsPath);

  const temporary = join(home, `.connector-pruning-${randomUUID()}.tmp`);
  try {
    writeFileSync(temporary, String(document), { mode: 0o600, flag: 'wx' });
    fsyncFileSync(temporary);
    const latest = lstatSync(config);
    if (
      latest.ino !== original.ino ||
      latest.size !== original.size ||
      latest.ctimeMs !== original.ctimeMs
    ) {
      throw new Error('The engine config changed during the connector update. Retry the update.');
    }
    renameSync(temporary, config);
  } finally {
    rmSync(temporary, { force: true });
  }
  return true;
}

async function saveConnectorPruning(
  connectorId: string,
  disabledTools: readonly string[]
): Promise<readonly string[]> {
  const home =
    'app' in electron
      ? await resolveActiveOriaCoreProfileHome(electron.app.getPath('userData'))
      : null;
  const previous = getConnectorDisabledTools(connectorId);
  const saved = setConnectorDisabledTools(connectorId, disabledTools);
  let matched: boolean;
  try {
    matched = home !== null && syncEngineToolPruning(home, connectorId, saved);
  } catch (cause) {
    setConnectorDisabledTools(connectorId, previous);
    if (cause instanceof Error && !(cause as NodeJS.ErrnoException).code) throw cause;
    throw new Error('Unable to update engine MCP tool pruning.');
  }
  if (matched) {
    reloadActiveOriaCoreMcp();
    broadcast('oria-engine:event', (ownerId: number): OriaCoreHostEvent => ({
      ownerId,
      receivedAt: Date.now(),
      type: 'mcp.changed',
      payload: null,
    }));
  }
  return saved;
}

function reducePublisherCandidate(candidate: unknown):
  | {
      snapshot: ConnectorSnapshotEnvelope;
      advanced: boolean;
    }
  | undefined {
  let snapshot: ConnectorSnapshotEnvelope;
  try {
    snapshot = serializeConnectorSnapshot(candidate);
  } catch {
    return undefined;
  }
  if (snapshot.epoch === 'bootstrap') {
    return acceptedPublisherSnapshot
      ? { snapshot: acceptedPublisherSnapshot, advanced: false }
      : { snapshot, advanced: false };
  }
  const accepted = acceptedPublisherSnapshot;
  if (accepted) {
    if (snapshot.epoch !== accepted.epoch || snapshot.revision <= accepted.revision) {
      return { snapshot: accepted, advanced: false };
    }
  }
  acceptedPublisherSnapshot = snapshot;
  return { snapshot, advanced: true };
}

function getCurrentPublisherSnapshot(): ConnectorSnapshotEnvelope {
  const accepted = reducePublisherCandidate(currentSource.getSnapshot());
  if (accepted) return accepted.snapshot;
  throw new Error('Connector snapshot is unavailable.');
}

function publishCandidate(candidate: unknown): void {
  const accepted = reducePublisherCandidate(candidate);
  if (!accepted?.advanced) return;
  for (const win of BrowserWindow.getAllWindows()) {
    if (
      !win.isDestroyed() &&
      !win.webContents.isDestroyed() &&
      windowRegistryService.getByWebContentsId(win.webContents.id)?.type === 'main'
    ) {
      win.webContents.send('connector:snapshot-changed', accepted.snapshot);
    }
  }
}

export function registerConnectorIpc(source: ConnectorIpcSource = defaultSource): void {
  const bufferedCandidates: unknown[] = [];
  const publisher: { active: boolean; retired: boolean; dispose: () => void } = {
    active: false,
    retired: false,
    dispose: () => undefined,
  };
  let nextDispose: () => void;
  try {
    nextDispose = source.subscribe((candidate) => {
      if (publisher.retired) return;
      if (!publisher.active) {
        bufferedCandidates.push(candidate);
        return;
      }
      publishCandidate(candidate);
    });
  } catch (error) {
    publisher.retired = true;
    bufferedCandidates.length = 0;
    throw error;
  }
  publisher.dispose = nextDispose;

  if (!handlerRegistered) {
    try {
      ipcMain.handle('connector:get-snapshot', async (event, ...args: unknown[]) => {
        if (!mainWindowAuthorized(event)) throw new Error('Main window access required.');
        if (args.length !== 0) throw new Error('Invalid connector snapshot request.');
        try {
          return getCurrentPublisherSnapshot();
        } catch {
          throw new Error('Connector snapshot is unavailable.');
        }
      });
      ipcMain.handle('connector:grant-hook-consent', async (event, ...args: unknown[]) => {
        if (!mainWindowAuthorized(event)) throw new Error('Main window access required.');
        if (args.length !== 1) throw new TypeError('Invalid Connector Hook consent request.');
        const request = consentRequest(args[0]);
        if (!currentSource.grantHookConsent) {
          throw new Error('Connector Hook adapter is unavailable.');
        }
        return serializeConnectorHookConsentResult(
          await currentSource.grantHookConsent(request.entryId, request.hookId)
        );
      });
      ipcMain.handle('connector:revoke-hook-consent', async (event, ...args: unknown[]) => {
        if (!mainWindowAuthorized(event)) throw new Error('Main window access required.');
        if (args.length !== 1) throw new TypeError('Invalid Connector Hook consent request.');
        const request = consentRequest(args[0]);
        if (!currentSource.revokeHookConsent) {
          throw new Error('Connector Hook adapter is unavailable.');
        }
        return serializeConnectorHookRevokeResult(
          await currentSource.revokeHookConsent(request.entryId, request.hookId)
        );
      });
      ipcMain.handle('connector:get-hook-audit', async (event, ...args: unknown[]) => {
        if (!mainWindowAuthorized(event)) throw new Error('Main window access required.');
        if (args.length !== 1) throw new TypeError('Invalid Connector Hook audit request.');
        if (!currentSource.getHookAudit) {
          throw new Error('Connector Hook adapter is unavailable.');
        }
        return serializeConnectorHookAuditPage(currentSource.getHookAudit(auditRequest(args[0])));
      });
      registerAuthorized('connector:preview-install', (manifest: ConnectorInstallManifest) => {
        if (
          (manifest?.command !== undefined && typeof manifest.command !== 'string') ||
          (manifest?.url !== undefined && typeof manifest.url !== 'string')
        ) {
          throw new TypeError('Invalid connector install preview request.');
        }
        return buildConnectorInstallPreview(manifest);
      });
      registerAuthorized('connector:get-disabled-tools', (connectorId: string) => {
        if (typeof connectorId !== 'string') throw new TypeError('Connector id is invalid.');
        return getConnectorDisabledTools(connectorId);
      });
      registerAuthorized('connector:set-disabled-tools', saveConnectorPruning, 'sensitive');
      registerAuthorized(
        'connectors:cancel-mcp-oauth-flow',
        (input: unknown) => {
          const flowId = z
            .string()
            .regex(/^[A-Za-z0-9_-]{1,256}$/u)
            .parse(input);
          return cancelActiveMcpOAuthFlow(flowId);
        },
        'sensitive'
      );
      registerAuthorized(
        'connector:load-registry-sources',
        (sources: unknown) => loadConnectorRegistrySources(registrySourcesSchema.parse(sources)),
        'sensitive'
      );
      handlerRegistered = true;
    } catch (error) {
      publisher.retired = true;
      bufferedCandidates.length = 0;
      nextDispose();
      throw error;
    }
  }

  const previousPublisher = currentPublisher;
  if (previousPublisher) {
    previousPublisher.active = false;
    previousPublisher.retired = true;
  }
  currentSource = source;
  currentPublisher = publisher;
  try {
    previousPublisher?.dispose();
  } catch {
    // The inactive callback cannot publish even if a source has a faulty disposer.
  }
  publisher.active = true;
  for (const candidate of bufferedCandidates) publishCandidate(candidate);
  bufferedCandidates.length = 0;
}
