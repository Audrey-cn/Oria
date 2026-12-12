import { useEffect, useRef } from 'react';
import {
  BOT_COMPANION_CHANGED_EVENT,
  DEFAULT_COMPANION_CHANGED_EVENT,
  DEFAULT_CONFIG,
  readCompanionConfig,
  resolveEffectiveCompanionConfig,
  verifiedCommandRoute,
} from './useBotEnvironment';
import type { BotDeviceAwarenessContext } from './useBotShellPromptContext';

const REFRESH_INTERVAL = 20_000;
const MAX_RETRY_INTERVAL = 300_000;

export const referenceRule =
  'The assigned screen identifies the intended device, not a command route or permission to control it. Auxiliary SSH entries are candidates only. If the user requests work there, require a matching verified terminal target before executing. Never substitute a local, Windows or other host, bypass the route with raw SSH, or change the user’s selected backend.';

/** Warm snapshots in the background; sending never waits for discovery. */
export function useBotDeviceAwareness(profile: string | null | undefined) {
  const snapshots = useRef(new Map<string | null, BotDeviceAwarenessContext>());
  useEffect(() => {
    if (profile === undefined) return;
    const profileSnapshots = snapshots.current;
    let generation = 0;
    let timer: number | undefined;
    let retryDelay = REFRESH_INTERVAL;
    const api = window.electronAPI;
    const runtime = api?.oriaCoreRuntime;
    const refresh = async () => {
      window.clearTimeout(timer);
      const request = ++generation;
      const config = await readCompanionConfig(runtime, profile);
      if (request !== generation) return;
      if (!config) {
        profileSnapshots.delete(profile);
        timer = window.setTimeout(refresh, retryDelay);
        retryDelay = Math.min(retryDelay * 2, MAX_RETRY_INTERVAL);
        return;
      }
      retryDelay = REFRESH_INTERVAL;
      const [shared, terminal, hosts, registry] = await Promise.allSettled([
        profile !== null && !config.sshHost ? readCompanionConfig(runtime, null) : undefined,
        runtime?.getTerminalBackends?.({ profile }),
        api?.sandbox?.companionHosts?.(),
        api?.ssh?.list?.(),
      ]);
      if (request !== generation) return;
      const effective = resolveEffectiveCompanionConfig(
        profile,
        config,
        shared.status === 'fulfilled' ? (shared.value ?? DEFAULT_CONFIG) : DEFAULT_CONFIG
      );
      const assigned =
        effective.bindingMode === 'none'
          ? null
          : {
              alias: effective.config.deviceAlias || effective.config.sshHost,
              sshHost: effective.config.sshHost,
              ...(effective.config.sshUser ? { sshUser: effective.config.sshUser } : {}),
              sshPort: effective.config.sshPort,
              remoteVncPort: effective.config.remoteVncPort,
              ...verifiedCommandRoute(
                terminal.status === 'fulfilled' ? terminal.value : null,
                effective.config
              ),
              bindingMode: effective.bindingMode,
              capabilities: [],
              defaultReferenceRule: referenceRule,
            };
      const candidates = [
        ...(hosts.status === 'fulfilled' && Array.isArray(hosts.value)
          ? hosts.value.map((h) => ({ alias: h.alias, host: h.host, user: h.user, port: h.port }))
          : []),
        ...(registry.status === 'fulfilled' && Array.isArray(registry.value?.connections)
          ? registry.value.connections.map((h) => ({
              alias: h.name || h.host,
              host: h.host,
              user: h.username,
              port: h.port,
            }))
          : []),
      ];
      const seen = new Set<string>();
      const auxiliarySshDevices = candidates.filter((h) => {
        const key = h.host.toLowerCase();
        if (
          !key ||
          key === assigned?.sshHost.toLowerCase() ||
          h.alias.toLowerCase() === assigned?.alias.toLowerCase() ||
          seen.has(key)
        )
          return false;
        seen.add(key);
        return true;
      });
      profileSnapshots.set(profile, { assignedScreenDevice: assigned, auxiliarySshDevices });
      timer = window.setTimeout(refresh, REFRESH_INTERVAL);
    };
    void refresh();
    const changed = () => {
      profileSnapshots.clear();
      retryDelay = REFRESH_INTERVAL;
      void refresh();
    };
    const botChanged = (event: Event) => {
      if ((event as CustomEvent<string>).detail === (profile ?? 'default')) changed();
    };
    const offProfiles = runtime?.onProfilesChanged?.(changed);
    window.addEventListener(DEFAULT_COMPANION_CHANGED_EVENT, changed);
    window.addEventListener(BOT_COMPANION_CHANGED_EVENT, botChanged);
    return () => {
      generation++;
      window.clearTimeout(timer);
      profileSnapshots.delete(profile);
      offProfiles?.();
      window.removeEventListener(DEFAULT_COMPANION_CHANGED_EVENT, changed);
      window.removeEventListener(BOT_COMPANION_CHANGED_EVENT, botChanged);
    };
  }, [profile]);
  return snapshots;
}
