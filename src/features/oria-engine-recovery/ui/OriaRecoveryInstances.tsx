import { useOriaRecoveryTranslation } from '../hooks/useOriaRecoveryTranslation';
import { useCallback, useEffect, useState } from 'react';
import type { OriaCoreInitializationStatus } from '../../../../electron/shared/oria-initialization';

/** Shared by settings and the repair gate, including when the active DB cannot start. */
export function OriaRecoveryInstances({
  refreshKey = '',
  language,
}: {
  refreshKey?: string;
  language?: string;
}) {
  const tk = useOriaRecoveryTranslation(language);
  const [instances, setInstances] = useState<
    NonNullable<OriaCoreInitializationStatus['instances']>
  >([]);
  const [pending, setPending] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const load = useCallback(async () => {
    const api = window.electronAPI?.oriaCoreInitialization;
    if (!api) return;
    try {
      setInstances((await api.status()).instances ?? []);
      setMessage('');
    } catch {
      setMessage('settings.oriaCoreRecovery.loadError');
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load, refreshKey]);
  const activate = async () => {
    if (!pending || busy) return;
    setBusy(true);
    try {
      const result = await window.electronAPI.oriaCoreInitialization.initialize({
        mode: 'switch',
        instanceId: pending,
      });
      setMessage(
        result.ok
          ? 'settings.oriaCoreRecovery.switched'
          : result.code
            ? `settings.oriaCoreInit.error.${result.code}`
            : 'settings.oriaCoreRecovery.switchError'
      );
      if (!result.ok) setBusy(false);
    } catch {
      setMessage('settings.oriaCoreRecovery.switchError');
      setBusy(false);
    }
    setPending(null);
  };
  return (
    <section
      data-oria-core-recovery-instances
      className="rounded-xl border border-border-subtle p-4 text-sm"
    >
      <h2 className="font-semibold">{tk('settings.oriaCoreRecovery.title')}</h2>
      <p className="mt-2 text-text-400">{tk('settings.oriaCoreRecovery.desc')}</p>
      {instances.map((instance) => (
        <div key={instance.id} className="mt-3 flex flex-wrap items-center gap-2">
          <span className="break-all">
            {instance.original
              ? tk('settings.oriaCoreRecovery.original')
              : tk('settings.oriaCoreRecovery.copy', { id: instance.id })}
            {instance.active ? tk('settings.oriaCoreRecovery.active') : ''}
          </span>
          {!instance.active ? (
            <button
              type="button"
              disabled={busy || !!pending}
              onClick={() => setPending(instance.id)}
              className="rounded bg-control px-3 py-2 disabled:opacity-50"
            >
              {instance.original
                ? tk('settings.oriaCoreRecovery.switchOriginal')
                : tk('settings.oriaCoreRecovery.switchCopy')}
            </button>
          ) : null}
        </div>
      ))}
      {instances.length <= 1 ? (
        <p className="mt-2 text-text-400">{tk('settings.oriaCoreRecovery.empty')}</p>
      ) : null}
      {pending ? (
        <div
          role="alertdialog"
          aria-label={tk('settings.oriaCoreRecovery.confirmTitle')}
          className="mt-3 rounded border border-border-subtle p-3"
        >
          <p>{tk('settings.oriaCoreRecovery.confirmDesc')}</p>
          <button
            type="button"
            onClick={() => void activate()}
            disabled={busy}
            className="mt-2 rounded bg-control px-3 py-2"
          >
            {tk('settings.oriaCoreRecovery.confirm')}
          </button>
          <button
            type="button"
            onClick={() => setPending(null)}
            disabled={busy}
            className="ml-2 px-3 py-2"
          >
            {tk('settings.oriaCoreRecovery.cancel')}
          </button>
        </div>
      ) : null}
      {message ? (
        <p role="status" className="mt-2">
          {tk(message)}
        </p>
      ) : null}
      <button
        type="button"
        disabled={busy}
        onClick={() => void load()}
        className="mt-3 rounded bg-control px-3 py-2"
      >
        {tk('settings.oriaCoreRecovery.refresh')}
      </button>
    </section>
  );
}
