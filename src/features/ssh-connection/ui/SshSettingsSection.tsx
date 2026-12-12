import { tLang } from '../../../shared/i18n';
import { useAppStore } from '../../../stores/useAppStore';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import type { SshConnection } from '../model';

import { useSshConnection } from '../model';
import { SshConnectionSection } from './SshConnectionSection';

/**
 * The main process owns the `enableSSH` capability flag. The Settings toggle
 * writes the runtime flag and persists the user's choice through the settings
 * store (`store:settings:save`). The main process re-applies it at startup with
 * `applyPersistedFeatureFlags`, so it survives restarts. When the capability is
 * off, connection actions are hidden and the TOFU explanation is shown instead.
 */
export function SshSettingsSection({
  t,
  renderHostFooter,
  onConnectionsChange,
}: {
  t: Record<string, string>;
  renderHostFooter?: (host: SshConnection) => ReactNode;
  onConnectionsChange?: (connections: SshConnection[]) => void;
}) {
  const language = useAppStore((s) => s.settings.language) ?? 'en';
  const [sshEnabled, setSshEnabled] = useState(false);
  const [isTogglingSsh, setIsTogglingSsh] = useState(false);
  // Toggle/persist errors live in their own sticky state: the shared
  // connection `error` is cleared by useSshConnection.refresh(), which runs
  // when the flag flip re-enables the section — it would clobber the message.
  // Shown regardless of the re-read flag value, so a persist failure while
  // toggling OFF is never silent (the choice would silently not survive
  // restarts otherwise).
  const [persistError, setPersistError] = useState('');
  const ssh = useSshConnection({
    enabled: sshEnabled,
    labels: t,
    loadWhileDisabled: !!onConnectionsChange,
  });

  useEffect(() => {
    onConnectionsChange?.(ssh.connections);
  }, [onConnectionsChange, ssh.connections]);

  useEffect(() => {
    const api = typeof window === 'undefined' ? undefined : window.electronAPI?.featureFlags;
    if (typeof api?.isEnabled !== 'function') return;
    let cancelled = false;
    void api
      .isEnabled('enableSSH')
      .then((enabled) => {
        if (!cancelled) setSshEnabled(enabled === true);
      })
      .catch(() => {
        /* capability stays off (fail-closed) */
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const toggleSsh = useCallback((next: boolean) => {
    const api = typeof window === 'undefined' ? undefined : window.electronAPI;
    const featureFlags = api?.featureFlags;
    if (!featureFlags || typeof featureFlags.set !== 'function') return;
    setIsTogglingSsh(true);
    setPersistError('');
    void (async () => {
      try {
        await featureFlags.set('enableSSH', next);
        await api?.store?.saveSettings({ enableSSH: next });
        setSshEnabled(next);
      } catch {
        setPersistError('settings.ssh.toggleError');
        // Re-read the authoritative runtime flag so the UI never shows a
        // state the main process disagrees with.
        const current = await featureFlags.isEnabled('enableSSH').catch(() => false);
        setSshEnabled(current === true);
      } finally {
        setIsTogglingSsh(false);
      }
    })();
  }, []);

  return (
    <div data-settings-view="ssh" className="flex flex-col gap-[var(--settings-section-gap)]">
      {persistError && (
        <div
          data-ssh-toggle-error
          className="rounded-md border border-warning/25 bg-warning/10 px-3 py-2 text-xs leading-5 text-warning"
        >
          {tLang(language, persistError)}
        </div>
      )}
      <SshConnectionSection
        t={t}
        sshEnabled={sshEnabled}
        onToggleSsh={toggleSsh}
        isTogglingSsh={isTogglingSsh}
        renderHostFooter={renderHostFooter}
        {...ssh}
      />
    </div>
  );
}
