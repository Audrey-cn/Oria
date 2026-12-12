import { useCallback, useEffect, useState } from 'react';

import {
  CAPABILITIES_CHANGED_EVENT,
  normalizeCapabilityId,
} from '../../../shared/lib/capabilityLifecycle';
import { SettingsCard, SettingsRow, SettingsRowStack } from '../../../shared/ui';

interface ComputerUseState {
  isActive: boolean;
  startedAt: number | null;
  screenshotUrl: string | null;
  action: string | null;
}

export function ComputerUseSettingsSection({ t }: { t: Record<string, string> }) {
  const [state, setState] = useState<ComputerUseState | null>(null);
  const [cuaDriverStatus, setCuaDriverStatus] = useState<'ready' | 'disabled' | 'unavailable'>(
    'unavailable'
  );

  const refresh = useCallback(() => {
    const api = typeof window === 'undefined' ? undefined : window.electronAPI?.computerUse;
    if (typeof api?.getState !== 'function') return;
    void api
      .getState()
      .then((next) => setState(next))
      .catch(() => setState(null));
  }, []);

  useEffect(() => {
    const api = typeof window === 'undefined' ? undefined : window.electronAPI?.computerUse;
    if (typeof api?.getState !== 'function') return;
    refresh();
    if (typeof api.onStateChanged !== 'function') return;
    const unsubscribe = api.onStateChanged((next) => setState(next));
    return unsubscribe;
  }, [refresh]);

  useEffect(() => {
    let request = 0;
    const checkCuaDriver = () => {
      const current = ++request;
      const api = window.electronAPI;
      const driverId = normalizeCapabilityId('cua-driver');
      let pluginEnabled: boolean | undefined;
      let serverEnabled: boolean | undefined;
      const publish = () => {
        if (current !== request) return;
        const enabled =
          pluginEnabled === undefined ? serverEnabled : pluginEnabled && serverEnabled !== false;
        setCuaDriverStatus(enabled === undefined ? 'unavailable' : enabled ? 'ready' : 'disabled');
      };
      const plugins = api?.plugins?.listBuiltin?.();
      const catalog = api?.oriaCore?.getHubMcpCatalog?.({ profile: null });
      void plugins?.then(
        (list) => {
          const driver = list.find(({ id }) => normalizeCapabilityId(id) === driverId);
          pluginEnabled = driver?.installed ? driver.enabled : undefined;
          if (pluginEnabled !== undefined || !catalog) publish();
        },
        () => {
          if (!catalog) publish();
        }
      );
      void catalog?.then((result) => {
        serverEnabled = result.servers.find(
          ({ name }) => normalizeCapabilityId(name) === driverId
        )?.enabled;
        publish();
      }, publish);
    };
    void checkCuaDriver();
    const onInvalidated = (event: Event) => {
      const domains: unknown = (event as CustomEvent).detail;
      if (Array.isArray(domains) && domains.includes('mcp')) checkCuaDriver();
    };
    window.addEventListener(CAPABILITIES_CHANGED_EVENT, checkCuaDriver);
    window.addEventListener('oria-core:invalidated', onInvalidated);
    return () => {
      request++;
      window.removeEventListener(CAPABILITIES_CHANGED_EVENT, checkCuaDriver);
      window.removeEventListener('oria-core:invalidated', onInvalidated);
    };
  }, []);

  const active = state?.isActive === true;

  return (
    <div data-settings-view="computer-use">
      <SettingsCard>
        <SettingsRowStack>
          <SettingsRow
            layout="split"
            title={t.computerUseStatus ?? 'CUA Driver status'}
            rowId="computer-use.status"
          >
            <span
              className={`flex items-center gap-2 text-sm ${
                cuaDriverStatus === 'ready' && active ? 'text-success' : 'text-text-400'
              }`}
            >
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  cuaDriverStatus === 'ready' && active
                    ? 'bg-success ring-1 ring-success/20'
                    : 'bg-text-500'
                }`}
              />
              {cuaDriverStatus === 'ready'
                ? active
                  ? (t.computerUseStatusActive ?? 'Active')
                  : (t.computerUseStatusIdle ?? 'Idle')
                : cuaDriverStatus === 'disabled'
                  ? (t.computerUseStatusDisabled ?? 'Disabled')
                  : (t.computerUseStatusUnavailable ?? 'Unavailable')}
            </span>
          </SettingsRow>

          <SettingsRow
            layout="split"
            title={t.cuaEmergencyStop ?? 'Emergency stop shortcut'}
            description={
              t.cuaEmergencyStopDesc ??
              'Press either key to instantly abort any active computer-use session.'
            }
            rowId="computer-use.emergency-stop"
          >
            <span className="flex items-center gap-1.5 text-sm text-text-300">
              <kbd className="rounded border border-border bg-control px-1.5 py-0.5 font-mono text-xs">
                ⌘.
              </kbd>
              <span className="text-text-500">/</span>
              <kbd className="rounded border border-border bg-control px-1.5 py-0.5 font-mono text-xs">
                Esc
              </kbd>
            </span>
          </SettingsRow>
        </SettingsRowStack>
      </SettingsCard>
    </div>
  );
}
