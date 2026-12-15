import { useCallback, useEffect, useRef, useState } from 'react';
import { RefreshCw } from 'lucide-react';

import { SshSettingsSection } from '../../../features/ssh-connection';
import {
  getCachedRemoteHostPrecheck,
  invalidateRemoteHostPrecheckCache,
} from '../../../shared/lib/remoteHostPrecheckCache';
import { SettingsCard, SettingsSection } from '../../../shared/ui';
import { SshHostKeyPrompt, type SshHostKeyPromptInfo } from '../../../shared/ui/SshHostKeyPrompt';
import type { DefaultRemoteHostPreference } from '../../../types/electron-api-features';
import type { SshTerminalTarget } from '../../../../electron/shared/ssh-terminal';
import { validSshHost } from '../../../../electron/shared/companion-screen';
import { i18n } from '../model/i18n';
import { BotComputerQuickStartCards } from './BotComputerQuickStartCards';
import { HostCapabilityRow } from './HostCapabilityRow';
import { UseHostForBot } from './UseHostForBot';
import { SshQuickTerminal, useSshQuickTerminal } from './SshQuickTerminal';
import './SshHostSettings.css';

type SshApi = NonNullable<Window['electronAPI']['ssh']>;
type DiscoveredHost = Awaited<ReturnType<NonNullable<SshApi['discoverLocalHosts']>>>[number];

interface DefaultHostControl {
  selected: DefaultRemoteHostPreference | null;
  saving: boolean;
  toggle: (host: DefaultRemoteHostPreference) => Promise<void>;
}

interface SshHostSettingsProps {
  labels: Record<string, string>;
  onGuide?: (prompt: string) => void;
}

const actionClass =
  'inline-flex min-h-8 items-center justify-center gap-1.5 rounded-md border border-border px-2.5 text-xs text-text-300 hover:bg-control-hover disabled:opacity-50';
const primaryActionClass =
  'inline-flex min-h-8 items-center justify-center self-start rounded-md bg-accent px-3 text-xs text-accent-fg hover:bg-accent-hover';

function hostKey(host: DiscoveredHost) {
  return `${host.source}:${host.host}`;
}

function readDefaultHost(settings: unknown): DefaultRemoteHostPreference | null {
  if (typeof settings !== 'object' || !settings) return null;
  const value: unknown = Reflect.get(settings, 'defaultRemoteHost');
  if (typeof value !== 'object' || !value || !('source' in value)) return null;
  if (value.source === 'saved' && 'id' in value && typeof value.id === 'string' && value.id) {
    return { source: 'saved', id: value.id };
  }
  if (
    (value.source === 'ssh-config' || value.source === 'tailscale') &&
    'host' in value &&
    typeof value.host === 'string' &&
    validSshHost(value.host)
  ) {
    return { source: value.source, host: value.host };
  }
  return null;
}

function isDefaultHost(
  selected: DefaultRemoteHostPreference | null,
  host: DefaultRemoteHostPreference
) {
  if (!selected || selected.source !== host.source) return false;
  return host.source === 'saved'
    ? selected.source === 'saved' && selected.id === host.id
    : selected.source !== 'saved' && selected.host === host.host;
}

function DefaultHostPill({
  control,
  host,
  name,
  labels: t,
}: {
  control: DefaultHostControl;
  host: DefaultRemoteHostPreference;
  name: string;
  labels: Record<string, string>;
}) {
  const selected = isDefaultHost(control.selected, host);
  return (
    <button
      type="button"
      className="inline-flex min-h-8 shrink-0 items-center rounded-full border border-border px-2.5 text-xs text-text-300 hover:bg-control-hover aria-pressed:border-accent/50 aria-pressed:bg-accent/10 aria-pressed:text-text-100 disabled:opacity-50"
      aria-label={`${t.sshDefaultHost}: ${name}`}
      aria-pressed={selected}
      title={selected ? t.sshClearDefaultHost : t.sshSetDefaultHost}
      disabled={control.saving}
      onClick={() => void control.toggle(host)}
    >
      {selected ? t.sshDefaultHost : t.sshSetDefaultHost}
    </button>
  );
}

function DiscoveredHosts({
  labels: t,
  onGuide,
  api,
  defaultHost,
  onOpenTerminal,
}: SshHostSettingsProps & {
  api: SshApi;
  defaultHost?: DefaultHostControl;
  onOpenTerminal?: (target: SshTerminalTarget, name: string) => Promise<void>;
}) {
  const zh = t.language === i18n.zh.language;
  const [initialDiscovery] = useState(() => getCachedRemoteHostPrecheck()?.discoveredHosts);
  const [hosts, setHosts] = useState<DiscoveredHost[]>(() => initialDiscovery ?? []);
  const [scanVersion, setScanVersion] = useState(0);
  const [scanning, setScanning] = useState(initialDiscovery === undefined);
  const [scanFailed, setScanFailed] = useState(false);
  const [testingKey, setTestingKey] = useState<string>();
  const [testResult, setTestResult] = useState<{
    key: string;
    message: string;
    ok: boolean;
    warning?: string;
  }>();
  const [pendingTrust, setPendingTrust] = useState<{
    key: string;
    host: DiscoveredHost;
    hostKey: SshHostKeyPromptInfo;
  }>();
  const [trusting, setTrusting] = useState(false);
  const [trustFailed, setTrustFailed] = useState(false);
  const [importingKey, setImportingKey] = useState<string>();
  const [importedHosts, setImportedHosts] = useState<ReadonlySet<string>>(() => new Set());
  const [importError, setImportError] = useState<string>();
  const noHostsFound = !scanning && !scanFailed && hosts.length === 0;

  useEffect(() => {
    const discover = api.discoverLocalHosts;
    if (!discover || (scanVersion === 0 && initialDiscovery !== undefined)) return;
    let current = true;
    void discover().then(
      (found) => {
        if (!current) return;
        setHosts(found);
        setScanning(false);
      },
      () => {
        if (!current) return;
        setScanFailed(true);
        setScanning(false);
      }
    );
    return () => {
      current = false;
    };
  }, [api, initialDiscovery, scanVersion]);

  async function importHost(host: DiscoveredHost) {
    const key = hostKey(host);
    const port = host.source === 'ssh-config' ? (host.port ?? 22) : 22;
    setImportingKey(key);
    setImportError(undefined);
    try {
      const { connections } = await api.list();
      const exists = connections.some(
        (saved) =>
          saved.host === host.host && saved.port === port && saved.username === host.username
      );
      if (!exists) {
        const result = await api.add({
          name: host.name,
          // Keep the SSH alias so OpenSSH still applies its IdentityFile and ProxyJump.
          host: host.host,
          username: host.username,
          port,
          authMethod: 'agent',
        });
        if (result && typeof result === 'object' && 'ok' in result && result.ok === false) {
          setImportError(key);
          return;
        }
        invalidateRemoteHostPrecheckCache();
      }
      setImportedHosts((current) => new Set(current).add(key));
    } catch {
      setImportError(key);
    } finally {
      setImportingKey(undefined);
    }
  }

  function guideEmptySetup() {
    const prompt = zh
      ? '请引导我为有权限访问的远程主机配置 SSH。先询问主机名或 IP 地址、SSH 用户名和端口，再帮我检查现有密钥与 ~/.ssh/config。向我说明拟做的修改，待我确认后再操作。帮我复用或生成密钥，只在远程主机上安装公钥，不索取密码或私钥内容。如无法直连，帮我检查是否可以使用 Tailscale。最后通过 SSH 别名验证连接，并请我重新打开 SSH 设置以导入主机。'
      : 'Guide me through setting up SSH for a remote host I am authorized to access. First ask for the hostname or IP address, SSH username, and port. Then help me inspect existing keys and ~/.ssh/config. Show me proposed changes and wait for my approval before applying them. Help me reuse or generate a key and install only the public key on the remote host. Do not ask for passwords or private key contents. If direct access is unavailable, help me check whether I can use Tailscale. Finally, verify the connection through an SSH alias and ask me to reopen SSH Settings to import the host.';
    if (onGuide) onGuide(prompt);
    else window.dispatchEvent(new CustomEvent('oria:start-task', { detail: { prompt } }));
  }

  async function trustPending() {
    if (!pendingTrust || !api.trustHostKey) return;
    const { host, hostKey: info } = pendingTrust;
    setTrusting(true);
    setTrustFailed(false);
    try {
      const outcome = await api.trustHostKey({
        host: info.host,
        port: info.port,
        hostKeyAlias: info.hostKeyAlias,
        fingerprints: info.keys.map((key) => key.fingerprint),
      });
      if (!outcome.ok) {
        setTrustFailed(true);
        return;
      }
      setPendingTrust(undefined);
      await test(host);
    } catch {
      setTrustFailed(true);
    } finally {
      setTrusting(false);
    }
  }

  async function test(host: DiscoveredHost) {
    setTestingKey(hostKey(host));
    setTestResult(undefined);
    setPendingTrust(undefined);
    setTrustFailed(false);
    try {
      const result = await api.test({
        name: host.name,
        host: host.host,
        username: host.username,
        authMethod: 'agent',
        useSshConfig: host.source === 'ssh-config',
      });
      if (!result.ok && result.errorClass === 'host-key-unknown' && result.hostKey) {
        setPendingTrust({ key: hostKey(host), host, hostKey: result.hostKey });
      }
      const detail = result.ok
        ? ''
        : t[
            {
              unreachable: 'sshErrorUnreachable',
              'auth-failed': 'sshErrorAuthFailed',
              'host-key-unknown': 'sshErrorHostKeyUnknown',
              'host-key-changed': 'sshErrorHostKeyChanged',
              'workspace-unavailable': 'sshErrorWorkspaceUnavailable',
              timeout: 'sshErrorTimeout',
            }[result.errorClass] ?? 'sshErrorUnknown'
          ];
      setTestResult({
        key: hostKey(host),
        message: result.ok ? t.sshTestOk : `${t.sshTestFailed} · ${detail}`,
        ok: result.ok,
        ...(result.ok && result.hostKeyWarning ? { warning: t.sshHostKeyCheckDisabled } : {}),
      });
    } catch {
      setTestResult({ key: hostKey(host), message: t.sshTestFailed, ok: false });
    } finally {
      setTestingKey(undefined);
    }
  }

  return (
    <SettingsSection
      title={t.sshDiscoveredHosts}
      actions={
        <button
          type="button"
          className={actionClass}
          disabled={scanning || !!testingKey || !!importingKey}
          onClick={() => {
            setScanning(true);
            setScanFailed(false);
            setTestResult(undefined);
            setImportedHosts(new Set());
            setImportError(undefined);
            setScanVersion((version) => version + 1);
          }}
        >
          <RefreshCw aria-hidden="true" size={14} />
          {t.sshRefreshScan}
        </button>
      }
    >
      {scanning && (
        <p role="status" className="text-xs text-text-400">
          {t.sshScanning}
        </p>
      )}
      {scanFailed && (
        <p role="alert" className="text-xs text-warning">
          {t.sshScanFailed}
        </p>
      )}
      {noHostsFound && (
        <SettingsCard className="flex flex-col gap-2 p-3">
          <p className="text-xs text-text-400">{t.sshNoDiscoveredHosts}</p>
          <button type="button" className={primaryActionClass} onClick={guideEmptySetup}>
            {zh ? '让 Oria 帮我配置 SSH 主机' : 'Ask Oria to configure SSH host'}
          </button>
        </SettingsCard>
      )}
      {hosts.length > 0 && (
        <SettingsCard className="overflow-hidden">
          <ul className="max-h-72 divide-y divide-border overflow-y-auto">
            {hosts.map((host) => {
              const key = hostKey(host);
              const imported = importedHosts.has(key);
              const importLabel = imported
                ? zh
                  ? '已导入主机'
                  : 'Host imported'
                : zh
                  ? '导入主机'
                  : 'Import host';
              const target =
                host.source === 'ssh-config' ? (host.hostName ?? host.host) : host.host;
              return (
                <li key={key} className="px-3 py-2">
                  <HostCapabilityRow
                    name={host.name}
                    host={
                      host.source === 'tailscale' && host.username
                        ? `${host.username}@${host.host}`
                        : host.host
                    }
                    address={target}
                    username={host.username}
                    sshPort={host.source === 'ssh-config' ? host.port : undefined}
                    source={host.source}
                    zh={zh}
                    onGuide={onGuide}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                        <span className="truncate text-sm font-medium text-text-100">
                          {host.name}
                        </span>
                        <span className="rounded-full border border-border px-2 py-0.5 text-[10px] text-text-400">
                          {host.source === 'ssh-config' ? '~/.ssh/config' : 'Tailscale'}
                        </span>
                      </div>
                      {(target !== host.name || host.username) && (
                        <p className="truncate text-xs text-text-400">
                          {host.username ? `${host.username}@${target}` : target}
                        </p>
                      )}
                    </div>
                    {defaultHost && (
                      <DefaultHostPill
                        control={defaultHost}
                        host={{ source: host.source, host: host.host }}
                        name={host.name}
                        labels={t}
                      />
                    )}
                    {(host.source === 'ssh-config' || host.username) && (
                      <UseHostForBot
                        hostName={host.name}
                        labels={t}
                        target={{
                          alias: host.host,
                          label: host.name,
                          user: host.username ?? '',
                          port: host.source === 'ssh-config' ? (host.port ?? 22) : 22,
                        }}
                      />
                    )}
                    {onOpenTerminal && (
                      <button
                        type="button"
                        className={actionClass}
                        aria-label={`${t.sshOpenTerminal}: ${host.name}`}
                        disabled={scanning || (!host.username && host.source === 'tailscale')}
                        onClick={() =>
                          void onOpenTerminal(
                            host.source === 'ssh-config'
                              ? { source: host.source, host: host.host }
                              : { source: host.source, host: host.host, username: host.username },
                            host.name
                          )
                        }
                      >
                        {t.sshOpenTerminal}
                      </button>
                    )}
                    <button
                      type="button"
                      className={actionClass}
                      aria-label={`${t.sshTestConnection}: ${host.name}`}
                      disabled={
                        !!testingKey || scanning || (!host.username && host.source === 'tailscale')
                      }
                      onClick={() => void test(host)}
                    >
                      {testingKey === key ? t.sshTesting : t.sshTestConnection}
                    </button>
                    <button
                      type="button"
                      className={actionClass}
                      aria-label={`${importLabel}: ${host.name}`}
                      disabled={scanning || !!importingKey || imported || !host.username}
                      title={
                        host.username
                          ? undefined
                          : zh
                            ? '请手动添加此主机并填写 SSH 用户名'
                            : 'Add this host manually to specify its SSH username'
                      }
                      onClick={() => void importHost(host)}
                    >
                      {importingKey === key ? (zh ? '导入中…' : 'Importing…') : importLabel}
                    </button>
                  </HostCapabilityRow>
                  {importError === key && (
                    <p role="alert" className="mt-1 text-xs text-warning">
                      {zh ? '无法导入此主机，请重试。' : 'Could not import this host. Try again.'}
                    </p>
                  )}
                  {testResult?.key === key && (
                    <p
                      role="status"
                      className={`mt-1 text-xs ${testResult.ok ? 'text-success' : 'text-danger'}`}
                    >
                      {testResult.message}
                    </p>
                  )}
                  {testResult?.key === key && testResult.warning && (
                    <p data-ssh-host-key-warning className="mt-1 text-xs text-warning">
                      {testResult.warning}
                    </p>
                  )}
                  {pendingTrust?.key === key && (
                    <SshHostKeyPrompt
                      zh={zh}
                      hostKey={pendingTrust.hostKey}
                      busy={trusting}
                      failed={trustFailed}
                      onTrust={() => void trustPending()}
                      onCancel={() => {
                        setPendingTrust(undefined);
                        setTrustFailed(false);
                      }}
                    />
                  )}
                </li>
              );
            })}
          </ul>
        </SettingsCard>
      )}
      {!noHostsFound && !scanning && onGuide && (
        <button
          type="button"
          className={`${actionClass} self-start`}
          onClick={() => onGuide(t.sshGuidePrompt)}
        >
          {t.sshGuideWithOria}
        </button>
      )}
    </SettingsSection>
  );
}

export function SshHostSettings({ labels, onGuide }: SshHostSettingsProps) {
  const [enabled, setEnabled] = useState(false);
  const desktop = typeof window === 'undefined' ? undefined : window.electronAPI;
  const api = desktop?.ssh;
  const store = desktop?.store;
  const {
    state: quickTerminal,
    open: openTerminal,
    close: closeTerminal,
  } = useSshQuickTerminal(api?.openTerminal, desktop?.terminal);
  const [selected, setSelected] = useState<DefaultRemoteHostPreference | null>();
  const [saving, setSaving] = useState(false);
  const [precheck, setPrecheck] = useState(getCachedRemoteHostPrecheck);
  const [hasSavedHosts, setHasSavedHosts] = useState<boolean | null>(api ? null : false);
  const initialConnectionsRef = useRef<readonly unknown[] | null>(null);

  const onConnectionsChange = useCallback((connections: readonly unknown[]) => {
    // The saved-host section reports its empty initial state before reading the registry.
    initialConnectionsRef.current ??= connections;
    if (connections === initialConnectionsRef.current && connections.length === 0) return;
    setHasSavedHosts(connections.length > 0);
  }, []);
  const previewConnections = hasSavedHosts === null ? precheck?.connections : undefined;
  const showQuickStart = hasSavedHosts !== null || previewConnections !== undefined;
  const [defaultError, setDefaultError] = useState<'load' | 'save'>();

  useEffect(() => {
    // The SSH IPC broadcasts status after add, update and remove, including changes
    // made from the saved-host section. Stop showing the affected host's old health.
    return api?.onStatusChanged?.(({ id }) => {
      invalidateRemoteHostPrecheckCache();
      setPrecheck((current) => {
        if (!current) return current;
        const healthById = { ...current.healthById };
        delete healthById[id];
        return {
          ...current,
          connections: current.connections.filter((host) => host.id !== id),
          healthById,
        };
      });
    });
  }, [api]);

  useEffect(() => {
    if (!enabled || !store?.getSettings || !store?.saveSettings) return;
    let active = true;
    void store.getSettings().then(
      (settings) => {
        if (!active) return;
        setSelected(readDefaultHost(settings));
        setDefaultError(undefined);
      },
      () => {
        if (active) setDefaultError('load');
      }
    );
    return () => {
      active = false;
    };
  }, [enabled, store]);

  const defaultHost: DefaultHostControl | undefined =
    selected === undefined || !store?.saveSettings
      ? undefined
      : {
          selected,
          saving,
          toggle: async (host) => {
            if (saving) return;
            setSaving(true);
            setDefaultError(undefined);
            const next = isDefaultHost(selected, host) ? null : host;
            try {
              await store.saveSettings({ defaultRemoteHost: next });
              invalidateRemoteHostPrecheckCache();
              setSelected(next);
            } catch {
              setDefaultError('save');
            } finally {
              setSaving(false);
            }
          },
        };

  useEffect(() => {
    const flags = window.electronAPI?.featureFlags;
    if (!flags || !api) return;
    let active = true;
    let changed = false;
    const unsubscribe = api.onDiscoveryAvailabilityChanged?.((next) => {
      changed = true;
      setEnabled(next);
      if (!next) {
        closeTerminal();
        invalidateRemoteHostPrecheckCache();
        setPrecheck(undefined);
      }
    });
    void flags
      .isEnabled('enableSSH')
      .then((initial) => {
        if (active && !changed) {
          setEnabled(initial);
          if (!initial) setPrecheck(undefined);
        }
      })
      .catch(() => {});
    return () => {
      active = false;
      unsubscribe?.();
    };
  }, [api, closeTerminal]);

  return (
    <div className="flex min-w-0 flex-col gap-[var(--settings-section-gap)]">
      {showQuickStart && (
        <BotComputerQuickStartCards
          zh={labels.language === i18n.zh.language}
          hasConfiguredHosts={(hasSavedHosts ?? Boolean(previewConnections?.length)) || !!selected}
          onGuide={onGuide}
        />
      )}
      {enabled && quickTerminal && (
        <SshQuickTerminal state={quickTerminal} labels={labels} onClose={closeTerminal} />
      )}
      {enabled && api?.discoverLocalHosts && (
        <DiscoveredHosts
          labels={labels}
          onGuide={onGuide}
          api={api}
          defaultHost={defaultHost}
          onOpenTerminal={openTerminal}
        />
      )}
      <div className="ssh-saved-hosts [&_[data-ssh-saved-host]:has([data-ssh-latency-badge])_[data-ssh-cached-rtt]]:hidden">
        {!!previewConnections?.length && (
          <ul aria-label={labels.sshSavedHosts} className="space-y-2 text-sm text-text-300">
            {previewConnections.map((host) => {
              const health = precheck?.healthById[host.id];
              const status =
                health?.status === 'reconnecting' ? 'connecting' : (health?.status ?? host.status);
              const statusLabel = {
                connected: labels.sshConnected,
                connecting: labels.sshConnecting,
                disconnected: labels.sshDisconnected,
                error: labels.sshError ?? labels.sshErrorUnknown,
              }[status];
              return (
                <li key={host.id} className="flex flex-wrap items-baseline justify-between gap-x-2">
                  <span>{host.name}</span>
                  <span className="text-xs">
                    {statusLabel}
                    {health?.rttMs != null && ` · ${Math.round(health.rttMs)} ms`}
                  </span>
                </li>
              );
            })}
          </ul>
        )}
        <SshSettingsSection
          onConnectionsChange={onConnectionsChange}
          renderHostFooter={(host) => {
            const rttMs = precheck?.healthById[host.id]?.rttMs;
            return (
              <HostCapabilityRow
                name={host.name}
                host={host.username ? `${host.username}@${host.host}` : host.host}
                address={host.host}
                username={host.username}
                sshPort={host.port}
                source="saved"
                zh={labels.language === i18n.zh.language}
                onGuide={onGuide}
              >
                {enabled && host.status === 'connected' && rttMs != null && (
                  <span data-ssh-cached-rtt className="text-xs text-text-300">
                    {Math.round(rttMs)} ms
                  </span>
                )}
                {defaultHost && (
                  <DefaultHostPill
                    control={defaultHost}
                    host={{ source: 'saved', id: host.id }}
                    name={host.name}
                    labels={labels}
                  />
                )}
                {enabled && (
                  <UseHostForBot
                    hostName={host.name}
                    labels={labels}
                    target={{
                      alias: host.host,
                      label: host.name,
                      user: host.username,
                      port: host.port,
                      ...(host.authMethod === 'key' && host.keyPath
                        ? { keyPath: host.keyPath }
                        : {}),
                    }}
                  />
                )}
                {enabled && openTerminal && (
                  <button
                    type="button"
                    className={actionClass}
                    aria-label={`${labels.sshOpenTerminal}: ${host.name}`}
                    onClick={() => void openTerminal({ source: 'saved', id: host.id }, host.name)}
                  >
                    {labels.sshOpenTerminal}
                  </button>
                )}
              </HostCapabilityRow>
            );
          }}
          t={{
            ...labels,
            sshConnections: labels.sshSavedHosts,
            sshConnectionsDesc: labels.sshManualSource,
            sshNoDesktop: labels.sshNoSavedHosts,
          }}
        />
      </div>
      {enabled && defaultError && (
        <p role="alert" className="text-xs text-warning">
          {defaultError === 'load'
            ? labels.sshDefaultHostLoadFailed
            : labels.sshDefaultHostSaveFailed}
        </p>
      )}
    </div>
  );
}
