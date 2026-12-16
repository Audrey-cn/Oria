import { ExternalLink, Loader2, Plus } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { sanitizeBrandDisplayText } from '../../../shared/brand';
import { isManagedBuiltinConnector } from '../../../shared/lib/capabilityLifecycle';

import {
  Button,
  SettingsActionGroup,
  SettingsRow,
  SettingsRowStack,
  SettingsStateRow,
} from '../../../shared/ui';
import { McpBrandIcon } from '../../../shared/ui/McpBrandIcons';
import Toggle from '../../../shared/ui/Toggle';
import type {
  OriaCoreCapabilityHubsController,
  OriaCoreMcpManagement,
} from '../hooks/useOriaCoreCapabilityHubs';
import {
  MCP_OAUTH_MAX_CONSECUTIVE_FAILURES,
  MCP_OAUTH_POLL_LIMIT,
  MCP_OAUTH_POLL_MS,
  type OriaCoreMcpOAuthState,
} from '../hooks/useOriaCoreCapabilityHubs.types';
import { oriaCoreInvalidationBus } from '../model/oriaCoreInvalidationBus';
import {
  OriaCoreHubEmptyState,
  OriaCoreHubErrorState,
  OriaCoreHubLoadingState,
  HubPanelChrome,
  type HubPanelChromeCopy,
} from './HubPanelChrome';

const hubCopy = {
  en: {
    title: 'MCP servers',
    addServer: 'Add server',
    serverName: 'Server name',
    removeServer: 'Remove',
    removingServer: 'Removing…',
    addingServer: 'Adding…',
    cancel: 'Cancel',
    stopAuth: 'Stop waiting',
    resumeAuth: 'Resume sign-in',
    manageInPlugins: 'Manage this connector in Plugins.',
    close: 'Close MCP panel',
    refresh: 'Refresh MCP catalog',
    loading: 'Loading MCP catalog…',
    empty: 'No MCP servers are configured.',
    discoverEmpty: 'No installable MCP servers found.',
    installedView: 'Installed',
    discoverView: 'Discover',
    failed: 'Failed to load the MCP catalog.',
    retry: 'Retry',
    enabled: 'Enabled',
    disabled: 'Disabled',
    installed: 'Installed',
    notInstalled: 'Not installed',
    configuredServers: 'Configured servers',
    catalog: 'Installable catalog',
    tools: 'tools',
    transport: 'Transport',
    command: 'Command',
    url: 'URL',
    auth: 'Auth',
    test: 'Test',
    testing: 'Testing…',
    testPassed: 'Connection OK',
    testFailed: 'Test failed',
    testResult: 'Result',
    toggleOn: 'Enable MCP server',
    toggleOff: 'Disable MCP server',
    authorize: 'Authorize',
    authorizing: 'Opening sign-in…',
    authStatus: 'Sign-in',
    authStarting: 'Starting…',
    authRequired: 'Authorization required',
    authApproved: 'Approved',
    authError: 'Sign-in failed',
    openAuth: 'Open authorization page',
    polling: 'Waiting for approval…',
    install: 'Install',
    installing: 'Installing…',
    installedBadge: 'Installed',
    declaredEnvTitle: 'Declared values',
    declaredEnvHint: 'Required credentials declared by this catalog entry.',
    requiredMissing: 'Fill in the required environment values before installing.',
    installProgress: 'Installing…',
    mutationFailed: 'The MCP mutation failed.',
  },
  zh: {
    title: 'MCP 服务器',
    addServer: '添加服务器',
    serverName: '服务器名称',
    removeServer: '移除',
    removingServer: '正在移除…',
    addingServer: '正在添加…',
    cancel: '取消',
    stopAuth: '停止等待',
    resumeAuth: '继续登录',
    manageInPlugins: '请在插件页管理此连接器。',
    close: '关闭 MCP 面板',
    refresh: '刷新 MCP 目录',
    loading: '正在加载 MCP 目录…',
    empty: '尚未配置 MCP 服务器。',
    discoverEmpty: '没有可安装的 MCP 服务器。',
    installedView: '已安装',
    discoverView: '发现',
    failed: 'MCP 目录加载失败。',
    retry: '重试',
    enabled: '已启用',
    disabled: '已停用',
    installed: '已安装',
    notInstalled: '未安装',
    configuredServers: '已配置的服务器',
    catalog: '可安装目录',
    tools: '个工具',
    transport: '传输',
    command: '命令',
    url: '地址',
    auth: '鉴权',
    test: '测试',
    testing: '正在测试…',
    testPassed: '连接正常',
    testFailed: '测试失败',
    testResult: '结果',
    toggleOn: '启用 MCP 服务器',
    toggleOff: '停用 MCP 服务器',
    authorize: '授权',
    authorizing: '正在打开登录…',
    authStatus: '登录状态',
    authStarting: '正在启动…',
    authRequired: '需要授权',
    authApproved: '已授权',
    authError: '登录未完成',
    openAuth: '打开授权页面',
    polling: '等待授权确认…',
    install: '安装',
    installing: '正在安装…',
    installedBadge: '已安装',
    declaredEnvTitle: '声明值',
    declaredEnvHint: '该目录条目声明的必填凭据。',
    requiredMissing: '请先填写必填环境变量再安装。',
    installProgress: '正在安装…',
    mutationFailed: 'MCP 操作失败。',
  },
} as const;

function mcpErrorGuidance(
  error: string | null | undefined,
  language: 'zh' | 'en',
  context: 'connection' | 'authorization' | 'settings' | 'install'
): string {
  const zh = language === 'zh';
  if (context === 'authorization' && /already in progress/i.test(error ?? '')) {
    return zh
      ? '已有登录请求，请在浏览器中完成登录，或稍后再试。'
      : 'Sign-in is already pending. Finish in your browser or try again shortly.';
  }
  if (context === 'authorization' && /browser could not open/i.test(error ?? '')) {
    return zh ? '未能打开浏览器，请重试。' : 'Could not open the browser. Try again.';
  }
  if (/timeout|timed out|polling exceeded|expired/i.test(error ?? '')) {
    return zh
      ? '服务响应超时，请稍后重试。'
      : 'The service took too long to respond. Try again shortly.';
  }
  if (/network|fetch|ENOTFOUND|ECONN|offline/i.test(error ?? '')) {
    return zh
      ? '无法连接服务，请检查网络和连接地址。'
      : 'Could not reach the service. Check your connection and server address.';
  }
  if (/ENOENT|command not found|not recognized/i.test(error ?? '')) {
    return zh
      ? '找不到启动所需的程序，请检查安装和启动命令。'
      : 'A required program could not be found. Check the installation and launch command.';
  }
  if (
    context === 'authorization' ||
    /unauthorized|forbidden|credential|\b40[13]\b/i.test(error ?? '')
  ) {
    return zh
      ? '连接器未能完成授权。请重新打开登录页，再试一次。'
      : 'The connector could not finish signing in. Reopen the sign-in page and try again.';
  }
  if (context === 'install') {
    return zh
      ? '安装未完成，请检查连接器所需的设置后重试。'
      : 'Installation did not finish. Check the connector requirements and try again.';
  }
  if (context === 'settings') {
    return zh
      ? '连接器设置暂时无法更新，请检查填写的内容后重试。'
      : 'Connector settings could not be updated. Check the values and try again.';
  }
  return zh
    ? '暂时无法连接，请检查连接器设置后重试。'
    : 'Could not connect. Check the connector settings and try again.';
}

export function McpPanel({
  controller,
  language,
  onClose,
  mode = 'dialog',
}: {
  controller: OriaCoreCapabilityHubsController & Partial<OriaCoreMcpManagement>;
  language: 'zh' | 'en';
  onClose(): void;
  mode?: 'dialog' | 'embedded';
}) {
  const profile = controller.mcpProfile ?? null;
  const cancellationTarget = (flowId: string) => (profile ? { profile, flowId } : flowId);
  const [authFlows, setAuthFlows] = useState<Record<string, OriaCoreMcpOAuthState>>({});
  const authRequests = useRef(new Map<string, AbortController>());
  useEffect(() => {
    const requests = authRequests.current;
    return () => {
      for (const request of requests.values()) request.abort();
      requests.clear();
    };
  }, []);

  const openSignIn = async (url: string) => {
    const opened = await window.electronAPI.openExternalUrl?.(url);
    if (!opened?.ok) throw new Error('Browser could not open');
  };

  const startSignIn = async (name: string, resume: OriaCoreMcpOAuthState['flow'] = null) => {
    if (authRequests.current.has(name)) return;
    const api = window.electronAPI?.oriaCore;
    if (!api?.authMcpServer || !api?.getMcpOAuthFlow) {
      controller.startMcpOAuth(name);
      return;
    }
    const request = new AbortController();
    const { signal } = request;
    authRequests.current.set(name, request);
    const update = (state: OriaCoreMcpOAuthState) => {
      if (!signal.aborted) setAuthFlows((current) => ({ ...current, [name]: state }));
    };
    update({ flow: resume, starting: true, polling: false, error: null });
    let flow = resume;
    try {
      if (flow) {
        try {
          flow = await api.getMcpOAuthFlow({ profile, flowId: flow.flowId });
        } catch (cause) {
          if (
            !/expired|not found|\b404\b/i.test(
              cause instanceof Error ? cause.message : String(cause)
            )
          )
            throw cause;
          flow = null;
        }
      }
      if (signal.aborted) return;
      if (!flow || flow.status === 'error') flow = await api.authMcpServer({ profile, name });
      if (signal.aborted) return;
      let browserOpened = false;
      let pollFailures = 0;
      for (let poll = 0; !signal.aborted; poll++) {
        if (flow.status === 'approved' || flow.status === 'error') {
          update({ flow, starting: false, polling: false, error: flow.error });
          if (flow.status === 'approved') oriaCoreInvalidationBus.emit(['mcp', 'config']);
          return;
        }
        if (!browserOpened && flow.status === 'authorization_required' && flow.authorizationUrl) {
          browserOpened = true;
          await openSignIn(flow.authorizationUrl);
          if (signal.aborted) return;
        }
        if (poll >= MCP_OAUTH_POLL_LIMIT) throw new Error('Sign-in timed out');
        update({ flow, starting: false, polling: true, error: null });
        await new Promise<void>((resolve) => window.setTimeout(resolve, MCP_OAUTH_POLL_MS));
        if (signal.aborted) return;
        try {
          flow = await api.getMcpOAuthFlow({ profile, flowId: flow.flowId });
          pollFailures = 0;
        } catch (cause) {
          if (++pollFailures >= MCP_OAUTH_MAX_CONSECUTIVE_FAILURES) throw cause;
        }
      }
    } catch (cause) {
      update({
        flow,
        starting: false,
        polling: false,
        error: cause instanceof Error ? cause.message : 'Sign-in failed',
      });
    } finally {
      if (authRequests.current.get(name) === request) {
        authRequests.current.delete(name);
      } else if (signal.aborted && flow && !authRequests.current.has(name)) {
        await window.electronAPI?.connectors
          ?.cancelMcpOAuthFlow?.(cancellationTarget(flow.flowId))
          .catch(() => {});
      }
    }
  };

  const stopWaiting = async (name: string, flow: NonNullable<OriaCoreMcpOAuthState['flow']>) => {
    const cancel = window.electronAPI?.connectors?.cancelMcpOAuthFlow;
    if (!cancel) return;
    authRequests.current.get(name)?.abort();
    const request = new AbortController();
    authRequests.current.set(name, request);
    const update = (state: OriaCoreMcpOAuthState) => {
      if (!request.signal.aborted) setAuthFlows((current) => ({ ...current, [name]: state }));
    };
    update({ flow, starting: true, polling: false, error: null });
    try {
      await cancel(cancellationTarget(flow.flowId));
      update({ flow: null, starting: false, polling: false, error: null });
    } catch (cause) {
      update({
        flow,
        starting: false,
        polling: false,
        error: cause instanceof Error ? cause.message : 'Sign-in cancellation failed',
      });
    } finally {
      if (authRequests.current.get(name) === request) authRequests.current.delete(name);
    }
  };

  const [view, setView] = useState<'installed' | 'discover'>('installed');
  const [addOpen, setAddOpen] = useState(false);
  const [serverAction, setServerAction] = useState<
    { kind: 'add' } | { kind: 'remove'; name: string } | null
  >(null);
  const [serverError, setServerError] = useState<string | null>(null);
  const [envOpenFor, setEnvOpenFor] = useState<string | null>(null);
  const [declaredEnv, setDeclaredEnv] = useState<Record<string, string>>({});
  const [missingRequired, setMissingRequired] = useState(false);
  const copy: HubPanelChromeCopy = {
    close: hubCopy[language].close,
    refresh: hubCopy[language].refresh,
    loading: hubCopy[language].loading,
    empty: view === 'installed' ? hubCopy[language].empty : hubCopy[language].discoverEmpty,
    failed: hubCopy[language].failed,
    retry: hubCopy[language].retry,
  };
  const t = hubCopy[language];
  const rawCatalog = controller.lists.mcp;
  const catalog = rawCatalog && {
    ...rawCatalog,
    entries: rawCatalog.entries.filter(({ name }) => !isManagedBuiltinConnector(name)),
    servers: rawCatalog.servers.filter(({ name }) => !isManagedBuiltinConnector(name)),
  };
  const mutation = controller.mcpMutation;
  const { addMcpServer, removeMcpServer } = controller;
  const adding = serverAction?.kind === 'add';
  const removing = serverAction?.kind === 'remove' ? serverAction.name : null;

  const manageServer = async (
    action: NonNullable<typeof serverAction>,
    run: () => Promise<void>
  ) => {
    if (serverAction) return;
    setServerAction(action);
    setServerError(null);
    try {
      await run();
    } catch (cause) {
      setServerError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setServerAction(null);
    }
  };

  const openEnvForm = (name: string) => {
    setEnvOpenFor(name);
    setDeclaredEnv({});
    setMissingRequired(false);
  };

  const submitInstall = (name: string) => {
    const entry = catalog?.entries.find((candidate) => candidate.name === name);
    if (!entry) return;
    const missing = entry.requiredEnv.filter(
      (field) => field.required && !(declaredEnv[field.name] ?? '').trim()
    );
    if (missing.length) {
      setMissingRequired(true);
      return;
    }
    const env: Record<string, string> = {};
    for (const field of entry.requiredEnv) {
      const value = (declaredEnv[field.name] ?? '').trim();
      if (value) env[field.name] = value;
    }
    controller.installMcpEntry(name, env);
  };

  const oauth = (name: string) => authFlows[name] ?? mutation.oauth[name];
  const installState = (name: string) => mutation.installs[name];

  return (
    <HubPanelChrome
      mode={mode}
      title={t.title}
      language={language}
      copy={copy}
      refreshing={controller.loading}
      onClose={onClose}
      onRefresh={controller.refresh}
      headerActions={
        addMcpServer && view === 'installed' ? (
          <Button size="sm" variant="secondary" onClick={() => setAddOpen(true)} disabled={addOpen}>
            <Plus size={14} aria-hidden="true" />
            {t.addServer}
          </Button>
        ) : null
      }
      tabs={[
        { value: 'installed', label: t.installedView },
        { value: 'discover', label: t.discoverView },
      ]}
      activeTab={view}
      onTabChange={(next) => setView(next === 'discover' ? 'discover' : 'installed')}
      flushContent
    >
      {view === 'installed' && addOpen && addMcpServer ? (
        <form
          className="flex flex-wrap items-end gap-2 px-4 py-3"
          onSubmit={(event) => {
            event.preventDefault();
            const form = new FormData(event.currentTarget);
            const name = String(form.get('name') ?? '').trim();
            const url = String(form.get('url') ?? '').trim();
            void manageServer({ kind: 'add' }, async () => {
              if (isManagedBuiltinConnector(name)) throw new Error(t.manageInPlugins);
              await addMcpServer({ name, url });
              setAddOpen(false);
            });
          }}
        >
          <label className="flex flex-col gap-1 text-xs text-text-300">
            {t.serverName}
            <input
              name="name"
              required
              disabled={adding}
              className="rounded border border-border-subtle bg-control px-2 py-1 text-text-100"
            />
          </label>
          <label className="flex flex-col gap-1 text-xs text-text-300">
            {t.url}
            <input
              name="url"
              type="url"
              required
              disabled={adding}
              className="rounded border border-border-subtle bg-control px-2 py-1 text-text-100"
            />
          </label>
          <Button type="submit" size="sm" disabled={Boolean(serverAction)}>
            {adding ? t.addingServer : t.addServer}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={adding}
            onClick={() => {
              setAddOpen(false);
              setServerError(null);
            }}
          >
            {t.cancel}
          </Button>
        </form>
      ) : null}
      {serverError ? (
        <SettingsStateRow
          state="error"
          title={t.mutationFailed}
          description={
            serverError === t.manageInPlugins
              ? serverError
              : mcpErrorGuidance(serverError, language, 'settings')
          }
        />
      ) : null}
      {controller.loading && !catalog ? (
        <OriaCoreHubLoadingState copy={copy} />
      ) : controller.error && !catalog ? (
        <OriaCoreHubErrorState
          copy={copy}
          error={mcpErrorGuidance(controller.error, language, 'connection')}
          onRetry={controller.refresh}
        />
      ) : catalog && (view === 'installed' ? !catalog.servers.length : !catalog.entries.length) ? (
        <OriaCoreHubEmptyState copy={copy} />
      ) : catalog ? (
        <div data-oria-core-hub-list>
          {mutation.error ? (
            <div data-oria-core-mcp-mutation-error>
              <SettingsStateRow
                state="error"
                title={t.mutationFailed}
                description={mcpErrorGuidance(mutation.error, language, 'settings')}
              />
            </div>
          ) : null}
          {view === 'installed' && catalog.servers.length ? (
            <section aria-label={t.configuredServers} data-oria-core-mcp-server-stack>
              <div className="px-4 pb-1 pt-3 text-sm font-medium text-text-200">
                {t.configuredServers} ({catalog.servers.length})
              </div>
              <SettingsRowStack>
                {catalog.servers.map((server) => {
                  const usesHeaderAuth = 'auth' in server && server.auth === 'header';
                  const test = mutation.tests[server.name];
                  const flow = oauth(server.name);
                  const toggling = Boolean(mutation.toggling[server.name]);
                  const pendingFlow =
                    flow?.flow?.status === 'authorization_required' ||
                    flow?.flow?.status === 'starting'
                      ? flow.flow
                      : null;
                  const authBusy = Boolean(flow?.starting || flow?.polling);
                  const authUrl = pendingFlow?.authorizationUrl;
                  const reopenSignIn = () => {
                    if (!authBusy) {
                      void startSignIn(server.name, pendingFlow);
                    } else if (authUrl) {
                      void openSignIn(authUrl).catch(() => {
                        setAuthFlows((current) => {
                          const existing = current[server.name];
                          if (!existing || existing.flow?.flowId !== pendingFlow?.flowId)
                            return current;
                          return {
                            ...current,
                            [server.name]: { ...existing, error: 'Browser could not open' },
                          };
                        });
                      });
                    }
                  };
                  return (
                    <SettingsRow
                      key={server.name}
                      title={sanitizeBrandDisplayText(server.name, language)}
                      icon={<McpBrandIcon {...server} size={18} />}
                      description={
                        <span className="block">
                          <span className="block">
                            {t.transport}: {server.transport}
                            {server.tools ? ` · ${server.tools.length} ${t.tools}` : ''}
                          </span>
                          {server.command ? (
                            <span className="block break-all text-xs text-text-500">
                              {t.command}: {server.command} {server.args.join(' ')}
                            </span>
                          ) : null}
                          {server.url ? (
                            <span className="block break-all text-xs text-text-500">
                              {t.url}: {server.url}
                            </span>
                          ) : null}
                        </span>
                      }
                    >
                      <div className="flex max-w-full flex-col items-end gap-1.5">
                        <SettingsActionGroup className="justify-end">
                          <button
                            type="button"
                            data-oria-core-mcp-test
                            onClick={() => controller.testMcpServer(server.name)}
                            disabled={test?.testing || authBusy || removing === server.name}
                            className="inline-flex items-center gap-1 rounded bg-control px-2 py-1 text-xs text-text-300 hover:bg-control-hover disabled:opacity-50"
                          >
                            {test?.testing ? (
                              <Loader2 size={11} className="animate-spin" aria-hidden="true" />
                            ) : null}
                            {test?.testing ? t.testing : t.test}
                          </button>
                          {server.url && !usesHeaderAuth ? (
                            <button
                              type="button"
                              data-oria-core-mcp-oauth-start
                              onClick={() => void startSignIn(server.name, pendingFlow)}
                              disabled={authBusy || removing === server.name}
                              className="inline-flex items-center gap-1 rounded bg-control px-2 py-1 text-xs text-text-300 hover:bg-control-hover disabled:opacity-50"
                            >
                              {flow?.starting ? (
                                <Loader2 size={11} className="animate-spin" aria-hidden="true" />
                              ) : (
                                <ExternalLink size={11} aria-hidden="true" />
                              )}
                              {flow?.starting
                                ? t.authorizing
                                : pendingFlow
                                  ? t.resumeAuth
                                  : t.authorize}
                            </button>
                          ) : null}
                          <Toggle
                            checked={server.enabled}
                            disabled={toggling || removing === server.name}
                            aria-label={server.enabled ? t.toggleOff : t.toggleOn}
                            onChange={(next) => controller.toggleMcpServer(server.name, next)}
                          />
                          {removeMcpServer ? (
                            <Button
                              size="sm"
                              variant="ghost"
                              disabled={
                                Boolean(serverAction) || authBusy || toggling || test?.testing
                              }
                              onClick={() =>
                                void manageServer({ kind: 'remove', name: server.name }, () =>
                                  removeMcpServer(server.name)
                                )
                              }
                            >
                              {removing === server.name ? t.removingServer : t.removeServer}
                            </Button>
                          ) : null}
                        </SettingsActionGroup>
                        {test?.result ? (
                          <p
                            data-oria-core-mcp-test-result
                            className={
                              test.result.ok ? 'text-xs text-accent' : 'text-xs text-danger'
                            }
                          >
                            {test.result.ok ? t.testPassed : t.testFailed}
                            {test.result.ok
                              ? ` · ${test.result.tools.length} ${t.tools}`
                              : ` · ${mcpErrorGuidance(test.result.error, language, 'connection')}`}
                          </p>
                        ) : null}
                        {test?.error ? (
                          <p data-oria-core-mcp-test-error className="text-xs text-danger">
                            {mcpErrorGuidance(test.error, language, 'connection')}
                          </p>
                        ) : null}
                        {flow ? (
                          <div
                            data-oria-core-mcp-oauth-status
                            className="rounded-md border border-border-subtle bg-surface-950 px-2 py-1.5 text-xs"
                          >
                            <p className="text-text-500">
                              {t.authStatus}: {oauthStatusLabel(t, flow.flow?.status, flow.polling)}
                            </p>
                            {pendingFlow?.userCode && (
                              <code data-sensitive className="block select-all font-mono text-base">
                                {pendingFlow.userCode}
                              </code>
                            )}
                            {authUrl ? (
                              <button
                                type="button"
                                data-oria-core-mcp-oauth-open
                                onClick={reopenSignIn}
                                className="mt-1 inline-flex items-center gap-1 text-accent hover:underline"
                              >
                                <ExternalLink size={10} aria-hidden="true" />
                                {t.openAuth}
                              </button>
                            ) : null}
                            {pendingFlow && window.electronAPI?.connectors?.cancelMcpOAuthFlow ? (
                              <button
                                type="button"
                                onClick={() => void stopWaiting(server.name, pendingFlow)}
                                disabled={flow.starting}
                                className="ml-2 mt-1 text-text-400 hover:underline"
                              >
                                {t.stopAuth}
                              </button>
                            ) : null}
                            {flow.error || flow.flow?.error ? (
                              <p className="mt-1 text-text-400">
                                {mcpErrorGuidance(
                                  flow.error ?? flow.flow?.error,
                                  language,
                                  'authorization'
                                )}
                              </p>
                            ) : null}
                            {flow.polling ? (
                              <p className="mt-1 flex items-center gap-1 text-text-400">
                                <Loader2 size={10} className="animate-spin" aria-hidden="true" />
                                {t.polling}
                              </p>
                            ) : null}
                          </div>
                        ) : null}
                      </div>
                    </SettingsRow>
                  );
                })}
              </SettingsRowStack>
            </section>
          ) : null}
          {view === 'discover' && catalog.entries.length ? (
            <section aria-label={t.catalog} data-oria-core-mcp-catalog-stack>
              <div className="px-4 pb-1 pt-3 text-sm font-medium text-text-200">
                {t.catalog} ({catalog.entries.length})
              </div>
              <SettingsRowStack>
                {catalog.entries.map((entry) => {
                  const install = installState(entry.name);
                  return (
                    <SettingsRow
                      key={entry.name}
                      layout="stack"
                      title={sanitizeBrandDisplayText(entry.name, language)}
                      icon={<McpBrandIcon {...entry} catalogSource={entry.source} size={18} />}
                      description={
                        <span className="block">
                          <span className="line-clamp-2 block">
                            {sanitizeBrandDisplayText(entry.description, language)}
                          </span>
                          <span className="mt-0.5 block text-xs text-text-500">
                            {entry.transport}
                            {entry.authType !== 'none' ? ` · ${t.auth}: ${entry.authType}` : ''}
                          </span>
                        </span>
                      }
                    >
                      <div>
                        <SettingsActionGroup className="justify-end">
                          <span className="text-xs text-text-400">
                            {entry.installed ? t.installed : t.notInstalled}
                          </span>
                          <button
                            type="button"
                            data-oria-core-mcp-install-toggle
                            onClick={() => openEnvForm(entry.name)}
                            disabled={entry.installed || install?.installing}
                            className="shrink-0 rounded bg-accent px-2 py-1 text-xs text-accent-fg hover:bg-accent-hover disabled:opacity-50"
                          >
                            {install?.installing ? t.installing : t.install}
                          </button>
                        </SettingsActionGroup>
                        {envOpenFor === entry.name ? (
                          <form
                            data-oria-core-mcp-install-form
                            onSubmit={(event) => {
                              event.preventDefault();
                              submitInstall(entry.name);
                            }}
                            className="mt-2 space-y-1.5 rounded-md border border-border-subtle bg-surface-950 p-2.5"
                          >
                            {entry.requiredEnv.length ? (
                              <div className="space-y-1.5">
                                <p className="text-[10px] font-medium uppercase tracking-wide text-text-500">
                                  {t.declaredEnvTitle}
                                </p>
                                <p className="text-[10px] text-text-500">{t.declaredEnvHint}</p>
                                {entry.requiredEnv.map((field) => (
                                  <div className="flex items-center gap-1.5" key={field.name}>
                                    <span className="min-w-0 flex-1 truncate text-[10px] text-text-300">
                                      {field.prompt ?? field.name}
                                      {field.required ? ' *' : ''}
                                    </span>
                                    <input
                                      value={declaredEnv[field.name] ?? ''}
                                      placeholder={field.name}
                                      aria-label={field.prompt ?? field.name}
                                      onChange={(event) => {
                                        const next = {
                                          ...declaredEnv,
                                          [field.name]: event.target.value,
                                        };
                                        setDeclaredEnv(next);
                                        setMissingRequired(
                                          entry.requiredEnv.some(
                                            (candidate) =>
                                              candidate.required &&
                                              !(next[candidate.name] ?? '').trim()
                                          )
                                        );
                                      }}
                                      data-oria-core-mcp-env-required={field.name}
                                      type="password"
                                      className="min-w-0 flex-1 rounded border border-border bg-control px-1.5 py-1 text-[10px] text-text-100 outline-none focus:border-accent"
                                    />
                                  </div>
                                ))}
                              </div>
                            ) : null}
                            <div className="flex items-center gap-1.5">
                              <button
                                type="submit"
                                data-oria-core-mcp-install-submit
                                disabled={install?.installing}
                                className="inline-flex items-center gap-1 rounded bg-accent px-2 py-1 text-[10px] text-accent-fg hover:bg-accent-hover disabled:opacity-50"
                              >
                                {install?.installing ? (
                                  <Loader2 size={10} className="animate-spin" aria-hidden="true" />
                                ) : null}
                                {install?.installing ? t.installing : t.install}
                              </button>
                              <button
                                type="button"
                                onClick={() => setEnvOpenFor(null)}
                                disabled={install?.installing}
                                className="rounded bg-control px-2 py-1 text-[10px] text-text-300 hover:bg-control-hover disabled:opacity-50"
                              >
                                {language === 'zh' ? '取消' : 'Cancel'}
                              </button>
                            </div>
                            {missingRequired ? (
                              <p
                                data-oria-core-mcp-env-required-missing
                                className="text-[10px] text-danger"
                              >
                                {t.requiredMissing}
                              </p>
                            ) : null}
                          </form>
                        ) : null}
                        {install?.installing && install.status ? (
                          <p
                            data-oria-core-mcp-install-progress
                            className="mt-1 flex items-center gap-1.5 text-[11px] text-text-400"
                          >
                            <Loader2 size={12} className="animate-spin" aria-hidden="true" />
                            {t.installProgress}
                          </p>
                        ) : null}
                        {install?.error ? (
                          <p
                            data-oria-core-mcp-install-error
                            className="mt-1 text-[11px] text-danger"
                          >
                            {mcpErrorGuidance(install.error, language, 'install')}
                          </p>
                        ) : null}
                        {install?.result && !install.installing && !install.error ? (
                          <p
                            data-oria-core-mcp-install-result
                            className="mt-1 text-[11px] text-accent"
                          >
                            {install.result.name ?? entry.name} · {t.installed}
                          </p>
                        ) : null}
                      </div>
                    </SettingsRow>
                  );
                })}
              </SettingsRowStack>
            </section>
          ) : null}
          {catalog.diagnostics.length ? (
            <SettingsRow
              size="compact"
              title={
                language === 'zh'
                  ? '部分连接器暂时无法加载。'
                  : 'Some connectors could not be loaded.'
              }
              description={mcpErrorGuidance(
                catalog.diagnostics[0]?.message,
                language,
                'connection'
              )}
            >
              {null}
            </SettingsRow>
          ) : null}
        </div>
      ) : (
        <OriaCoreHubLoadingState copy={copy} />
      )}
    </HubPanelChrome>
  );
}

function oauthStatusLabel(
  t: (typeof hubCopy)['en'] | (typeof hubCopy)['zh'],
  status: string | null | undefined,
  polling: boolean | undefined
): string {
  if (polling && status === 'authorization_required') return t.polling;
  switch (status) {
    case 'starting':
      return t.authStarting;
    case 'authorization_required':
      return t.authRequired;
    case 'approved':
      return t.authApproved;
    case 'error':
      return t.authError;
    default:
      return '—';
  }
}
