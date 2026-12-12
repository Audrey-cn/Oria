import { useEffect, useId, useRef, useState } from 'react';
import {
  SettingsCard,
  SettingsRow,
  SettingsRowStack,
  SettingsSection,
  Toggle,
} from '../../../shared/ui';
import type { AppSettings } from '../../../types';

type DaemonStatus = Awaited<ReturnType<NonNullable<ElectronAPI['daemonSync']>['status']>>;

export function DaemonSettingsCard({ language }: { language: AppSettings['language'] }) {
  const zh = language === 'zh';
  const labelId = useId();
  const [status, setStatus] = useState<DaemonStatus | null>(null);
  const [pendingEnabled, setPendingEnabled] = useState<boolean | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const saving = useRef(false);
  const revision = useRef(0);
  const api = window.electronAPI?.daemonSync;

  useEffect(() => {
    if (!api?.status) return;
    const requestRevision = revision;
    const refresh = async () => {
      if (saving.current) return;
      const request = ++revision.current;
      try {
        const next = await api.status();
        if (request === revision.current) setStatus(next);
      } catch {
        if (request === revision.current) setStatus(null);
      }
    };
    void refresh();
    window.addEventListener('focus', refresh);
    return () => {
      requestRevision.current++;
      window.removeEventListener('focus', refresh);
    };
  }, [api]);

  const canSetAutoStart =
    status?.autoStartSupported === true &&
    (status?.launcherAvailable !== false || status?.autoStartEnabled === true) &&
    !!api?.setAutoStart;
  const enabled = pendingEnabled ?? status?.autoStartEnabled ?? false;

  async function changeAutoStart(next: boolean) {
    if (
      !canSetAutoStart ||
      (next && status?.launcherAvailable === false) ||
      !api?.setAutoStart ||
      saving.current
    )
      return;
    saving.current = true;
    const request = ++revision.current;
    setSaveError(null);
    setPendingEnabled(next);
    try {
      await api.setAutoStart(next);
      if (request === revision.current) {
        setStatus((current) => (current ? { ...current, autoStartEnabled: next } : current));
      }
    } catch (error) {
      if (request === revision.current) {
        const message = zh
          ? '无法保存开机自启动设置。'
          : 'Could not save the daemon auto-start setting.';
        setSaveError(
          !zh && error instanceof Error && error.message ? `${message} ${error.message}` : message
        );
      }
    } finally {
      saving.current = false;
      setPendingEnabled(null);
    }
  }

  const title = zh ? '后台常驻与频道守护' : 'Background Daemon & Channels';
  const desktopMode = zh ? '随桌面应用运行' : 'Runs with the desktop app';
  const mode =
    status?.mode === 'attach'
      ? zh
        ? '后台守护运行中'
        : 'Background daemon running'
      : status || !api?.status
        ? desktopMode
        : zh
          ? '状态暂不可用'
          : 'Status unavailable';

  return (
    <SettingsSection
      role="region"
      aria-labelledby={labelId}
      title={<span id={labelId}>{title}</span>}
    >
      <SettingsCard>
        <SettingsRowStack>
          <SettingsRow title={zh ? '运行模式' : 'Runtime mode'} size="compact">
            <span className="text-sm text-text-400">{mode}</span>
          </SettingsRow>
          <SettingsRow title={zh ? '跨频道未读' : 'Cross-channel unread'} size="compact">
            <span className="text-sm tabular-nums text-text-400">{status?.unreadTotal ?? '—'}</span>
          </SettingsRow>
          <SettingsRow
            title={zh ? '开机自启动' : 'Start at login'}
            description={
              status?.launcherAvailable === false
                ? zh
                  ? '当前版本尚未内置独立守护进程可执行文件，暂不可启用开机自启。'
                  : 'This version does not include a standalone daemon executable, so start at login is unavailable.'
                : canSetAutoStart
                  ? zh
                    ? '登录系统时自动启动守护进程。'
                    : 'Automatically start the daemon when you log in.'
                  : status?.autoStartSupported === false
                    ? zh
                      ? '此系统不支持守护进程开机自启动。'
                      : 'Daemon auto-start is unavailable on this operating system.'
                    : zh
                      ? '当前版本无法管理守护进程的开机自启动。'
                      : 'Daemon auto-start controls are unavailable in this version.'
            }
            size="compact"
          >
            {(a11y) => (
              <Toggle
                {...a11y}
                checked={enabled}
                disabled={!canSetAutoStart || pendingEnabled !== null}
                onChange={changeAutoStart}
              />
            )}
          </SettingsRow>
          {pendingEnabled !== null && (
            <p role="status" className="px-4 pb-3 text-sm text-text-400">
              {zh ? '正在保存开机自启动设置…' : 'Saving daemon auto-start setting…'}
            </p>
          )}
          {saveError && (
            <p role="alert" className="px-4 pb-3 text-sm text-danger">
              {saveError}
            </p>
          )}
        </SettingsRowStack>
      </SettingsCard>
    </SettingsSection>
  );
}
