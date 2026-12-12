import { useCallback, useLayoutEffect, useMemo, useState } from 'react';
import { isCompanionScreenUrl } from '../model/companionScreenUrl';
import {
  companionEndpointKey,
  type CompanionScreenStatus,
  type CompanionScreenOptions,
} from '../../../../electron/shared/companion-screen';

type DesktopStatus = CompanionScreenStatus | { state: 'bridgeUnavailable' | 'checking' };
type Action = 'connect' | 'bootstrap' | 'disconnect';

export { companionEndpointKey };

function checkedStatus(status: CompanionScreenStatus | undefined, endpoint: string): DesktopStatus {
  if (!status) return { state: 'bridgeUnavailable' };
  if (status.state === 'disconnected') return status;
  if (companionEndpointKey(status) !== endpoint) return { state: 'disconnected' };
  if (status.state === 'connected' && !isCompanionScreenUrl(status.wsUrl)) {
    return { host: status.host, state: 'error', message: '' };
  }
  return status;
}

interface ScreenState {
  status: DesktopStatus;
  reachable: 'unknown' | 'online' | 'offline';
  // A different Bot's session looks disconnected in this card but owns the shared tunnel.
  tunnelIdle: boolean;
  action: Action | null;
  failure: { action: Action; message: string } | null;
}

let screenCaches = new WeakMap<object, Map<string, ScreenState>>();

export function clearCompanionScreenCache() {
  screenCaches = new WeakMap();
}

function isNetworkError(message: string) {
  return /\b(?:EHOSTUNREACH|ENETUNREACH|ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN)\b|could not reach the companion host|could not resolve hostname|no route to host|network (?:is unreachable|error)|connection (?:was refused|refused|timed out)/i.test(
    message
  );
}

export function useCompanionScreen(options: CompanionScreenOptions) {
  const { host, port, user, keyPath } = options;
  const endpoint = host ? companionEndpointKey(options) : '';
  const sandbox = window.electronAPI?.sandbox;
  const scope = useMemo(() => {
    let cache = sandbox && screenCaches.get(sandbox);
    if (sandbox && !cache) screenCaches.set(sandbox, (cache = new Map()));
    const cached = cache?.get(endpoint);
    return {
      endpoint,
      cache,
      generation: 0,
      live: false,
      startupProbe: undefined as Promise<ScreenState['reachable']> | undefined,
      // The tunnel may have moved while this endpoint was unmounted.
      state: cached
        ? { ...cached, action: null, tunnelIdle: false }
        : ({
            status: { state: 'checking' },
            reachable: 'unknown',
            tunnelIdle: false,
            action: null,
            failure: null,
          } as ScreenState),
    };
  }, [endpoint, sandbox]);
  const [snapshot, setSnapshot] = useState(() => ({ scope, state: scope.state }));
  const state = snapshot.scope === scope ? snapshot.state : scope.state;
  const update = useCallback(
    (patch: Partial<ScreenState>) => {
      if (!scope.live) return;
      scope.state = {
        ...scope.state,
        ...patch,
        reachable:
          patch.status?.state === 'connected'
            ? 'online'
            : (patch.reachable ?? scope.state.reachable),
      };
      if (scope.endpoint) {
        // A newly mounted viewer must verify live ownership before opening a
        // socket. Retain only presentation state, never the WebSocket capability.
        if (scope.state.status.state === 'connected') {
          scope.cache?.set(scope.endpoint, {
            ...scope.state,
            status: { state: 'checking' },
            tunnelIdle: false,
            action: null,
            failure: null,
          });
        } else if (scope.state.status.state !== 'checking') {
          scope.cache?.set(scope.endpoint, scope.state);
        }
      }
      setSnapshot({ scope, state: scope.state });
    },
    [scope]
  );

  useLayoutEffect(() => {
    scope.live = true;
    if (!host) {
      update({ status: { state: 'disconnected' } });
      return () => {
        scope.live = false;
      };
    }
    let disposed = false;
    let timer: number;
    let retryingStatus = false;
    // Reuse the pending startup probe if React replays this effect.
    scope.startupProbe ??= (async () => {
      try {
        const result = await window.electronAPI?.sandbox?.companionProbeHost?.({
          host,
          port,
          user,
          keyPath,
        });
        return result?.reachable ?? 'unknown';
      } catch {
        return 'unknown';
      }
    })();
    const probeGeneration = scope.generation;
    void scope.startupProbe.then((reachable) => {
      if (
        !disposed &&
        scope.generation === probeGeneration &&
        scope.state.status.state !== 'connected' &&
        reachable !== 'unknown'
      ) {
        update({ reachable });
      }
    });
    async function poll() {
      if (scope.state.action !== 'disconnect') {
        const generation = scope.generation;
        let reported: CompanionScreenStatus | undefined;
        let status: DesktopStatus;
        let tunnelIdle = false;
        try {
          reported = await window.electronAPI?.sandbox?.companionScreenStatus?.();
          status = checkedStatus(reported, scope.endpoint);
          tunnelIdle = reported?.state === 'disconnected';
        } catch (error) {
          if (disposed || generation !== scope.generation) {
            if (!disposed) timer = window.setTimeout(poll, 500);
            return;
          }
          // A failed status IPC does not close an established RFB socket. Recheck
          // once before disposing it. An explicit access denial takes effect now.
          const denied =
            error instanceof Error && /access required|not authorized|denied/i.test(error.message);
          if (!denied && !retryingStatus && scope.state.status.state === 'connected') {
            retryingStatus = true;
            timer = window.setTimeout(poll, 500);
            return;
          }
          status = { host, state: 'error', message: '' };
        }
        retryingStatus = false;
        if (!disposed && generation === scope.generation) {
          const { action, failure } = scope.state;
          const recovered =
            (failure && failure.action !== 'disconnect' && status.state === 'connected') ||
            (failure?.action === 'disconnect' && status.state === 'disconnected');
          if (!action || status.state === 'connecting') {
            update({ status, tunnelIdle, failure: recovered ? null : failure });
          }
        }
      }
      if (!disposed) timer = window.setTimeout(poll, scope.state.action ? 500 : 4000);
    }
    void poll();
    return () => {
      disposed = true;
      scope.live = false;
      scope.generation++;
      window.clearTimeout(timer);
    };
  }, [host, port, user, keyPath, scope, update]);

  async function perform(next: Action, password?: string) {
    const current = scope.state.action;
    if (!options.host || !scope.live || (current && (next !== 'disconnect' || current === next)))
      return;
    const generation = ++scope.generation;
    update({ action: next, failure: null, tunnelIdle: false });
    const sandbox = window.electronAPI?.sandbox;
    let reported: CompanionScreenStatus | undefined;
    let status: DesktopStatus;
    let networkFailure = false;
    try {
      const { vncPassword: _unused, ...endpointOptions } = options;
      reported =
        next === 'disconnect'
          ? await sandbox?.companionScreenDisconnect?.(endpointOptions)
          : next === 'bootstrap'
            ? await sandbox?.bootstrapRemoteVnc?.(endpointOptions)
            : await sandbox?.companionScreenConnect?.({
                ...options,
                ...(password ? { vncPassword: password } : {}),
              });
      status = checkedStatus(reported, scope.endpoint);
    } catch (error) {
      networkFailure = error instanceof Error && isNetworkError(error.message);
      status = { host: options.host, state: 'error', message: '' };
    }
    if (!scope.live || scope.generation !== generation) return;
    const failed =
      status.state === 'error' ||
      (next === 'disconnect' && status.state !== 'disconnected') ||
      (next !== 'disconnect' && status.state === 'disconnected');
    update({
      action: null,
      ...(failed && next === 'disconnect' ? {} : { status }),
      ...(next === 'connect' &&
      (networkFailure || (status.state === 'error' && isNetworkError(status.message)))
        ? { reachable: 'offline' }
        : {}),
      failure: failed
        ? { action: next, message: status.state === 'error' ? status.message : '' }
        : null,
    });
    return status;
  }
  return { ...state, perform };
}
