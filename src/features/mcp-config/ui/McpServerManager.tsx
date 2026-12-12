import { KeyRound, Pencil, Plus, RefreshCw, Trash2 } from 'lucide-react';
import { useCallback, useState } from 'react';
import { Button, DesktopOnlyNotice, Panel, StatusBadge, Toggle } from '../../../shared/ui';
import { McpBrandIcon } from '../../../shared/ui/McpBrandIcons';
import { formatMcpArgs, parseMcpArgs } from '../model/mcpArgs';
import { installMcpJsonEntries, parseMcpJsonImport } from '../model/mcpJsonImport';
import { mcpRemovalConfirmation } from '../model/mcpRemoval';
import {
  type McpConnection,
  type McpConnectionStatus,
  type McpServerConfig,
  type TransportType,
  type UseMcpConnections,
} from '../model/useMcpConnections';

interface EnvPair {
  key: string;
  value: string;
}

interface McpFormState {
  name: string;
  command: string;
  args: string;
  transport: TransportType;
  url: string;
  envPairs: EnvPair[];
  clearStoredCredentials: boolean;
}

interface McpServerManagerProps {
  mcp: UseMcpConnections;
  language?: string;
}

interface McpManagerCopy {
  servers: string;
  serversDesc: string;
  addServer: string;
  name: string;
  transport: string;
  command: string;
  args: string;
  url: string;
  envVars: string;
  addEnv: string;
  cancel: string;
  save: string;
  update: string;
  empty: string;
  desktopOnly: string;
  statusConnecting: string;
  statusConnected: string;
  statusDisconnected: string;
  statusError: string;
  importJson: string;
  importLabel: string;
  importFromClaudeCode: string;
  importFromCodex: string;
  importCompatibleConfig: string;
  importingLabel: string;
  importComplete: (imported: number, skipped: number, incompatible: number) => string;
  authorize: string;
  reauthorize: string;
  cancelAuthorization: string;
  clearAuthorization: string;
  clearStoredCredentials: string;
  oauthStatus: (state: ElectronMcpAuthState['state']) => string;
}

const EN: McpManagerCopy = {
  servers: 'MCP servers',
  serversDesc: 'Manage Model Context Protocol server connections and discoverable tools.',
  addServer: 'Add server',
  name: 'Name',
  transport: 'Transport type',
  command: 'Command',
  args: 'Arguments',
  url: 'URL',
  envVars: 'Environment variables',
  addEnv: 'Add',
  cancel: 'Cancel',
  save: 'Save',
  update: 'Update',
  empty: 'No MCP servers configured. Add one to get started.',
  desktopOnly: 'Available in the desktop app',
  statusConnecting: 'Connecting',
  statusConnected: 'Connected',
  statusDisconnected: 'Disconnected',
  statusError: 'Error',
  importJson: 'Import JSON',
  importLabel: 'Import',
  importFromClaudeCode: 'Import from Claude Code',
  importFromCodex: 'Import from Codex',
  importCompatibleConfig: 'Import compatible config',
  importingLabel: 'Importing...',
  importComplete: (imported: number, skipped: number, incompatible: number) =>
    `Import complete: ${imported} new, ${skipped} duplicate, ${incompatible} incompatible`,
  authorize: 'Authorize',
  reauthorize: 'Reauthorize',
  cancelAuthorization: 'Cancel authorization',
  clearAuthorization: 'Clear authorization',
  clearStoredCredentials: 'Clear stored credentials when saving',
  oauthStatus: (state) =>
    ({
      none: 'OAuth not configured',
      'auth-required': 'Authorization required',
      discovering: 'Discovering OAuth service',
      'awaiting-callback': 'Waiting for browser authorization',
      exchanging: 'Completing authorization',
      authorized: 'OAuth authorized',
      refreshing: 'Refreshing authorization',
      cancelled: 'Authorization cancelled',
      expired: 'Authorization expired',
      error: 'OAuth authorization error',
    })[state],
};

const ZH: McpManagerCopy = {
  servers: 'MCP 服务',
  serversDesc: '管理 Model Context Protocol 服务连接和可发现工具。',
  addServer: '添加服务',
  name: '名称',
  transport: '传输类型',
  command: '命令',
  args: '参数',
  url: 'URL',
  envVars: '环境变量',
  addEnv: '添加',
  cancel: '取消',
  save: '保存',
  update: '更新',
  empty: '尚未配置 MCP 服务。添加一个服务即可开始。',
  desktopOnly: '仅桌面应用可用',
  statusConnecting: '连接中',
  statusConnected: '已连接',
  statusDisconnected: '已断开',
  statusError: '错误',
  importJson: '导入 JSON',
  importLabel: '导入',
  importFromClaudeCode: '从 Claude Code 导入',
  importFromCodex: '从 Codex 导入',
  importCompatibleConfig: '导入兼容配置',
  importingLabel: '导入中...',
  importComplete: (imported: number, skipped: number, incompatible: number) =>
    `导入完成：${imported} 个新增，${skipped} 个重复，${incompatible} 个不兼容`,
  authorize: '授权',
  reauthorize: '重新授权',
  cancelAuthorization: '取消授权',
  clearAuthorization: '清除授权',
  clearStoredCredentials: '保存时清除已存储的凭据',
  oauthStatus: (state) =>
    ({
      none: '未配置 OAuth',
      'auth-required': '需要授权',
      discovering: '正在发现 OAuth 服务',
      'awaiting-callback': '正在等待浏览器授权',
      exchanging: '正在完成授权',
      authorized: 'OAuth 已授权',
      refreshing: '正在刷新授权',
      cancelled: '授权已取消',
      expired: '授权已过期',
      error: 'OAuth 授权错误',
    })[state],
};

const transportOptions: { value: TransportType; label: string }[] = [
  { value: 'stdio', label: 'stdio' },
  { value: 'sse', label: 'SSE' },
  { value: 'streamable-http', label: 'Streamable HTTP' },
];

const emptyForm: McpFormState = {
  name: '',
  command: '',
  args: '[]',
  transport: 'stdio',
  url: '',
  envPairs: [],
  clearStoredCredentials: false,
};

const statusToBadge: Record<McpConnectionStatus, 'pending' | 'running' | 'complete' | 'error'> = {
  connecting: 'running',
  connected: 'complete',
  disconnected: 'pending',
  error: 'error',
};

function buildEnvRecord(pairs: EnvPair[]): Record<string, string> {
  const env: Record<string, string> = {};
  for (const { key, value } of pairs) {
    if (key.trim()) env[key.trim()] = value;
  }
  return env;
}

function mcpCommandLabel(config: McpServerConfig): string {
  if (config.type === 'stdio') {
    return [config.command, ...(config.args ?? [])].filter(Boolean).join(' ');
  }
  return config.url;
}

function formToConfig(form: McpFormState): McpServerConfig {
  const secretPatch = {
    operation: form.clearStoredCredentials ? ('clear' as const) : ('preserve' as const),
  };
  if (form.transport === 'stdio') {
    const env = buildEnvRecord(form.envPairs);
    return {
      type: 'stdio',
      command: form.command.trim(),
      args: parseMcpArgs(form.args),
      ...(form.clearStoredCredentials
        ? { secretPatch }
        : Object.keys(env).length > 0
          ? { env, secretPatch: { operation: 'replace' } }
          : { secretPatch }),
    };
  }
  return {
    type: form.transport === 'streamable-http' ? 'streamableHttp' : 'sse',
    url: form.url.trim(),
    secretPatch,
  };
}

/**
 * Full MCP server lifecycle UI (add / edit / delete / enable / discover tools).
 * Single source of truth for configured-server management — hosted by the
 * Plugins hub MCP tab. Connection state and IPC live in {@link useMcpConnections}.
 */
export function McpServerManager({ mcp, language = 'en' }: McpServerManagerProps) {
  const copy = language.toLowerCase().startsWith('zh') ? ZH : EN;
  const statusLabel: Record<McpConnectionStatus, string> = {
    connecting: copy.statusConnecting,
    connected: copy.statusConnected,
    disconnected: copy.statusDisconnected,
    error: copy.statusError,
  };

  const { connections, error } = mcp;
  const [isFormOpen, setIsFormOpen] = useState(false);
  const [editingName, setEditingName] = useState<string | null>(null);
  const [form, setForm] = useState<McpFormState>({ ...emptyForm });
  const [formError, setFormError] = useState('');
  const [jsonPaste, setJsonPaste] = useState('');
  const [jsonError, setJsonError] = useState('');
  const [showJsonImport, setShowJsonImport] = useState(false);
  const [jsonImporting, setJsonImporting] = useState(false);
  const [importing, setImporting] = useState<'codex' | 'claude' | 'hermes' | null>(null);
  const [importResult, setImportResult] = useState<{
    imported: number;
    skipped: number;
    incompatible: number;
  } | null>(null);
  const [importError, setImportError] = useState('');

  const openAddForm = useCallback(() => {
    setEditingName(null);
    setForm({ ...emptyForm });
    setFormError('');
    setIsFormOpen(true);
  }, []);

  const openEditForm = useCallback((connection: McpConnection) => {
    const cfg = connection.server.config;
    const envPairs =
      cfg.type === 'stdio'
        ? Object.entries(cfg.env ?? {}).map(([key, value]) => ({ key, value }))
        : [];
    setEditingName(connection.server.name);
    setForm({
      name: connection.server.name,
      command: cfg.type === 'stdio' ? cfg.command : '',
      args: cfg.type === 'stdio' ? formatMcpArgs(cfg.args) : '[]',
      transport: cfg.type === 'streamableHttp' ? 'streamable-http' : cfg.type,
      url: cfg.type !== 'stdio' ? cfg.url : '',
      envPairs,
      clearStoredCredentials: false,
    });
    setFormError('');
    setIsFormOpen(true);
  }, []);

  const submit = useCallback(async () => {
    try {
      setFormError('');
      const ok = await mcp.saveServer(editingName, form.name.trim(), formToConfig(form));
      if (ok) {
        setForm({ ...emptyForm });
        setEditingName(null);
        setIsFormOpen(false);
      }
    } catch (error) {
      setFormError(error instanceof Error ? error.message : String(error));
    }
  }, [mcp, form, editingName]);

  const updateEnvPair = useCallback((index: number, field: 'key' | 'value', val: string) => {
    setForm((f) => {
      const pairs = [...f.envPairs];
      pairs[index] = { ...pairs[index], [field]: val };
      return { ...f, envPairs: pairs };
    });
  }, []);

  const addEnvPair = useCallback(() => {
    setForm((f) => ({ ...f, envPairs: [...f.envPairs, { key: '', value: '' }] }));
  }, []);

  const removeEnvPair = useCallback((index: number) => {
    setForm((f) => ({ ...f, envPairs: f.envPairs.filter((_, i) => i !== index) }));
  }, []);

  const confirmRemoveServer = useCallback(
    (name: string) => {
      if (window.confirm(mcpRemovalConfirmation(name, language))) {
        void mcp.removeServer(name);
      }
    },
    [language, mcp]
  );

  const handleImportFromAgent = useCallback(
    async (source: 'codex' | 'claude' | 'hermes') => {
      const api = window.electronAPI?.mcp;
      if (!api?.importFromClaudeCode || !api.importFromAgent) return;

      try {
        setImporting(source);
        setImportResult(null);
        setImportError('');
        const result =
          source === 'claude'
            ? await api.importFromClaudeCode()
            : await api.importFromAgent(source);
        if (!result.ok) {
          setImportError(result.error || copy.statusError);
          return;
        }
        setImportResult({
          imported: result.imported,
          skipped: result.skipped,
          incompatible:
            'incompatible' in result && typeof result.incompatible === 'number'
              ? result.incompatible
              : 0,
        });
        if (result.imported > 0) {
          await mcp.refresh();
        }
      } catch (error) {
        setImportError(error instanceof Error ? error.message : String(error));
      } finally {
        setImporting(null);
      }
    },
    [copy.statusError, mcp]
  );

  const handleJsonImport = useCallback(async () => {
    const api = window.electronAPI?.mcp;
    try {
      if (!api?.addServer || !api.removeServer) {
        throw new Error(copy.desktopOnly);
      }
      setJsonError('');
      setJsonImporting(true);
      const entries = parseMcpJsonImport(JSON.parse(jsonPaste) as unknown);
      await installMcpJsonEntries(entries, api);
      await mcp.refresh();
      setImportResult({ imported: entries.length, skipped: 0, incompatible: 0 });
      setJsonPaste('');
      setShowJsonImport(false);
    } catch (e) {
      setJsonError(e instanceof Error ? e.message : 'Invalid JSON format');
    } finally {
      setJsonImporting(false);
    }
  }, [copy.desktopOnly, jsonPaste, mcp]);

  const isSaveDisabled =
    !form.name.trim() || (form.transport === 'stdio' ? !form.command.trim() : !form.url.trim());

  return (
    <section className="space-y-4" data-mcp-server-manager>
      <div className="flex items-start justify-between gap-3">
        <div>
          <div className="text-sm font-medium text-text-100">{copy.servers}</div>
          <p className="mt-1 max-w-2xl text-xs leading-5 text-text-400">{copy.serversDesc}</p>
        </div>
        <div className="flex flex-wrap justify-end gap-2">
          <Button
            variant="secondary"
            size="sm"
            onClick={() => void handleImportFromAgent('codex')}
            disabled={importing !== null}
          >
            {importing === 'codex' ? copy.importingLabel : copy.importFromCodex}
          </Button>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => void handleImportFromAgent('claude')}
            disabled={importing !== null}
          >
            {importing === 'claude' ? copy.importingLabel : copy.importFromClaudeCode}
          </Button>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => void handleImportFromAgent('hermes')}
            disabled={importing !== null}
          >
            {importing === 'hermes' ? copy.importingLabel : copy.importCompatibleConfig}
          </Button>
          <Button variant="secondary" size="sm" onClick={() => setShowJsonImport(!showJsonImport)}>
            {copy.importJson}
          </Button>
          <Button variant="primary" size="sm" onClick={openAddForm}>
            <Plus size={14} />
            {copy.addServer}
          </Button>
        </div>
      </div>

      {error && <DesktopOnlyNotice title={copy.desktopOnly} description={error} />}
      {importError && <DesktopOnlyNotice title={copy.statusError} description={importError} />}

      {importResult && (
        <div
          className={`rounded-md border px-3 py-2 text-sm ${
            importResult.imported > 0
              ? 'border-success/30 bg-success/10 text-success'
              : 'border-border bg-control text-text-400'
          }`}
        >
          {copy.importComplete(
            importResult.imported,
            importResult.skipped,
            importResult.incompatible
          )}
        </div>
      )}

      {showJsonImport && (
        <Panel tone="elevated" className="p-4">
          <div className="space-y-3">
            <div className="text-xs text-text-400">
              {language.startsWith('zh')
                ? '粘贴 MCP 服务器配置 JSON（支持 mcp.json 格式或单个服务器配置）'
                : 'Paste MCP server config JSON (supports mcp.json format or single server config)'}
            </div>
            <textarea
              value={jsonPaste}
              onChange={(e) => setJsonPaste(e.target.value)}
              placeholder={JSON.stringify(
                {
                  mcpServers: { 'server-name': { command: 'npx', args: ['-y', 'server-package'] } },
                },
                null,
                2
              )}
              className="h-40 w-full rounded-md border border-border bg-panel p-3 font-mono text-sm text-text-100 outline-none focus:ring-1 focus:ring-accent/15"
            />
            {jsonError && <div className="text-xs text-danger">{jsonError}</div>}
            <div className="flex gap-2">
              <Button
                variant="primary"
                size="sm"
                onClick={() => void handleJsonImport()}
                disabled={!jsonPaste.trim() || jsonImporting}
              >
                {jsonImporting ? copy.importingLabel : copy.importLabel}
              </Button>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => {
                  setShowJsonImport(false);
                  setJsonPaste('');
                  setJsonError('');
                }}
              >
                {copy.cancel}
              </Button>
            </div>
          </div>
        </Panel>
      )}

      {isFormOpen && (
        <Panel tone="elevated" className="p-4">
          <div className="grid gap-3 md:grid-cols-2">
            <label className="space-y-1.5 text-xs text-text-400">
              <span>{copy.name}</span>
              <input
                value={form.name}
                onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
                className="h-9 w-full rounded-md border border-border bg-panel px-3 text-sm text-text-100 outline-none focus:ring-1 focus:ring-accent/15"
              />
            </label>

            <div className="space-y-1.5 text-xs text-text-400">
              <span>{copy.transport}</span>
              <div className="flex h-9 items-center gap-3">
                {transportOptions.map((opt) => (
                  <label key={opt.value} className="flex cursor-pointer items-center gap-1.5">
                    <input
                      type="radio"
                      name="mcp-transport"
                      value={opt.value}
                      checked={form.transport === opt.value}
                      onChange={() => setForm((f) => ({ ...f, transport: opt.value }))}
                      className="accent-accent"
                    />
                    <span className="text-text-300">{opt.label}</span>
                  </label>
                ))}
              </div>
            </div>

            {form.transport === 'stdio' && (
              <>
                <label className="space-y-1.5 text-xs text-text-400">
                  <span>{copy.command}</span>
                  <input
                    value={form.command}
                    onChange={(e) => setForm((f) => ({ ...f, command: e.target.value }))}
                    className="h-9 w-full rounded-md border border-border bg-panel px-3 text-sm text-text-100 outline-none focus:ring-1 focus:ring-accent/15"
                  />
                </label>
                <label className="space-y-1.5 text-xs text-text-400 md:col-span-1">
                  <span>{copy.args}</span>
                  <input
                    value={form.args}
                    onChange={(e) => setForm((f) => ({ ...f, args: e.target.value }))}
                    placeholder={'["--port", "3000", "--verbose"]'}
                    className="h-9 w-full rounded-md border border-border bg-panel px-3 text-sm text-text-100 outline-none focus:ring-1 focus:ring-accent/15"
                  />
                </label>
              </>
            )}

            {form.transport !== 'stdio' && (
              <label className="space-y-1.5 text-xs text-text-400 md:col-span-2">
                <span>{copy.url}</span>
                <input
                  value={form.url}
                  onChange={(e) => setForm((f) => ({ ...f, url: e.target.value }))}
                  placeholder="http://localhost:3000/sse"
                  className="h-9 w-full rounded-md border border-border bg-panel px-3 text-sm text-text-100 outline-none focus:ring-1 focus:ring-accent/15"
                />
              </label>
            )}
          </div>

          {formError && <p className="mt-3 text-xs text-danger">{formError}</p>}

          <div className="mt-4 space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-xs text-text-400">{copy.envVars}</span>
              <button
                type="button"
                onClick={addEnvPair}
                className="flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-accent hover:bg-control-hover"
              >
                <Plus size={11} />
                {copy.addEnv}
              </button>
            </div>
            {form.envPairs.map((pair, idx) => (
              <div key={idx} className="flex items-center gap-2">
                <input
                  value={pair.key}
                  onChange={(e) => updateEnvPair(idx, 'key', e.target.value)}
                  placeholder="KEY"
                  className="h-8 w-1/3 rounded-md border border-border bg-panel px-2 text-xs text-text-100 outline-none focus:ring-1 focus:ring-accent/15"
                />
                <input
                  value={pair.value}
                  onChange={(e) => updateEnvPair(idx, 'value', e.target.value)}
                  placeholder="value"
                  className="h-8 flex-1 rounded-md border border-border bg-panel px-2 text-xs text-text-100 outline-none focus:ring-1 focus:ring-accent/15"
                />
                <button
                  type="button"
                  onClick={() => removeEnvPair(idx)}
                  className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-text-500 hover:bg-control-hover hover:text-text-200"
                  aria-label="Remove variable"
                >
                  <Trash2 size={12} />
                </button>
              </div>
            ))}
          </div>

          <div className="mt-3 flex justify-end gap-2">
            {editingName && (
              <label className="mr-auto flex items-center gap-2 text-xs text-text-400">
                <input
                  type="checkbox"
                  checked={form.clearStoredCredentials}
                  onChange={(event) =>
                    setForm((current) => ({
                      ...current,
                      clearStoredCredentials: event.target.checked,
                    }))
                  }
                  className="accent-accent"
                />
                {copy.clearStoredCredentials}
              </label>
            )}
            <Button
              variant="subtle"
              size="sm"
              onClick={() => {
                setIsFormOpen(false);
                setEditingName(null);
              }}
            >
              {copy.cancel}
            </Button>
            <Button
              variant="primary"
              size="sm"
              onClick={() => void submit()}
              disabled={isSaveDisabled}
            >
              {editingName ? copy.update : copy.save}
            </Button>
          </div>
        </Panel>
      )}

      <div className="grid gap-3">
        {connections.map((connection) => (
          <Panel key={connection.server.name} className="p-4">
            <div className="flex items-start gap-3">
              <span className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-md border border-border bg-control text-text-400">
                <McpBrandIcon {...connection.server} {...connection.server.config} size={20} />
              </span>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <div className="truncate text-sm font-medium text-text-100">
                    {connection.server.name}
                  </div>
                  <StatusBadge
                    status={statusToBadge[connection.status]}
                    label={statusLabel[connection.status]}
                  />
                </div>
                <p className="mt-1 font-mono text-xs leading-5 text-text-400">
                  {mcpCommandLabel(connection.server.config)}
                </p>
                {connection.server.error && (
                  <p className="mt-1 text-xs leading-5 text-danger">{connection.server.error}</p>
                )}
                {connection.auth ? (
                  <div
                    className="mt-2 flex flex-wrap items-center gap-2 text-xs text-text-300"
                    role="status"
                    aria-label={copy.oauthStatus(connection.auth.state)}
                    data-mcp-oauth-status={connection.auth.state}
                  >
                    <KeyRound size={13} aria-hidden="true" />
                    <span>{copy.oauthStatus(connection.auth.state)}</span>
                    {connection.auth.canAuthorize ? (
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={() => void mcp.authorizeOAuth(connection.server.name)}
                      >
                        {connection.auth.state === 'authorized' ? copy.reauthorize : copy.authorize}
                      </Button>
                    ) : null}
                    {connection.auth.canCancel ? (
                      <Button
                        variant="subtle"
                        size="sm"
                        onClick={() => void mcp.cancelOAuth(connection.server.name)}
                      >
                        {copy.cancelAuthorization}
                      </Button>
                    ) : null}
                    {connection.auth.canClear ? (
                      <Button
                        variant="subtle"
                        size="sm"
                        onClick={() => void mcp.clearOAuth(connection.server.name)}
                      >
                        {copy.clearAuthorization}
                      </Button>
                    ) : null}
                  </div>
                ) : null}
                {(connection.server.tools ?? []).length > 0 && (
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {(connection.server.tools ?? []).map((tool) => (
                      <span
                        key={tool.name}
                        className="rounded-full border border-border bg-control px-2 py-0.5 text-[11px] text-text-400"
                      >
                        {tool.name}
                      </span>
                    ))}
                  </div>
                )}
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <Toggle
                  checked={!connection.server.disabled}
                  onChange={() => void mcp.toggleConnection(connection)}
                  aria-label={`${connection.server.name} enabled`}
                />
                <Button
                  variant="subtle"
                  size="sm"
                  onClick={() => openEditForm(connection)}
                  aria-label="Edit server"
                >
                  <Pencil size={14} />
                </Button>
                <Button
                  variant="subtle"
                  size="sm"
                  onClick={() => void mcp.discoverTools(connection.server.name)}
                  disabled={connection.status !== 'connected'}
                >
                  <RefreshCw size={14} />
                </Button>
                <Button
                  variant="danger"
                  size="sm"
                  onClick={() => confirmRemoveServer(connection.server.name)}
                  aria-label={`Remove ${connection.server.name}`}
                >
                  <Trash2 size={14} />
                </Button>
              </div>
            </div>
          </Panel>
        ))}
      </div>

      {connections.length === 0 && !isFormOpen && (
        <div className="rounded-lg border border-dashed border-border bg-control/35 px-4 py-6 text-center text-xs text-text-500">
          {copy.empty}
        </div>
      )}
    </section>
  );
}
