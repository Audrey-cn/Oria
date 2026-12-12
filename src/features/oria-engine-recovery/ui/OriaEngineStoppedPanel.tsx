import { useCallback, useEffect, useRef, useState } from 'react';
import type { OriaCoreInitializationStatus } from '../../../../electron/shared/oria-initialization';

import { useOriaRecoveryTranslation } from '../hooks/useOriaRecoveryTranslation';

type Backup = NonNullable<OriaCoreInitializationStatus['backups']>[number];
type StopReason = 'restore-failed' | 'user' | 'import-failed';

/**
 * A restore attempt's settled outcome, reported to the owning surface even
 * when this banner has already unmounted — a successful restore clears
 * `stopReason` and removes the banner before the async continuation runs, so
 * the completion must outlive the panel (R8B-GUI-01 / G1 stale-UI).
 */
export type OriaCoreRestoreSettledResult = {
  ok: boolean;
  message: { key: string; params?: Record<string, string> };
};

const STATUS_POLL_MS = 1_000;

/**
 * Whether the unified "gateway is stopped" panel belongs on a runtime surface.
 * A durable stop shows it with or without a reason; a compat-gate `invalid` or
 * a `crashed` runtime shows it only while a failed-restore / failed-import
 * banner applies — transient in-between states (starting / restarting /
 * stopping) never do.
 */
export function shouldShowOriaCoreStoppedPanel(status: {
  state: string;
  stopReason?: StopReason;
}): boolean {
  return (
    status.state === 'stopped' ||
    ((status.state === 'invalid' || status.state === 'crashed') &&
      (status.stopReason === 'restore-failed' || status.stopReason === 'import-failed'))
  );
}

/**
 * OriaEngineStoppedPanel — the failed-restore follow-through surface shared
 * by the runtime repair gate, the runtime settings section and the stopped
 * chat shell. Presents the unified "gateway is stopped" status, the
 * restore-failed / import-failed reason when it applies (a failed import kept
 * the original instance and needs a manual start), and the two follow-through
 * actions: 「启动 Oria Core」(the normal gateway start flow, never the REST sidecar
 * restart) and 「换一个备份恢复」(an inline backup list that restores through
 * `oriaCoreInitialization.initialize`). Controls stay disabled while any
 * maintenance (restore / import / pin / start) is in flight.
 */
export function OriaEngineStoppedPanel({
  language,
  stopReason,
  onRestoreSettled,
}: {
  language?: string;
  stopReason?: StopReason;
  onRestoreSettled?: (result: OriaCoreRestoreSettledResult) => void;
}) {
  const tk = useOriaRecoveryTranslation(language);
  const [backups, setBackups] = useState<Backup[]>([]);
  const [maintaining, setMaintaining] = useState(false);
  const [starting, setStarting] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [showBackups, setShowBackups] = useState(false);
  const [message, setMessage] = useState<{
    key: string;
    params?: Record<string, string>;
    error?: boolean;
  } | null>(null);
  const mounted = useRef(false);
  const load = useCallback(async () => {
    const api = window.electronAPI?.oriaCoreInitialization;
    if (!api) return;
    try {
      const status = await api.status();
      if (!mounted.current) return;
      setBackups(status.backups ?? []);
      setMaintaining(status.busy === true);
    } catch {
      // Status hiccup: keep the last known list and busy flag.
    }
  }, []);
  useEffect(() => {
    mounted.current = true;
    void load();
    const timer = setInterval(() => void load(), STATUS_POLL_MS);
    // R10B-D03: a completed reimport clears main-process `busy` before the
    // initialize IPC returns, but this panel used to wait for the next 1s
    // poll — and a same-stopReason retry never got a synthetic status
    // event. Reload as soon as runtime status is pushed.
    const unsubscribe = window.electronAPI?.oriaCore?.onStatus?.(() => {
      void load();
    });
    return () => {
      mounted.current = false;
      clearInterval(timer);
      unsubscribe?.();
    };
  }, [load]);
  // One source of truth for the disabled state: a start or restore of ours, or
  // any maintenance reported by the shared status poll (import / pin / other).
  const controlsDisabled = starting || restoring || maintaining;
  const start = async () => {
    const api = window.electronAPI?.oriaCoreInitialization;
    if (!api || controlsDisabled) return;
    setStarting(true);
    setMessage(null);
    try {
      const result = await api.startGateway();
      if (!mounted.current) return;
      setMessage(
        result.ok
          ? { key: 'settings.oriaCoreGateway.started' }
          : {
              key: result.code
                ? `settings.oriaCoreInit.error.${result.code}`
                : 'settings.oriaCoreGateway.startFailed',
              error: true,
            }
      );
    } catch {
      if (mounted.current) setMessage({ key: 'settings.oriaCoreGateway.startFailed', error: true });
    } finally {
      if (mounted.current) setStarting(false);
      void load();
    }
  };
  const restore = async (backupId: string) => {
    const api = window.electronAPI?.oriaCoreInitialization;
    if (!api || controlsDisabled) return;
    setRestoring(true);
    setMessage(null);
    try {
      const result = await api.initialize({ mode: 'restore', backupId });
      // R8B-GUI-01 (G1 stale-UI): a successful restore clears `stopReason` and
      // unmounts this banner, so the settled outcome must reach the owning
      // surface unconditionally — `mounted.current` only guards this panel's
      // own setState. The recoveredName lookup also runs after unmount.
      let settled: OriaCoreRestoreSettledResult;
      if (result.ok) {
        const latest = await api.status().catch(() => undefined);
        settled = {
          ok: true,
          message: {
            key: 'settings.oriaCoreRepair.restored',
            params: { name: latest?.recoveredName ?? '—' },
          },
        };
      } else {
        settled = {
          ok: false,
          message: {
            key: result.code
              ? `settings.oriaCoreInit.error.${result.code}`
              : 'settings.oriaCoreRepair.restoreFailed',
          },
        };
      }
      onRestoreSettled?.(settled);
      if (!mounted.current) return;
      setMessage({ ...settled.message, error: !settled.ok });
    } catch {
      onRestoreSettled?.({ ok: false, message: { key: 'settings.oriaCoreRepair.restoreError' } });
      if (mounted.current) setMessage({ key: 'settings.oriaCoreRepair.restoreError', error: true });
    } finally {
      if (mounted.current) setRestoring(false);
      void load();
    }
  };
  return (
    <section
      data-oria-core-gateway-stopped
      className="w-full rounded-xl border border-border-subtle bg-surface p-4 text-left text-sm text-text-100"
    >
      <p role="status" data-oria-core-gateway-stopped-status className="font-semibold">
        {tk('settings.oriaCoreGateway.stopped')}
      </p>
      {stopReason === 'restore-failed' ? (
        <div data-oria-core-gateway-restore-failed role="alert" className="mt-2">
          <p className="font-semibold text-danger">
            {tk('settings.oriaCoreGateway.restoreFailed')}
          </p>
          <p className="mt-1 text-text-400">{tk('settings.oriaCoreGateway.restoreFailedDesc')}</p>
        </div>
      ) : null}
      {stopReason === 'import-failed' ? (
        <div data-oria-core-gateway-import-failed role="alert" className="mt-2">
          <p className="font-semibold text-danger">{tk('settings.oriaCoreGateway.importFailed')}</p>
          <p className="mt-1 text-text-400">{tk('settings.oriaCoreGateway.importFailedDesc')}</p>
        </div>
      ) : null}
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <button
          type="button"
          data-oria-core-start-gateway
          disabled={controlsDisabled}
          onClick={() => void start()}
          className="rounded bg-control px-3 py-2 disabled:opacity-50"
        >
          {starting
            ? tk('settings.oriaCoreGateway.starting')
            : tk('settings.oriaCoreGateway.start')}
        </button>
        <button
          type="button"
          data-oria-core-restore-other
          disabled={controlsDisabled}
          onClick={() => setShowBackups((open) => !open)}
          className="rounded bg-control px-3 py-2 disabled:opacity-50"
        >
          {tk('settings.oriaCoreGateway.restoreOther')}
        </button>
      </div>
      {controlsDisabled && !starting && !restoring ? (
        <p role="status" className="mt-2 text-text-400">
          {tk('settings.oriaCoreGateway.maintenance')}
        </p>
      ) : null}
      {showBackups ? (
        <div data-oria-core-gateway-backups className="mt-3">
          {backups.length === 0 ? (
            <p className="text-text-400">{tk('settings.oriaCoreRepair.noBackups')}</p>
          ) : (
            [...backups]
              .sort((a, b) => b.createdAt - a.createdAt)
              .map((backup) => (
                <button
                  key={backup.id}
                  type="button"
                  data-oria-core-gateway-restore={backup.id}
                  disabled={controlsDisabled}
                  onClick={() => void restore(backup.id)}
                  className="mt-2 block rounded bg-control px-3 py-2 disabled:opacity-50"
                >
                  {tk('settings.oriaCoreRepair.restore', {
                    date: new Date(backup.createdAt * 1000).toLocaleString(language ?? 'en'),
                    schema: String(backup.schema),
                  })}
                </button>
              ))
          )}
        </div>
      ) : null}
      {message ? (
        <p role={message.error ? 'alert' : 'status'} className="mt-2">
          {tk(message.key, message.params)}
        </p>
      ) : null}
    </section>
  );
}
