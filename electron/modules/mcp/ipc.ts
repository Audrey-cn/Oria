import { BrowserWindow, ipcMain } from 'electron';
import { isDeepStrictEqual } from 'node:util';
import { mcpHostService } from './service';
import { mcpOAuthManager } from './oauth-manager';
import { mcpStaticCredentialStore } from './static-credential-store';
import { serializeMcpConnectionForRenderer } from './renderer-serialization';
import type { McpServerConfig } from './types';
import { canonicalizeOAuthResource } from './oauth-provider';
import { windowRegistryService } from '../window-registry';
import {
  buildAgentMcpInventory,
  fingerprintMcpServerConfig,
  readAgentMcpServers,
  type AgentMcpSource,
} from './agent-config-import';

export { parseClaudeCodeMcpServers } from './agent-config-import';

const SHELL_LAUNCHERS = new Set([
  'sh',
  'bash',
  'zsh',
  'fish',
  'cmd',
  'cmd.exe',
  'powershell',
  'powershell.exe',
  'pwsh',
  'pwsh.exe',
]);
const POSIX_SHELL_LAUNCHERS = new Set(['sh', 'bash', 'zsh', 'fish']);
const POWERSHELL_LAUNCHERS = new Set(['powershell', 'powershell.exe', 'pwsh', 'pwsh.exe']);
const CMD_LAUNCHERS = new Set(['cmd', 'cmd.exe']);
const DISALLOWED_STDIO_ENV_KEYS = new Set([
  'PATH',
  'NODE_OPTIONS',
  'ELECTRON_RUN_AS_NODE',
  'LD_PRELOAD',
  'DYLD_INSERT_LIBRARIES',
]);

type MainWindowIpcEvent = {
  sender?: { id?: number; isDestroyed?: () => boolean };
};

function mainWindowAuthorized(event: MainWindowIpcEvent | null | undefined): boolean {
  const sender = event?.sender;
  if (sender?.isDestroyed?.() === true || typeof sender?.id !== 'number') return false;
  return windowRegistryService.getByWebContentsId(sender.id)?.type === 'main';
}

function mainWindowAccessError() {
  return { ok: false as const, error: 'Main window access required.' };
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function validateServerName(name: unknown): string | null {
  if (typeof name !== 'string' || !name.trim()) return 'MCP server name is required.';
  if (name !== name.trim()) return 'MCP server name cannot start or end with whitespace.';
  if (['__proto__', 'prototype', 'constructor'].includes(name)) {
    return `MCP server name "${name}" is reserved.`;
  }
  return null;
}

function usesInlineShellCommand(launcher: string, args: readonly string[]): boolean {
  if (!SHELL_LAUNCHERS.has(launcher)) return false;
  if (POSIX_SHELL_LAUNCHERS.has(launcher)) {
    return args.some((argument) => {
      const normalized = argument.trim().toLowerCase();
      if (/^-[^-]*c/.test(normalized)) return true;
      if (!normalized.startsWith('--')) return false;
      const option = normalized.slice(2).split(/[=:]/, 1)[0];
      if (!option) return false;
      const commandModes = launcher === 'fish' ? ['command', 'init-command'] : ['command'];
      return commandModes.some((mode) => mode.startsWith(option));
    });
  }
  if (POWERSHELL_LAUNCHERS.has(launcher)) {
    return args.some((argument) => {
      const normalized = argument
        .trim()
        .toLowerCase()
        .replace(/^[-/]+/, '')
        .split(/[=:]/, 1)[0];
      if (!normalized) return false;
      return (
        'command'.startsWith(normalized) ||
        'commandwithargs'.startsWith(normalized) ||
        'encodedcommand'.startsWith(normalized)
      );
    });
  }
  if (CMD_LAUNCHERS.has(launcher)) {
    return args.some((argument) => {
      const normalized = argument.trim().toLowerCase();
      if (/^-c(?:$|[=:])/.test(normalized)) return true;
      return normalized
        .split('/')
        .filter(Boolean)
        .some((part) => {
          const option = part.replace(/^-+/, '').split(/[=:]/, 1)[0];
          if (!option) return false;
          if (option.startsWith('c') || option.startsWith('k')) return true;
          return /^[adqefuvsck]+$/.test(option) && /[ck]/.test(option);
        });
    });
  }
  return false;
}

function validateRendererMcpConfig(config: unknown): string | null {
  const record = asRecord(config);
  if (!record || !['stdio', 'sse', 'streamableHttp'].includes(String(record.type))) {
    return 'MCP transport type must be stdio, sse, or streamableHttp.';
  }
  if (record.credentials !== undefined || record.credentialRef !== undefined) {
    return 'MCP credential references are managed by the main process.';
  }
  if (record.secretPatch !== undefined) {
    const patch = asRecord(record.secretPatch);
    if (
      !patch ||
      !['preserve', 'replace', 'clear'].includes(String(patch.operation)) ||
      Object.keys(patch).some((key) => key !== 'operation')
    ) {
      return 'MCP secret patch must select preserve, replace, or clear.';
    }
    const replacement = asRecord(record.type === 'stdio' ? record.env : record.headers);
    const hasReplacement = replacement !== null && Object.keys(replacement).length > 0;
    if ((patch.operation === 'replace') !== hasReplacement) {
      return 'MCP secret replacement must include new credential values.';
    }
  }

  if (record.type !== 'stdio') {
    if (typeof record.url !== 'string' || !record.url.trim()) return 'MCP URL is required.';
    try {
      const url = new URL(record.url);
      if (!['http:', 'https:'].includes(url.protocol)) return 'MCP URL must use HTTP or HTTPS.';
    } catch {
      return 'MCP URL must be a valid URL.';
    }
    if (record.auth !== undefined) {
      const auth = asRecord(record.auth);
      if (!auth || auth.kind !== 'oauth' || Object.keys(auth).some((key) => key !== 'kind')) {
        return 'MCP OAuth config accepts only the OAuth mode request.';
      }
      if (record.type !== 'streamableHttp') return 'MCP OAuth requires Streamable HTTP.';
      if (record.headers !== undefined) return 'MCP OAuth cannot be combined with manual headers.';
      if (!String(record.url).startsWith('https://')) return 'MCP OAuth requires HTTPS.';
    }
    return null;
  }

  const stdioConfig = config as McpServerConfig & { type: 'stdio' };

  const command = typeof stdioConfig.command === 'string' ? stdioConfig.command.trim() : '';
  if (!command) return 'MCP stdio command is required.';
  if (/[\r\n\0]/.test(command)) {
    return `MCP stdio command "${command}" is not allowed.`;
  }
  const launcher = command.split(/[\\/]/).at(-1)?.toLowerCase() ?? '';
  if (!Array.isArray(stdioConfig.args) && stdioConfig.args !== undefined) {
    return 'MCP stdio arguments must be an array of strings.';
  }
  if (stdioConfig.args?.some((arg) => typeof arg !== 'string' || /[\r\n\0]/.test(arg))) {
    return 'MCP stdio arguments cannot contain newlines.';
  }
  const args = stdioConfig.args ?? [];
  if (usesInlineShellCommand(launcher, args)) {
    return `MCP stdio command "${command}" is not allowed.`;
  }
  if (stdioConfig.env !== undefined && !asRecord(stdioConfig.env)) {
    return 'MCP stdio environment variables must be a string map.';
  }
  for (const [key, value] of Object.entries(stdioConfig.env ?? {})) {
    if (DISALLOWED_STDIO_ENV_KEYS.has(key.toUpperCase())) {
      return `MCP stdio env key "${key}" is not allowed.`;
    }
    if (
      !/^[A-Za-z_][A-Za-z0-9_]*$/.test(key) ||
      typeof value !== 'string' ||
      value.includes('\0')
    ) {
      return `MCP stdio env key "${key}" is invalid.`;
    }
  }
  return null;
}

function rendererRequestsOAuth(config: unknown): boolean {
  return asRecord(asRecord(config)?.auth)?.kind === 'oauth';
}

function rendererSecretOperation(config: unknown): { operation: 'preserve' | 'replace' | 'clear' } {
  const operation = asRecord(asRecord(config)?.secretPatch)?.operation;
  if (operation === 'preserve' || operation === 'replace' || operation === 'clear') {
    return { operation };
  }
  const record = asRecord(config);
  const hasReplacement =
    record?.type === 'stdio' ? record.env !== undefined : record?.headers !== undefined;
  return { operation: hasReplacement ? 'replace' : 'preserve' };
}

function stripRendererSecretPatch(config: McpServerConfig): McpServerConfig {
  const { secretPatch: _secretPatch, ...clean } = config as McpServerConfig & {
    secretPatch?: unknown;
  };
  return clean as McpServerConfig;
}

function normalizeRendererMcpConfig(
  config: McpServerConfig,
  current?: McpServerConfig,
  requestsOAuth = rendererRequestsOAuth(config)
): McpServerConfig {
  if (config.type === 'stdio') return config;
  const currentAuth = current && current.type !== 'stdio' ? current.auth : undefined;
  if (!requestsOAuth && currentAuth && config.headers !== undefined) {
    const { auth: _auth, credentials: _credentials, ...manualConfig } = config;
    return manualConfig as McpServerConfig;
  }
  if (!requestsOAuth && !currentAuth) return config;
  const sameResource =
    current !== undefined &&
    current.type !== 'stdio' &&
    canonicalizeOAuthResource(current.url) === canonicalizeOAuthResource(config.url);
  const credentialRef =
    currentAuth && sameResource ? currentAuth.credentialRef : mcpOAuthManager.createCredentialRef();
  const { headers: _headers, credentials: _credentials, ...safeConfig } = config;
  return { ...safeConfig, auth: { kind: 'oauth', credentialRef } } as McpServerConfig;
}

function oauthFailure() {
  return { ok: false as const, error: 'MCP OAuth operation failed.' };
}

function mergeRendererMcpUpdate(
  current: McpServerConfig | undefined,
  next: McpServerConfig
): McpServerConfig {
  if (!current || current.type !== next.type) return next;

  const shared = {
    ...(current.disabled !== undefined ? { disabled: current.disabled } : {}),
    ...(current.autoApprove !== undefined ? { autoApprove: [...current.autoApprove] } : {}),
    ...(current.timeout !== undefined ? { timeout: current.timeout } : {}),
    ...(next.disabled !== undefined ? { disabled: next.disabled } : {}),
    ...(next.autoApprove !== undefined ? { autoApprove: [...next.autoApprove] } : {}),
    ...(next.timeout !== undefined ? { timeout: next.timeout } : {}),
  };

  if (current.type === 'stdio' && next.type === 'stdio') {
    const env = { ...(current.env ?? {}), ...(next.env ?? {}) };
    return {
      ...current,
      ...next,
      ...(Object.keys(env).length > 0 ? { env } : {}),
      ...shared,
    };
  }

  if (current.type !== 'stdio' && next.type !== 'stdio') {
    const headers = { ...(current.headers ?? {}), ...(next.headers ?? {}) };
    return {
      ...current,
      ...next,
      ...(Object.keys(headers).length > 0 ? { headers } : {}),
      ...shared,
    } as McpServerConfig;
  }

  return next;
}

let connectionSnapshotRevision = 0;
let disposeConnectionsChanged: (() => void) | undefined;

function createRendererConnectionSnapshot() {
  return {
    revision: connectionSnapshotRevision,
    connections: mcpHostService.getConnections().map(serializeMcpConnectionForRenderer),
  };
}

function broadcastConnectionSnapshot(): void {
  connectionSnapshotRevision += 1;
  const snapshot = createRendererConnectionSnapshot();

  for (const window of BrowserWindow?.getAllWindows?.() ?? []) {
    try {
      if (window.isDestroyed() || window.webContents.isDestroyed?.()) continue;
      if (windowRegistryService.getByWebContentsId(window.webContents.id)?.type !== 'main') {
        continue;
      }
      window.webContents.send('mcp:connections-changed', snapshot);
    } catch {
      // A renderer can close between enumeration and delivery; keep notifying the others.
    }
  }
}

function stripExternalAgentCredentials(config: McpServerConfig): McpServerConfig {
  if (config.type === 'stdio') {
    const { env: _env, credentials: _credentials, ...safeConfig } = config;
    return safeConfig;
  }
  const { headers: _headers, credentials: _credentials, auth: _auth, ...safeConfig } = config;
  return safeConfig as McpServerConfig;
}

function validateImportBatch(servers: Record<string, McpServerConfig>): void {
  for (const [name, config] of Object.entries(servers)) {
    const nameError = validateServerName(name);
    if (nameError) throw new Error(nameError);
    const validationError = validateRendererMcpConfig(config);
    if (validationError) throw new Error(`Cannot import MCP server "${name}": ${validationError}`);
  }
}

async function importMcpServerBatch(
  servers: Record<string, McpServerConfig>
): Promise<{ imported: number; skipped: number }> {
  const protectedServers: Record<string, McpServerConfig> = {};
  const createdCredentialRefs: string[] = [];
  const newServerNames: string[] = [];
  try {
    for (const [name, config] of Object.entries(servers)) {
      if (mcpHostService.getPersistedServerConfig(name) || mcpHostService.getConnection(name)) {
        protectedServers[name] = config;
        continue;
      }
      const prepared = await mcpStaticCredentialStore.prepareMutation(config);
      protectedServers[name] = prepared.config;
      newServerNames.push(name);
      if (prepared.createdCredentialRef) createdCredentialRefs.push(prepared.createdCredentialRef);
    }
    return mcpHostService.importServers(protectedServers);
  } catch (error) {
    let recoveryIncomplete = false;
    for (const name of newServerNames) {
      try {
        if (
          isDeepStrictEqual(mcpHostService.getPersistedServerConfig(name), protectedServers[name])
        ) {
          await mcpHostService.removeServer(name);
        }
      } catch {
        recoveryIncomplete = true;
      }
    }
    let activeRefs: Set<string>;
    try {
      activeRefs = mcpHostService.getPersistedStaticCredentialRefs();
    } catch {
      activeRefs = new Set(createdCredentialRefs);
      recoveryIncomplete = true;
    }
    const cleanup = await Promise.allSettled(
      createdCredentialRefs
        .filter((credentialRef) => !activeRefs.has(credentialRef))
        .map((credentialRef) => mcpStaticCredentialStore.discardPreparedCredential(credentialRef))
    );
    if (cleanup.some((result) => result.status === 'rejected')) recoveryIncomplete = true;
    if (recoveryIncomplete) {
      throw new Error('MCP import failed and automatic recovery is incomplete.');
    }
    throw error;
  }
}

function readAllAgentMcpSources(): Array<{
  source: AgentMcpSource;
  servers: Record<string, McpServerConfig>;
}> {
  const sources: Array<{
    source: AgentMcpSource;
    servers: Record<string, McpServerConfig>;
  }> = [{ source: 'newcc', servers: mcpHostService.getPersistedServerConfigs() }];
  for (const source of ['codex', 'claude', 'hermes'] as const) {
    try {
      sources.push({ source, servers: readAgentMcpServers(source) });
    } catch {
      sources.push({ source, servers: {} });
    }
  }
  return sources;
}

export function registerMcpHostIpc(): void {
  disposeConnectionsChanged?.();
  disposeConnectionsChanged = mcpHostService.onConnectionsChanged?.(broadcastConnectionSnapshot);

  ipcMain.handle('mcp:add-server', (event, name: string, config: McpServerConfig) =>
    mcpStaticCredentialStore.runExclusive(async () => {
      if (!mainWindowAuthorized(event)) return mainWindowAccessError();
      try {
        const nameError = validateServerName(name);
        if (nameError) return { ok: false as const, error: nameError };
        const validationError = validateRendererMcpConfig(config);
        if (validationError) return { ok: false as const, error: validationError };
        const persistedBefore = mcpHostService.getPersistedServerConfig(name);
        const secretOperation = rendererSecretOperation(config);
        const prepared = await mcpStaticCredentialStore.prepareMutation(
          normalizeRendererMcpConfig(stripRendererSecretPatch(config)),
          undefined,
          secretOperation
        );
        try {
          const id = mcpHostService.addServer(name, prepared.config);
          return { ok: true as const, id };
        } catch (error) {
          let recoveryIncomplete = false;
          try {
            if (
              persistedBefore === undefined &&
              isDeepStrictEqual(mcpHostService.getPersistedServerConfig(name), prepared.config)
            ) {
              await mcpHostService.removeServer(name);
            }
          } catch {
            recoveryIncomplete = true;
          }
          const createdRef = prepared.createdCredentialRef;
          if (createdRef) {
            try {
              if (!mcpHostService.getPersistedStaticCredentialRefs().has(createdRef)) {
                await mcpStaticCredentialStore.discardPreparedCredential(createdRef);
              }
            } catch {
              recoveryIncomplete = true;
            }
          }
          if (recoveryIncomplete) {
            throw new Error('MCP add failed and automatic recovery is incomplete.');
          }
          throw error;
        }
      } catch (error) {
        return {
          ok: false as const,
          error: error instanceof Error ? error.message : String(error),
        };
      }
    })
  );

  ipcMain.handle(
    'mcp:update-server',
    (event, name: string, config: McpServerConfig, nextName?: string) =>
      mcpStaticCredentialStore.runExclusive(async () => {
        if (!mainWindowAuthorized(event)) return mainWindowAccessError();
        try {
          const currentNameError = validateServerName(name);
          if (currentNameError) return { ok: false as const, error: currentNameError };
          const nextNameError = validateServerName(nextName ?? name);
          if (nextNameError) return { ok: false as const, error: nextNameError };
          const validationError = validateRendererMcpConfig(config);
          if (validationError) return { ok: false as const, error: validationError };
          const secretOperation = rendererSecretOperation(config);
          const rendererConfig = stripRendererSecretPatch(config);
          const currentConfig = mcpHostService.getPersistedServerConfig(name);
          const mergedConfig = normalizeRendererMcpConfig(
            mergeRendererMcpUpdate(currentConfig, rendererConfig),
            currentConfig,
            rendererRequestsOAuth(rendererConfig)
          );
          const prepared = await mcpStaticCredentialStore.prepareMutation(
            mergedConfig,
            currentConfig,
            secretOperation
          );
          let previousStaticSnapshot;
          try {
            previousStaticSnapshot = prepared.previousCredentialRef
              ? await mcpStaticCredentialStore.snapshotEncrypted(prepared.previousCredentialRef)
              : undefined;
          } catch (error) {
            await mcpStaticCredentialStore
              .discardPreparedCredential(prepared.createdCredentialRef)
              .catch(() => undefined);
            throw error;
          }
          let id: string;
          try {
            id = await mcpHostService.updateServer(name, prepared.config, nextName);
          } catch (error) {
            let recoveryIncomplete = false;
            try {
              const persisted = mcpHostService.getPersistedServerConfig(nextName ?? name);
              if (currentConfig && isDeepStrictEqual(persisted, prepared.config)) {
                await mcpHostService.updateServer(nextName ?? name, currentConfig, name);
              }
            } catch {
              recoveryIncomplete = true;
            }
            const createdRef = prepared.createdCredentialRef;
            if (createdRef) {
              try {
                if (!mcpHostService.getPersistedStaticCredentialRefs().has(createdRef)) {
                  await mcpStaticCredentialStore.discardPreparedCredential(createdRef);
                }
              } catch {
                recoveryIncomplete = true;
              }
            }
            if (recoveryIncomplete) {
              throw new Error('MCP update failed and automatic recovery is incomplete.');
            }
            throw error;
          }
          const previousAuth =
            currentConfig && currentConfig.type !== 'stdio' ? currentConfig.auth : undefined;
          const nextAuth = prepared.config.type !== 'stdio' ? prepared.config.auth : undefined;
          if (previousAuth && previousAuth.credentialRef !== nextAuth?.credentialRef) {
            try {
              await mcpOAuthManager.clearServerAuth(previousAuth.credentialRef);
            } catch {
              let recoveryIncomplete = false;
              if (currentConfig) {
                try {
                  await mcpHostService.updateServer(nextName ?? name, currentConfig, name);
                } catch {
                  recoveryIncomplete = true;
                }
              }
              if (nextAuth) {
                try {
                  await mcpOAuthManager.clearServerAuth(nextAuth.credentialRef);
                } catch {
                  recoveryIncomplete = true;
                }
              }
              const createdRef = prepared.createdCredentialRef;
              if (createdRef) {
                try {
                  if (!mcpHostService.getPersistedStaticCredentialRefs().has(createdRef)) {
                    await mcpStaticCredentialStore.discardPreparedCredential(createdRef);
                  }
                } catch {
                  recoveryIncomplete = true;
                }
              }
              if (recoveryIncomplete) {
                throw new Error('MCP OAuth rotation failed and automatic recovery is incomplete.');
              }
              throw new Error('OAuth credential rotation could not be committed.');
            }
          }
          if (prepared.previousCredentialRef) {
            try {
              await mcpStaticCredentialStore.deleteIfUnreferenced(
                prepared.previousCredentialRef,
                mcpHostService.getPersistedStaticCredentialRefs()
              );
            } catch {
              let recoveryIncomplete = false;
              if (previousStaticSnapshot) {
                try {
                  await mcpStaticCredentialStore.restoreEncrypted(
                    prepared.previousCredentialRef,
                    previousStaticSnapshot
                  );
                } catch {
                  recoveryIncomplete = true;
                }
              }
              if (currentConfig) {
                try {
                  await mcpHostService.updateServer(nextName ?? name, currentConfig, name);
                } catch {
                  recoveryIncomplete = true;
                }
              }
              const createdRef = prepared.createdCredentialRef;
              if (createdRef) {
                try {
                  if (!mcpHostService.getPersistedStaticCredentialRefs().has(createdRef)) {
                    await mcpStaticCredentialStore.discardPreparedCredential(createdRef);
                  }
                } catch {
                  recoveryIncomplete = true;
                }
              }
              if (recoveryIncomplete) {
                throw new Error('MCP update failed and automatic recovery is incomplete.');
              }
              throw new Error('MCP update was rolled back because credential cleanup failed.');
            }
          }
          return { ok: true as const, id };
        } catch (error) {
          return {
            ok: false as const,
            error: error instanceof Error ? error.message : String(error),
          };
        }
      })
  );

  ipcMain.handle('mcp:remove-server', (event, name: string) =>
    mcpStaticCredentialStore.runExclusive(async () => {
      if (!mainWindowAuthorized(event)) return mainWindowAccessError();
      try {
        const existingConfig = mcpHostService.getPersistedServerConfig(name);
        const auth =
          existingConfig && existingConfig.type !== 'stdio' ? existingConfig.auth : undefined;
        const staticCredentialRef = existingConfig?.credentials?.credentialRef;
        const encryptedSnapshot = auth
          ? await mcpOAuthManager.snapshotEncrypted(auth.credentialRef)
          : undefined;
        const staticEncryptedSnapshot = staticCredentialRef
          ? await mcpStaticCredentialStore.snapshotEncrypted(staticCredentialRef)
          : undefined;
        await mcpHostService.removeServer(name);
        let localDeleted = false;
        if (auth) {
          try {
            localDeleted = (await mcpOAuthManager.clearServerAuth(auth.credentialRef)).localDeleted;
          } catch {
            let recoveryIncomplete = false;
            if (encryptedSnapshot) {
              try {
                await mcpOAuthManager.restoreEncrypted(auth.credentialRef, encryptedSnapshot);
              } catch {
                recoveryIncomplete = true;
              }
            }
            if (existingConfig) {
              try {
                mcpHostService.addServer(name, existingConfig);
              } catch {
                recoveryIncomplete = true;
              }
            }
            if (recoveryIncomplete) {
              throw new Error('MCP removal failed and automatic recovery is incomplete.');
            }
            throw new Error('MCP removal was rolled back because OAuth cleanup failed.');
          }
        }
        if (staticCredentialRef) {
          try {
            localDeleted = await mcpStaticCredentialStore.deleteIfUnreferenced(
              staticCredentialRef,
              mcpHostService.getPersistedStaticCredentialRefs()
            );
          } catch {
            let recoveryIncomplete = false;
            if (staticEncryptedSnapshot) {
              try {
                await mcpStaticCredentialStore.restoreEncrypted(
                  staticCredentialRef,
                  staticEncryptedSnapshot
                );
              } catch {
                recoveryIncomplete = true;
              }
            }
            if (existingConfig) {
              try {
                mcpHostService.addServer(name, existingConfig);
              } catch {
                recoveryIncomplete = true;
              }
            }
            if (recoveryIncomplete) {
              throw new Error('MCP removal failed and automatic recovery is incomplete.');
            }
            throw new Error('MCP removal was rolled back because credential cleanup failed.');
          }
        }
        return { ok: true as const, localDeleted, remoteRevoked: false };
      } catch (error) {
        return {
          ok: false as const,
          error: error instanceof Error ? error.message : String(error),
        };
      }
    })
  );

  ipcMain.handle('mcp:restart-server', async (event, name: string) => {
    if (!mainWindowAuthorized(event)) return mainWindowAccessError();
    try {
      await mcpHostService.restartServer(name);
      return { ok: true as const };
    } catch (error) {
      return { ok: false as const, error: error instanceof Error ? error.message : String(error) };
    }
  });

  ipcMain.handle('mcp:toggle-server-disabled', (event, name: string, disabled: boolean) =>
    mcpStaticCredentialStore.runExclusive(async () => {
      if (!mainWindowAuthorized(event)) return mainWindowAccessError();
      try {
        await mcpHostService.toggleServerDisabled(name, disabled);
        return { ok: true as const };
      } catch (error) {
        return {
          ok: false as const,
          error: error instanceof Error ? error.message : String(error),
        };
      }
    })
  );

  ipcMain.handle(
    'mcp:toggle-tool-auto-approve',
    (event, serverName: string, toolNames: string[], shouldAllow: boolean) =>
      mcpStaticCredentialStore.runExclusive(async () => {
        if (!mainWindowAuthorized(event)) return mainWindowAccessError();
        try {
          await mcpHostService.toggleToolAutoApprove(serverName, toolNames, shouldAllow);
          return { ok: true as const };
        } catch (error) {
          return {
            ok: false as const,
            error: error instanceof Error ? error.message : String(error),
          };
        }
      })
  );

  ipcMain.handle(
    'mcp:call-tool',
    async (_event, _serverName: string, _toolName: string, _args?: Record<string, unknown>) => {
      return {
        ok: false as const,
        error: 'Renderer MCP tool execution is disabled; use the Tool Registry approval path.',
      };
    }
  );

  ipcMain.handle('mcp:get-connections', async (event) => {
    if (!mainWindowAuthorized(event)) return mainWindowAccessError();
    try {
      return createRendererConnectionSnapshot();
    } catch (error) {
      return { ok: false as const, error: error instanceof Error ? error.message : String(error) };
    }
  });

  ipcMain.handle('mcp:get-tools', async (event) => {
    if (!mainWindowAuthorized(event)) return mainWindowAccessError();
    try {
      return mcpHostService.getTools();
    } catch (error) {
      return { ok: false as const, error: error instanceof Error ? error.message : String(error) };
    }
  });

  ipcMain.handle('mcp:discover-tools', async (event, name: string) => {
    if (!mainWindowAuthorized(event)) return mainWindowAccessError();
    try {
      return await mcpHostService.discoverTools(name);
    } catch (error) {
      return { ok: false as const, error: error instanceof Error ? error.message : String(error) };
    }
  });

  ipcMain.handle('mcp:initiate-oauth', async (event, serverName: string) => {
    if (!mainWindowAuthorized(event)) return mainWindowAccessError();
    try {
      const connection = mcpHostService.getConnection(serverName);
      const config = connection?.server.config;
      if (!connection || !config || config.type === 'stdio' || !config.auth) return oauthFailure();
      await mcpOAuthManager.startOAuthFlow(
        serverName,
        config.url,
        config.auth.credentialRef,
        async () => mcpHostService.restartServer(serverName)
      );
      return { ok: true as const };
      // OAuth flow failure returns a uniform safe failure; details remain out of band.
    } catch {
      return oauthFailure();
    }
  });

  ipcMain.handle('mcp:cancel-oauth', async (event, serverName: string) => {
    if (!mainWindowAuthorized(event)) return mainWindowAccessError();
    try {
      const config = mcpHostService.getConnection(serverName)?.server.config;
      if (!config || config.type === 'stdio' || !config.auth) return oauthFailure();
      await mcpOAuthManager.cancelOAuth(config.auth.credentialRef);
      return { ok: true as const };
      // OAuth cancel failure returns a uniform safe failure; details remain out of band.
    } catch {
      return oauthFailure();
    }
  });

  ipcMain.handle('mcp:clear-oauth', (event, serverName: string) =>
    mcpStaticCredentialStore.runExclusive(async () => {
      if (!mainWindowAuthorized(event)) return mainWindowAccessError();
      try {
        const connection = mcpHostService.getConnection(serverName);
        if (!connection) {
          return { ok: false as const, error: `MCP server "${serverName}" not found.` };
        }
        const config = connection.server.config;
        if (config.type === 'stdio' || !config.auth) return oauthFailure();
        const oldRef = config.auth.credentialRef;
        const encryptedSnapshot = await mcpOAuthManager.snapshotEncrypted(oldRef);
        const result = await mcpOAuthManager.clearServerAuth(oldRef);
        try {
          await mcpHostService.updateServer(serverName, {
            ...config,
            auth: { kind: 'oauth', credentialRef: mcpOAuthManager.createCredentialRef() },
          });
        } catch {
          if (encryptedSnapshot) await mcpOAuthManager.restoreEncrypted(oldRef, encryptedSnapshot);
          throw new Error('OAuth clear was rolled back because settings rotation failed.');
        }
        await mcpHostService.disconnectServer(serverName);
        return { ok: true as const, ...result };
        // OAuth clear failure returns a uniform safe failure; details remain out of band.
      } catch {
        return oauthFailure();
      }
    })
  );

  ipcMain.handle('mcp:import-from-claude-code', (event) =>
    mcpStaticCredentialStore.runExclusive(async () => {
      if (!mainWindowAuthorized(event)) return mainWindowAccessError();
      try {
        const servers = readAgentMcpServers('claude');
        validateImportBatch(servers);
        return { ok: true as const, ...(await importMcpServerBatch(servers)) };
      } catch (error) {
        return {
          ok: false as const,
          imported: 0,
          skipped: 0,
          error: error instanceof Error ? error.message : String(error),
        };
      }
    })
  );

  ipcMain.handle('mcp:discover-agent-capabilities', (event) => {
    if (!mainWindowAuthorized(event)) return mainWindowAccessError();
    try {
      return { ok: true as const, inventory: buildAgentMcpInventory(readAllAgentMcpSources()) };
    } catch {
      return { ok: false as const, error: 'Agent capability discovery failed.' };
    }
  });

  ipcMain.handle('mcp:import-from-agent', (event, source: unknown) =>
    mcpStaticCredentialStore.runExclusive(async () => {
      if (!mainWindowAuthorized(event)) return mainWindowAccessError();
      if (!['codex', 'claude', 'hermes'].includes(String(source))) {
        return {
          ok: false as const,
          imported: 0,
          skipped: 0,
          incompatible: 0,
          error: 'Unsupported agent source.',
        };
      }
      try {
        const importedSource = source as Exclude<AgentMcpSource, 'newcc'>;
        const sourceServers = readAgentMcpServers(importedSource);
        const existingFingerprints = new Set(
          Object.values(mcpHostService.getPersistedServerConfigs()).map(fingerprintMcpServerConfig)
        );
        const compatible: Record<string, McpServerConfig> = {};
        let skipped = 0;
        let incompatible = 0;
        for (const [name, rawConfig] of Object.entries(sourceServers)) {
          if (existingFingerprints.has(fingerprintMcpServerConfig(rawConfig))) {
            skipped += 1;
            continue;
          }
          const config = stripExternalAgentCredentials(rawConfig);
          if (validateServerName(name) || validateRendererMcpConfig(config)) {
            incompatible += 1;
            continue;
          }
          compatible[name] = config;
        }
        const result = await importMcpServerBatch(compatible);
        return {
          ok: true as const,
          imported: result.imported,
          skipped: skipped + result.skipped,
          incompatible,
        };
      } catch {
        return {
          ok: false as const,
          imported: 0,
          skipped: 0,
          incompatible: 0,
          error: 'Agent MCP import failed.',
        };
      }
    })
  );
}
