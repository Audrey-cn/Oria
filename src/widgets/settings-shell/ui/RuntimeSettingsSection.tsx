import { useCallback, useEffect, useRef, useState } from 'react';
import { sanitizeBrandDisplayText } from '../../../shared/brand';
import { ChevronRight, Power, TerminalSquare } from 'lucide-react';

import { formatSettingsError } from './formatSettingsError';
import {
  OriaEngineStoppedPanel,
  OriaBackupPins,
  OriaRecoveryInstances,
  shouldShowOriaCoreStoppedPanel,
} from '../../../features/oria-engine-recovery';
import { runConfirmedAction } from '../../../features/settings-maintenance';
import type { AppSettings } from '../../../types';
import {
  Button,
  SettingsActionGroup,
  SettingsCard,
  SettingsRow,
  SettingsRowStack,
  SettingsSection,
  SettingsStateRow,
  useConfirmStore,
} from '../../../shared/ui';

type OriaCoreApi = NonNullable<typeof window.electronAPI>['oriaCore'];
type OriaCoreTerminalState = Awaited<ReturnType<OriaCoreApi['getTerminalBackends']>>;
type OriaCoreTerminalBackend = OriaCoreTerminalState['backends'][number];
type RuntimeStatusSnapshot = Awaited<ReturnType<OriaCoreApi['getStatus']>>;

const COPY = {
  zh: {
    unavailable: 'Oria Core 桌面运行时不可用。',
    runtimeControls: '运行与执行',
    runtimeControlsDesc: '管理 Oria Core 网关和终端执行环境。',
    gateway: '网关',
    gatewayDesc: '需要时可在此重启，也可随时点击左下角 Gateway 状态圆点。重启会短暂中断当前任务。',
    restart: '重启网关',
    restarting: '重启中',
    restartConfirm: '确定要重启 Oria Core 网关吗？当前活动会话会短暂中断。',
    restartStarted: '网关重启已启动。',
    restartComplete: '网关重启完成。',
    restartFailed: '网关重启失败。',
    terminal: '终端执行环境',
    terminalSsh: 'Agent 远程终端后端 (SSH)',
    moreEnvironments: '更多环境',
    terminalDesc: '选择任务执行命令的位置。就绪环境可直接使用。',
    select: '选择',
    active: '当前',
    ready: '就绪',
    needsSetup: '需要设置',
    unavailableStatus: '不可用',
    refresh: '刷新',
    loading: '加载中',
    error: '加载失败',
    terminalEmpty: '没有可用的终端环境。',
    terminalNotReady: '暂无就绪环境。展开“更多环境”查看设置指引。',
  },
  en: {
    unavailable: 'Oria Core runtime is unavailable.',
    runtimeControls: 'Runtime controls',
    runtimeControlsDesc: 'Manage the Oria Core gateway and terminal execution.',
    gateway: 'Gateway',
    gatewayDesc:
      'Restart here when needed, or click the bottom-left Gateway status dot anytime. Restarting briefly interrupts active tasks.',
    restart: 'Restart gateway',
    restarting: 'Restarting',
    restartConfirm: 'Restart the Oria Core gateway? Active sessions will be briefly interrupted.',
    restartStarted: 'Gateway restart started.',
    restartComplete: 'Gateway restart completed.',
    restartFailed: 'Gateway restart failed.',
    terminal: 'Terminal execution environment',
    terminalSsh: 'Agent remote terminal backend (SSH)',
    moreEnvironments: 'More environments',
    terminalDesc: 'Choose where tasks run commands. Ready environments can be used immediately.',
    select: 'Select',
    active: 'Active',
    ready: 'Ready',
    needsSetup: 'Needs setup',
    unavailableStatus: 'Unavailable',
    refresh: 'Refresh',
    loading: 'Loading',
    error: 'Load failed',
    terminalEmpty: 'No terminal environments are available.',
    terminalNotReady: 'No environments are ready. Open More environments for setup guidance.',
  },
} as const;

function terminalStatusTone(status: OriaCoreTerminalBackend['status']) {
  if (status === 'ready') return 'bg-success/10 text-success border-success/20';
  if (status === 'needs_setup') return 'bg-warning/10 text-warning border-warning/20';
  return 'bg-danger/10 text-danger border-danger/20';
}

export function RuntimeSettingsSection({ language }: { language: AppSettings['language'] }) {
  const locale = language === 'zh' ? 'zh' : 'en';
  const t = COPY[locale];
  const api = typeof window === 'undefined' ? undefined : window.electronAPI?.oriaCore;
  const [terminal, setTerminal] = useState<OriaCoreTerminalState | null>(null);
  const [gatewayState, setGatewayState] = useState<'idle' | 'running' | 'complete' | 'error'>(
    'idle'
  );
  const [busyBackend, setBusyBackend] = useState<string | null>(null);
  const [rawTerminalError, setTerminalError] = useState('');
  const terminalError = formatSettingsError(rawTerminalError, locale);
  const [gatewayError, setGatewayError] = useState('');
  const pollTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pollGenerationRef = useRef(0);
  const mountedRef = useRef(true);
  const invalidateGatewayPoll = useCallback(() => {
    pollGenerationRef.current += 1;
    if (pollTimer.current) clearTimeout(pollTimer.current);
    pollTimer.current = null;
  }, []);
  const loadTerminal = useCallback(async () => {
    if (!api) return;
    setTerminalError('');
    try {
      setTerminal(await api.getTerminalBackends({ profile: null }));
    } catch (cause) {
      setTerminalError(cause instanceof Error ? cause.message : t.error);
    }
  }, [api, t.error]);

  useEffect(() => {
    void loadTerminal();
  }, [loadTerminal]);

  // Runtime status for the stopped/failed-restore banner. The bridge methods
  // are optional at runtime (dev mocks may build a partial hermes API), so the
  // calls stay defensive even though the public type lists them.
  const [runtimeStatus, setRuntimeStatus] = useState<RuntimeStatusSnapshot | null>(null);
  useEffect(() => {
    const bridge = api as
      | {
          getStatus?: () => Promise<RuntimeStatusSnapshot>;
          onStatus?: (listener: (status: RuntimeStatusSnapshot) => void) => () => void;
        }
      | undefined;
    if (!bridge?.getStatus) return;
    let cancelled = false;
    void bridge
      .getStatus()
      .then((status) => {
        if (!cancelled) setRuntimeStatus(status);
      })
      .catch(() => undefined);
    const unsubscribe = bridge.onStatus?.((status) => {
      if (!cancelled) setRuntimeStatus(status);
    });
    return () => {
      cancelled = true;
      unsubscribe?.();
    };
  }, [api]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      invalidateGatewayPoll();
    };
  }, [invalidateGatewayPoll]);

  const pollGateway = useCallback(
    (name: string) => {
      invalidateGatewayPoll();
      if (!api || !mountedRef.current) return;
      const generation = ++pollGenerationRef.current;
      const isCurrent = () => mountedRef.current && pollGenerationRef.current === generation;
      const tick = async () => {
        if (!isCurrent()) return;
        pollTimer.current = null;
        try {
          const status = await api.getHubActionStatus({ profile: null, name, lines: 20 });
          if (!isCurrent()) return;
          if (!status.running && status.exitCode !== null) {
            if (!isCurrent()) return;
            setGatewayState(status.exitCode === 0 ? 'complete' : 'error');
            return;
          }
          if (!status.running) {
            if (!isCurrent()) return;
            setGatewayState('error');
            return;
          }
          if (!isCurrent()) return;
          pollTimer.current = setTimeout(tick, 1_000);
        } catch {
          if (!isCurrent()) return;
          setGatewayState('error');
        }
      };
      if (!isCurrent()) return;
      pollTimer.current = setTimeout(tick, 500);
    },
    [api, invalidateGatewayPoll]
  );

  const restartGateway = useCallback(async () => {
    if (!api) return;
    await runConfirmedAction(
      () =>
        useConfirmStore.getState().showConfirm({
          message: t.restartConfirm,
          confirmLabel: t.restart,
          danger: true,
        }),
      async () => {
        setGatewayError('');
        setGatewayState('running');
        try {
          const action = await api.restartOriaCoreGateway();
          pollGateway(action.name);
        } catch (cause) {
          setGatewayState('error');
          setGatewayError(cause instanceof Error ? cause.message : t.restartFailed);
        }
      }
    );
  }, [api, pollGateway, t.restart, t.restartConfirm, t.restartFailed]);

  const selectBackend = useCallback(
    async (backend: OriaCoreTerminalBackend) => {
      if (!api || backend.active || backend.status !== 'ready') return;
      setBusyBackend(backend.name);
      setTerminalError('');
      try {
        await api.selectTerminalBackend({ profile: null, backend: backend.name });
        await loadTerminal();
      } catch (cause) {
        setTerminalError(cause instanceof Error ? cause.message : t.error);
      } finally {
        setBusyBackend(null);
      }
    },
    [api, loadTerminal, t.error]
  );

  if (!api) {
    return (
      <SettingsSection title={t.runtimeControls} subtitle={t.runtimeControlsDesc}>
        <SettingsCard>
          <SettingsStateRow state="empty" title={t.unavailable} />
        </SettingsCard>
      </SettingsSection>
    );
  }

  const renderBackend = (backend: OriaCoreTerminalBackend) => (
    <SettingsRow
      key={backend.name}
      title={
        backend.name === 'ssh' ? t.terminalSsh : sanitizeBrandDisplayText(backend.label, locale)
      }
      description={sanitizeBrandDisplayText(
        [backend.description, backend.detail].filter(Boolean).join(' '),
        locale
      )}
      icon={<TerminalSquare size={15} />}
    >
      <SettingsActionGroup>
        <span
          className={`shrink-0 rounded-full border px-2 py-0.5 text-[11px] font-medium ${terminalStatusTone(backend.status)}`}
        >
          {backend.status === 'ready'
            ? t.ready
            : backend.status === 'needs_setup'
              ? t.needsSetup
              : t.unavailableStatus}
        </span>
        <span
          data-terminal-backend={backend.name}
          data-terminal-active={backend.active ? 'true' : undefined}
        >
          {backend.status === 'ready' ? (
            <Button
              size="sm"
              variant="secondary"
              onClick={() => void selectBackend(backend)}
              disabled={backend.active || busyBackend !== null}
              loading={busyBackend === backend.name}
            >
              {backend.active ? t.active : t.select}
            </Button>
          ) : backend.active ? (
            <span className="text-xs text-text-400">{t.active}</span>
          ) : null}
        </span>
      </SettingsActionGroup>
    </SettingsRow>
  );
  const readyBackends = terminal?.backends.filter((backend) => backend.status === 'ready') ?? [];
  const otherBackends = terminal?.backends.filter((backend) => backend.status !== 'ready') ?? [];
  return (
    <div
      data-oria-core-runtime-settings
      className="flex flex-col gap-[var(--settings-section-gap)]"
    >
      {runtimeStatus && shouldShowOriaCoreStoppedPanel(runtimeStatus) ? (
        <div data-oria-core-settings-stopped-banner>
          <OriaEngineStoppedPanel language={language} stopReason={runtimeStatus.stopReason} />
        </div>
      ) : null}
      <SettingsSection
        title={t.terminal}
        subtitle={t.terminalDesc}
        actions={
          <SettingsActionGroup>
            <Button size="sm" variant="secondary" onClick={() => void loadTerminal()}>
              {t.refresh}
            </Button>
          </SettingsActionGroup>
        }
      >
        <SettingsCard>
          <SettingsRowStack>
            {!terminal ? (
              <SettingsStateRow
                state={terminalError ? 'error' : 'loading'}
                title={terminalError || t.loading}
              />
            ) : (
              <>
                {terminalError ? <SettingsStateRow state="error" title={terminalError} /> : null}
                {terminal.backends.length === 0 ? (
                  <SettingsStateRow state="empty" title={t.terminalEmpty} />
                ) : readyBackends.length === 0 ? (
                  <SettingsStateRow state="empty" title={t.terminalNotReady} />
                ) : null}
                {readyBackends.map(renderBackend)}
              </>
            )}
          </SettingsRowStack>
          {otherBackends.length > 0 ? (
            <details
              data-more-terminal-environments
              className="group border-t border-border-subtle"
            >
              <summary className="flex cursor-pointer list-none items-center gap-2 px-4 py-3 text-xs text-text-400 hover:bg-control-hover [&::-webkit-details-marker]:hidden">
                <ChevronRight
                  size={14}
                  aria-hidden="true"
                  className="transition-transform group-open:rotate-90"
                />
                {t.moreEnvironments}
                <span className="ml-auto">{otherBackends.length}</span>
              </summary>
              <SettingsRowStack>{otherBackends.map(renderBackend)}</SettingsRowStack>
            </details>
          ) : null}
        </SettingsCard>
      </SettingsSection>

      <details>
        <summary className="cursor-pointer py-2 text-sm font-medium text-text-200">
          {language === 'zh' ? '恢复与备份' : 'Recovery and backups'}
        </summary>
        <OriaRecoveryInstances language={language} />
        <OriaBackupPins language={language} />
      </details>
      <SettingsSection>
        <SettingsCard variant="secondary">
          <SettingsRowStack>
            <SettingsRow
              size="compact"
              title={t.gateway}
              description={t.gatewayDesc}
              icon={<Power size={15} />}
            >
              <div className="flex flex-col items-end gap-1.5">
                <Button
                  size="sm"
                  variant="danger"
                  data-settings-dangerous-action="restart-oria-core-gateway"
                  onClick={() => void restartGateway()}
                  disabled={gatewayState === 'running'}
                  loading={gatewayState === 'running'}
                >
                  {gatewayState === 'running' ? t.restarting : t.restart}
                </Button>
                <span
                  data-gateway-status={gatewayState}
                  aria-live="polite"
                  className="text-[11px] text-text-500"
                >
                  {gatewayState === 'complete'
                    ? t.restartComplete
                    : gatewayState === 'error'
                      ? t.restartFailed
                      : gatewayState === 'running'
                        ? t.restartStarted
                        : ''}
                </span>
                {gatewayError ? (
                  <span role="alert" className="text-[11px] text-danger">
                    {formatSettingsError(gatewayError, locale)}
                  </span>
                ) : null}
              </div>
            </SettingsRow>
          </SettingsRowStack>
        </SettingsCard>
      </SettingsSection>
    </div>
  );
}
