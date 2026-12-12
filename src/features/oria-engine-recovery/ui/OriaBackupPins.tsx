import { useCallback, useEffect, useRef, useState } from 'react';
import { formatDate, tLang } from '../../../shared/i18n';
import type { AppSettings } from '../../../types';
import type { OriaCoreInitializationStatus } from '../../../../electron/shared/oria-initialization';

import { useBackupPinError, setBackupPinError as setError } from '../model/backupPinErrorStore';

type Backup = NonNullable<OriaCoreInitializationStatus['backups']>[number];

/** Human-readable byte size with fixed B/KB/MB/GB/TB symbols. */
function formatBytes(bytes: number): string {
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = Math.max(0, bytes);
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${unit === 0 ? String(value) : value.toFixed(1)} ${units[unit]}`;
}

/** Backup subsection of the Oria Core runtime settings: pin/unpin only. */
export function OriaBackupPins({ language }: { language: AppSettings['language'] }) {
  const tk = useCallback(
    (key: string, params?: Record<string, string>) => tLang(language, key, params),
    [language]
  );
  const [backups, setBackups] = useState<Backup[]>([]);
  const [busy, setBusy] = useState(false);
  const error = useBackupPinError();
  const [loadError, setLoadError] = useState(false);
  const [maintaining, setMaintaining] = useState(false);
  const mounted = useRef(false);
  const load = useCallback(async () => {
    const api = window.electronAPI?.oriaCoreInitialization;
    if (!api) return;
    try {
      const status = await api.status();
      if (!mounted.current) return;
      setBackups(status.backups ?? []);
      setMaintaining(status.busy === true);
      setLoadError(false);
    } catch {
      if (mounted.current) setLoadError(true);
    }
  }, []);
  useEffect(() => {
    mounted.current = true;
    void load();
    const timer = setInterval(() => void load(), 1_000);
    return () => {
      mounted.current = false;
      clearInterval(timer);
    };
  }, [load]);
  // Single source of truth for pin-button disabled + the maintenance tip:
  // while a pin request is in flight `busy` is true even if a status poll
  // reports `busy: false`, so the tip must not depend on `maintaining` alone.
  const pinControlsDisabled = busy || maintaining;
  const toggle = async (backup: Backup) => {
    if (pinControlsDisabled) return;
    setBusy(true);
    setError(null);
    try {
      const result = await window.electronAPI.oriaCoreInitialization.setBackupPinned({
        backupId: backup.id,
        pinned: !backup.pinned,
      });
      if (result.ok) {
        setError(null);
        await load();
      } else setError(result.code);
    } catch {
      setError('INVALID');
    } finally {
      setBusy(false);
    }
  };
  return (
    <section
      data-oria-core-backup-pins
      className="rounded-xl border border-border-subtle p-4 text-sm"
    >
      <h2 className="font-semibold">{tk('settings.oriaCoreBackups.title')}</h2>
      <p className="mt-2 text-text-400">{tk('settings.oriaCoreBackups.desc')}</p>
      {error || pinControlsDisabled ? (
        <p role="alert" className="mt-2">
          {tk(`settings.oriaCoreBackups.error.${error ?? 'BUSY'}`)}
        </p>
      ) : null}
      {pinControlsDisabled && error && error !== 'BUSY' ? (
        <p role="alert" className="mt-2">
          {tk('settings.oriaCoreBackups.error.BUSY')}
        </p>
      ) : null}
      {loadError ? (
        <p role="alert" className="mt-2">
          {tk('settings.oriaCoreBackups.loadError')}
        </p>
      ) : null}
      {backups.length === 0 ? (
        <p className="mt-2 text-text-400">{tk('settings.oriaCoreBackups.empty')}</p>
      ) : (
        <ul className="mt-2">
          {[...backups]
            .sort((a, b) => b.createdAt - a.createdAt)
            .map((backup) => (
              <li
                key={backup.id}
                data-backup-id={backup.id}
                className="mt-2 flex flex-wrap items-center gap-2"
              >
                <span>
                  {formatDate(new Date(backup.createdAt * 1000), language, {
                    dateStyle: 'medium',
                    timeStyle: 'short',
                  })}
                </span>
                <span>{formatBytes(backup.bytes ?? 0)}</span>
                {backup.pinned ? (
                  <span data-pinned-badge className="rounded bg-control px-2 py-1">
                    {tk('settings.oriaCoreBackups.pinned')}
                  </span>
                ) : null}
                <button
                  type="button"
                  disabled={pinControlsDisabled}
                  data-pin-toggle={backup.id}
                  onClick={() => void toggle(backup)}
                  className="rounded bg-control px-3 py-2 disabled:opacity-50"
                >
                  {backup.pinned
                    ? tk('settings.oriaCoreBackups.unpin')
                    : tk('settings.oriaCoreBackups.pin')}
                </button>
              </li>
            ))}
        </ul>
      )}
      <button
        type="button"
        disabled={busy}
        onClick={() => void load()}
        className="mt-3 rounded bg-control px-3 py-2"
      >
        {tk('settings.oriaCoreBackups.refresh')}
      </button>
    </section>
  );
}
