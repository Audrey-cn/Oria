import { useCallback, useEffect, useRef, useState } from 'react';
import { Laptop, RefreshCw } from 'lucide-react';
import {
  LOCAL_CONNECTOR_SOURCES,
  type CodexAppCheck,
  type LocalConnectorSourceId,
  type LocalSourceResult,
} from '../../../../electron/shared/local-connectors';
import { Button, SettingsStateRow } from '../../../shared/ui';
import Toggle from '../../../shared/ui/Toggle';
import { McpBrandIcon } from '../../../shared/ui/McpBrandIcons';
import { ConnectorBrandIcon, resolveBrandIconKey } from './ConnectorBrandIcons';
import {
  localConnectorLabels as labels,
  localSourceSelectionKey,
  readLocalSourceSelection,
} from '../model/local-connector-sources';

interface Service {
  id: string;
  name: string;
  iconKey: string;
  installed: boolean;
  enabled?: boolean;
  available: boolean;
}

interface Props {
  active: boolean;
  profile: string | null;
  language: 'zh' | 'en';
  search: string;
  services: Service[];
  onInspect: (id: string) => void;
}

export function LocalConnections({
  active,
  profile,
  language,
  search,
  services,
  onInspect,
}: Props) {
  const zh = language === 'zh';
  const connectors = window.electronAPI?.connectors;
  const key = localSourceSelectionKey(profile);
  const [selected, setSelected] = useState(() => readLocalSourceSelection(key));
  const [saveError, setSaveError] = useState(false);
  const [sources, setSources] = useState<LocalSourceResult[]>();
  const [host, setHost] = useState<CodexAppCheck>();
  const [pending, setPending] = useState<'scan' | 'check'>();
  const [scanError, setScanError] = useState(false);
  const generation = useRef(0);
  const nextGeneration = useCallback(() => ++generation.current, []);
  const applySelection = useCallback(
    (selection: readonly LocalConnectorSourceId[]) => {
      nextGeneration();
      setPending(undefined);
      setScanError(false);
      setSaveError(false);
      setSelected(selection);
      setSources((current) => {
        const remaining = current?.filter((row) => selection.includes(row.source));
        return remaining?.length ? remaining : undefined;
      });
      if (!selection.includes('codex')) setHost(undefined);
    },
    [nextGeneration]
  );
  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key === key || event.key === null) applySelection(readLocalSourceSelection(key));
    };
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener('storage', onStorage);
      nextGeneration();
    };
  }, [applySelection, key, nextGeneration]);

  function selectSource(source: LocalConnectorSourceId, enabled: boolean) {
    const selection = LOCAL_CONNECTOR_SOURCES.filter((id) =>
      id === source ? enabled : selected.includes(id)
    );
    applySelection(selection);
    try {
      window.localStorage.setItem(key, JSON.stringify(selection));
    } catch {
      setSaveError(true);
    }
  }

  const scan = async () => {
    if (!connectors?.discoverLocalSources || !selected.length || pending) return;
    const id = nextGeneration();
    setScanError(false);
    setPending('scan');
    setSources(undefined);
    setHost(undefined);
    try {
      const result = await connectors.discoverLocalSources(selected);
      if (generation.current === id) setSources(result);
    } catch {
      if (generation.current === id) setScanError(true);
    } finally {
      if (generation.current === id) setPending(undefined);
    }
  };
  const check = async () => {
    if (!connectors?.checkCodexApps || !selected.includes('codex') || pending) return;
    const id = nextGeneration();
    setPending('check');
    setHost(undefined);
    try {
      const result = await connectors.checkCodexApps();
      if (generation.current === id) setHost(result);
    } catch {
      if (generation.current === id) setHost({ status: 'unavailable', apps: [] });
    } finally {
      if (generation.current === id) setPending(undefined);
    }
  };

  // Keep choices and snapshots when navigating between tabs of the same profile.
  if (!active) return null;
  const candidates = new Map<string, string[]>();
  for (const source of sources ?? []) {
    for (const item of source.items) {
      const hints = candidates.get(item.service) ?? [];
      const kind = item.kind === 'host' ? (zh ? '应用记录' : 'app record') : 'MCP';
      hints.push(
        [labels[source.source], kind, item.disabled ? (zh ? '来源已停用' : 'off at source') : null]
          .filter(Boolean)
          .join(' · ')
      );
      candidates.set(item.service, hints);
    }
  }
  if (host?.status === 'ok') {
    for (const app of host.apps) {
      const hints = candidates.get(app.service) ?? [];
      const state = !app.enabled
        ? zh
          ? '未启用'
          : 'disabled'
        : app.callable
          ? zh
            ? '有可调用工具'
            : 'tools available'
          : zh
            ? '暂无可调用工具'
            : 'no callable tools';
      hints.push(
        zh ? `${labels.codex} 上次检查 · ${state}` : `Last ${labels.codex} check · ${state}`
      );
      candidates.set(app.service, hints);
    }
  }
  const rows = [...candidates]
    .map(([id, hints]) => ({
      id,
      hints,
      service: services.find((item) => item.id === id),
    }))
    .filter(({ id, hints, service }) =>
      [id, service?.name, ...hints].some((text) => text?.toLowerCase().includes(search))
    );
  const skipped = sources?.reduce((sum, source) => sum + source.skipped, 0) ?? 0;

  return (
    <section
      aria-label={zh ? '本机连接' : 'On this device'}
      className="flex min-w-0 flex-col gap-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 className="flex items-center gap-2 text-sm font-medium text-text-100">
          <Laptop size={16} aria-hidden />
          {zh ? '选择要检查的应用' : 'Choose apps to check'}
        </h3>
        <Button
          size="sm"
          variant="primary"
          disabled={!!pending || !selected.length}
          onClick={() => void scan()}
        >
          {sources && <RefreshCw size={13} aria-hidden />}
          {pending === 'scan'
            ? zh
              ? '正在扫描…'
              : 'Scanning…'
            : sources
              ? zh
                ? '重新扫描'
                : 'Scan again'
              : zh
                ? '扫描所选来源'
                : 'Scan selected sources'}
        </Button>
      </div>
      <p className="text-xs leading-relaxed text-text-400">
        {zh
          ? '仅在点击扫描后读取所选应用的本机配置，匹配 Oria 目录中的服务。不会运行配置中的命令或复制登录凭据。'
          : 'Scanning reads the selected local configuration files to match services in Oria’s catalog. It never runs their commands or imports credentials.'}
      </p>
      <div className="grid gap-x-5 gap-y-3 rounded-[var(--oria-card-radius)] border border-border-subtle bg-control/40 px-4 py-3 [grid-template-columns:repeat(auto-fit,minmax(min(100%,185px),1fr))]">
        {LOCAL_CONNECTOR_SOURCES.map((source) => {
          const result = sources?.find((row) => row.source === source);
          const label = labels[source];
          return (
            <div key={source} className="flex min-w-0 items-center justify-between gap-2">
              <div>
                <span className="block text-[13px] font-medium text-text-100">{label}</span>
                {result && (
                  <span
                    className={
                      result.status === 'invalid' ? 'text-xs text-danger' : 'text-xs text-text-400'
                    }
                  >
                    {result.status === 'invalid'
                      ? zh
                        ? '读取失败，请检查配置'
                        : 'Check configuration'
                      : result.status === 'missing'
                        ? zh
                          ? '未找到配置'
                          : 'No configuration'
                        : zh
                          ? `匹配 ${result.items.length} 项`
                          : `${result.items.length} matched`}
                  </span>
                )}
              </div>
              <Toggle
                aria-label={label}
                checked={selected.includes(source)}
                disabled={!!pending}
                onChange={(enabled) => selectSource(source, enabled)}
              />
            </div>
          );
        })}
      </div>
      {saveError && (
        <SettingsStateRow
          state="error"
          title={
            zh
              ? '无法保存来源选择，本次仍可扫描。'
              : 'Selection could not be saved. You can still scan.'
          }
        />
      )}
      {scanError && (
        <SettingsStateRow
          state="error"
          title={zh ? '扫描失败，请重新扫描。' : 'Could not read sources. Try scanning again.'}
        />
      )}
      {selected.includes('codex') && connectors?.checkCodexApps && (
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border-subtle pb-4">
          <div className="min-w-0 flex-1 basis-60">
            <h4 className="text-[13px] font-medium text-text-100">
              {zh ? `${labels.codex} 应用状态` : `${labels.codex} app status`}
            </h4>
            <p className="mt-1 text-xs leading-relaxed text-text-400">
              {zh
                ? `检查会启动本机 ${labels.codex}，可能通过默认账号联网刷新状态。只检查工具可用性，不发起任务，也不会授予 Oria 访问权限。`
                : `Checking starts local ${labels.codex} and may go online with its default account. It only checks availability, without starting a task or granting Oria access.`}
            </p>
          </div>
          <Button size="sm" variant="secondary" disabled={!!pending} onClick={() => void check()}>
            {pending === 'check'
              ? zh
                ? '检查中…'
                : 'Checking…'
              : zh
                ? `启动并检查 ${labels.codex}`
                : `Start and check ${labels.codex}`}
          </Button>
        </div>
      )}
      {host && host.status !== 'ok' && (
        <SettingsStateRow
          state="error"
          title={
            host.status === 'timeout'
              ? zh
                ? `${labels.codex} 响应超时，请重试。`
                : `${labels.codex} timed out. Try again.`
              : host.status === 'unsupported'
                ? zh
                  ? `当前 ${labels.codex} 不支持应用检查，请更新后重试。`
                  : `Update ${labels.codex} to check app availability.`
                : zh
                  ? `无法检查 ${labels.codex}，请确认已安装并登录后重试。`
                  : `Check that ${labels.codex} is installed and signed in, then try again.`
          }
        />
      )}
      {host?.status === 'ok' && !host.apps.length && (
        <p role="status" className="text-xs text-text-400">
          {zh
            ? `${labels.codex} 未返回可识别的应用。`
            : `${labels.codex} returned no recognized apps.`}
        </p>
      )}
      {Boolean(sources || candidates.size) && (
        <div className="flex flex-col gap-2">
          <h4 className="text-sm font-medium text-text-100" aria-live="polite">
            {zh ? `匹配的服务 (${rows.length})` : `Matching services (${rows.length})`}
          </h4>
          <p className="text-xs text-text-400">
            {zh
              ? '同一服务只显示一次。在 Oria 中单独设置和授权，原应用保持不变。'
              : 'Each service appears once. Set it up separately in Oria without changing the original app.'}
            {skipped > 0 &&
              (zh
                ? ` 已跳过 ${skipped} 条无法识别或读取的记录。`
                : ` Skipped ${skipped} unreadable or unknown records.`)}
          </p>
          {rows.map(({ id, hints, service }) => {
            const name = service?.name ?? id;
            const action = service?.installed
              ? zh
                ? '管理'
                : 'Manage'
              : zh
                ? '在 Oria 设置'
                : 'Set up in Oria';
            return (
              <div key={id} className="flex items-center gap-3 border-b border-border-subtle py-3">
                {service && resolveBrandIconKey(service.iconKey) ? (
                  <ConnectorBrandIcon id={service.iconKey} size={32} />
                ) : (
                  <McpBrandIcon id={id} name={name} size={24} />
                )}
                <div className="min-w-0 flex-1 break-words">
                  <span className="text-[13px] font-medium text-text-100">{name}</span>
                  {hints.map((hint) => (
                    <div key={hint} className="text-xs text-text-400">
                      {hint}
                    </div>
                  ))}
                </div>
                <div className="flex shrink-0 flex-col items-end gap-2 sm:flex-row sm:items-center">
                  <span className="text-xs text-text-400">
                    {service?.installed
                      ? service.enabled
                        ? zh
                          ? 'Oria 已启用'
                          : 'Enabled in Oria'
                        : zh
                          ? 'Oria 已停用'
                          : 'Disabled in Oria'
                      : service?.available
                        ? zh
                          ? '尚未添加'
                          : 'Not added'
                        : zh
                          ? '目录暂不可用'
                          : 'Catalog unavailable'}
                  </span>
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={!service?.available}
                    aria-label={`${action} ${name}`}
                    onClick={() => onInspect(id)}
                  >
                    {action}
                  </Button>
                </div>
              </div>
            );
          })}
          {!rows.length && (
            <SettingsStateRow
              state="empty"
              title={zh ? '未找到匹配的服务' : 'No matching services'}
            />
          )}
        </div>
      )}
    </section>
  );
}
