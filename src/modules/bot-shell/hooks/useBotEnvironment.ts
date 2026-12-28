import { useCallback, useLayoutEffect, useMemo, useState } from 'react';
import {
  validSshHost,
  validSshUser,
  type CompanionHost,
  type CompanionHostWithStatus,
  type CompanionScreenOptions,
} from '../../../../electron/shared/companion-screen';
import { isSshIdentityPath } from '../../../../electron/shared/ssh-identity-path';

type OriaCoreApi = NonNullable<typeof window.electronAPI>['oriaCoreRuntime'];
type SshApi = NonNullable<NonNullable<typeof window.electronAPI>['ssh']>;
type TerminalState = Awaited<ReturnType<OriaCoreApi['getTerminalBackends']>>;
type WorkspaceValues = Awaited<ReturnType<OriaCoreApi['getWorkspaceConfig']>>['values'];
type RegistryHost = Awaited<ReturnType<SshApi['list']>>['connections'][number];
type Route = 'local' | 'ssh';

export interface BotSshConfigInput {
  deviceAlias?: string;
  sshHost: string;
  sshUser: string;
  sshPort: number;
  sshKey: string;
  remoteVncPort: number;
}

function matchesTerminalTarget(
  target: TerminalState['backends'][number]['sshTarget'],
  config: Pick<BotSshConfigInput, 'sshHost' | 'sshUser' | 'sshPort'>
) {
  return Boolean(
    target &&
    target.host.toLowerCase() === config.sshHost.toLowerCase() &&
    target.user === (config.sshUser || '') &&
    target.port === config.sshPort
  );
}

export function verifiedCommandRoute(
  terminal: TerminalState | null | undefined,
  config: Pick<BotSshConfigInput, 'sshHost' | 'sshUser' | 'sshPort'>
) {
  const row = terminal?.backends?.find((entry) => entry.name === terminal.active);
  const matches =
    terminal?.active === 'ssh' &&
    row?.status === 'ready' &&
    matchesTerminalTarget(row.sshTarget, config);
  return {
    terminalRoutedToSsh: matches,
    commandTarget: matches
      ? row?.detail || config.sshHost
      : terminal?.active === 'ssh'
        ? 'unverified or different SSH target'
        : row?.status === 'ready'
          ? terminal?.active
          : 'unverified',
  };
}

export function companionScreenOptions(config: {
  [Field in keyof BotSshConfigInput]?: BotSshConfigInput[Field] | null;
}): CompanionScreenOptions {
  return {
    host: config.sshHost?.trim() ?? '',
    user: config.sshUser?.trim() || undefined,
    port: config.sshPort ?? undefined,
    keyPath: config.sshKey?.trim() || undefined,
    remoteVncPort: config.remoteVncPort ?? undefined,
  };
}

export interface HostChoice extends Omit<BotSshConfigInput, 'remoteVncPort'> {
  remoteVncPort?: number;
  label: string;
  host: string;
  resolvedAddress?: string;
  reachable: 'online' | 'offline' | 'unknown';
}

export function findCompanionHost(config: BotSshConfigInput, choices: HostChoice[] | null) {
  return choices?.find((choice) => matchesCompanionHost(config, choice));
}

export function matchesCompanionHost(config: BotSshConfigInput, choice: HostChoice) {
  const host = config.sshHost.toLowerCase();
  return (
    (choice.sshHost.toLowerCase() === host || choice.deviceAlias?.toLowerCase() === host) &&
    (!config.sshUser || choice.sshUser === config.sshUser) &&
    choice.sshPort === config.sshPort &&
    (choice.remoteVncPort === undefined || choice.remoteVncPort === config.remoteVncPort)
  );
}

function registryHost(row: RegistryHost): CompanionHost {
  return {
    alias: row.host,
    host: row.host,
    user: row.username,
    port: row.port,
    keyPath: row.keyPath ?? '',
  };
}

function identity({ alias, user, port, keyPath }: CompanionHost) {
  return JSON.stringify([alias, user, port, keyPath]);
}

type EnvironmentError =
  | 'runtimeUnavailable'
  | 'configUnavailable'
  | 'hostRequired'
  | 'hostInvalid'
  | 'userInvalid'
  | 'portInvalid'
  | 'keyPathInvalid'
  | 'saveFailed'
  | 'savedButNotSelected'
  | 'selectFailed'
  | 'removeFailed'
  | 'localButNotRemoved';

export const DEFAULT_CONFIG: BotSshConfigInput = {
  deviceAlias: '',
  sshHost: '',
  sshUser: '',
  sshPort: 22,
  sshKey: '',
  remoteVncPort: 5900,
};

const DETACHED_PROFILES_KEY = 'oria.bot-companion-detached.v1';
export const DEFAULT_COMPANION_CHANGED_EVENT = 'oria:default-companion-changed';
export const BOT_COMPANION_CHANGED_EVENT = 'oria:bot-companion-changed';

export function isDefaultBotProfile(profile: string | null | undefined): boolean {
  return (profile?.toLowerCase() ?? 'default') === 'default';
}

let detachedFallback: Set<string> | undefined;

function readDetachedProfiles(): Set<string> {
  if (detachedFallback) return detachedFallback;
  try {
    const stored: unknown = JSON.parse(window.localStorage.getItem(DETACHED_PROFILES_KEY) ?? '[]');
    return new Set(
      Array.isArray(stored)
        ? stored.filter((value): value is string => typeof value === 'string')
        : []
    );
  } catch {
    return new Set();
  }
}

export function isBotCompanionDetached(profile: string | null | undefined): boolean {
  return (
    !!profile && !isDefaultBotProfile(profile) && readDetachedProfiles().has(profile.toLowerCase())
  );
}

export function setBotCompanionDetached(
  profile: string | null | undefined,
  detached: boolean
): void {
  if (!profile || isDefaultBotProfile(profile)) return;
  const profiles = readDetachedProfiles();
  if (detached) profiles.add(profile.toLowerCase());
  else profiles.delete(profile.toLowerCase());
  try {
    window.localStorage.setItem(DETACHED_PROFILES_KEY, JSON.stringify([...profiles]));
    detachedFallback = undefined;
  } catch {
    detachedFallback = profiles;
  }
}

type BindingMode = 'default' | 'inherited' | 'override' | 'none';

export function resolveEffectiveCompanionConfig(
  profile: string | null,
  ownConfig: BotSshConfigInput | undefined,
  defaultConfig: BotSshConfigInput
): { config: BotSshConfigInput; bindingMode: BindingMode; detached: boolean } {
  if (!ownConfig) return { config: DEFAULT_CONFIG, bindingMode: 'none', detached: false };
  if (isDefaultBotProfile(profile)) {
    return {
      config: ownConfig,
      bindingMode: ownConfig.sshHost ? 'default' : 'none',
      detached: false,
    };
  }
  if (ownConfig.sshHost) return { config: ownConfig, bindingMode: 'override', detached: false };
  const detached = isBotCompanionDetached(profile);
  if (!detached && defaultConfig.sshHost) {
    return { config: defaultConfig, bindingMode: 'inherited', detached: false };
  }
  return { config: DEFAULT_CONFIG, bindingMode: 'none', detached };
}

function readSshConfig(values: WorkspaceValues): BotSshConfigInput {
  return {
    deviceAlias: values.deviceAlias?.trim() ?? '',
    sshHost: values.sshHost?.trim() ?? '',
    sshUser: values.sshUser?.trim() ?? '',
    sshPort: values.sshPort ?? DEFAULT_CONFIG.sshPort,
    sshKey: values.sshKey && isSshIdentityPath(values.sshKey) ? values.sshKey : '',
    remoteVncPort: values.remoteVncPort ?? DEFAULT_CONFIG.remoteVncPort,
  };
}

type WorkspaceConfig = Awaited<ReturnType<OriaCoreApi['getWorkspaceConfig']>>;
type ConfigCache = {
  bindings: Map<string | null, BotSshConfigInput>;
  reads: Map<string | null, Promise<WorkspaceConfig | undefined>>;
};
const configCaches = new WeakMap<OriaCoreApi, ConfigCache>();
const companionConfigCacheKey = (profile: string | null) =>
  isDefaultBotProfile(profile) ? null : profile;

function configCache(api: OriaCoreApi) {
  let cache = configCaches.get(api);
  if (!cache) {
    cache = { bindings: new Map(), reads: new Map() };
    configCaches.set(api, cache);
  }
  return cache;
}

export function getCachedCompanionConfig(profile: string | null): BotSshConfigInput | undefined {
  const api = window.electronAPI?.oriaCoreRuntime;
  return api && configCaches.get(api)?.bindings.get(companionConfigCacheKey(profile));
}

export function invalidateCompanionConfigCache(profile?: string | null) {
  const api = window.electronAPI?.oriaCoreRuntime;
  const cache = api && configCaches.get(api);
  if (!cache) return;
  if (profile === undefined) {
    cache.bindings.clear();
    cache.reads.clear();
  } else {
    cache.bindings.delete(companionConfigCacheKey(profile));
    cache.reads.delete(companionConfigCacheKey(profile));
  }
}

function readWorkspaceBinding(api: OriaCoreApi, profile: string | null) {
  const cache = configCache(api);
  const key = companionConfigCacheKey(profile);
  const pending = cache.reads.get(key);
  if (pending) return pending;
  const read = Promise.resolve()
    .then(() => api.getWorkspaceConfig?.({ profile: key }))
    .then((result) => {
      if (cache.reads.get(key) !== read) return undefined;
      if (
        !result ||
        result.profile === undefined ||
        companionConfigCacheKey(result.profile) !== key ||
        !result.values
      ) {
        cache.bindings.delete(key);
        return undefined;
      }
      cache.bindings.set(key, readSshConfig(result.values));
      return result;
    })
    .catch((error: unknown) => {
      const message = error instanceof Error ? error.message : '';
      const denied =
        /\b(?:401|403|404)\b|unauthori[sz]ed|forbidden|access (?:denied|required)|permission denied|profile.*(?:not found|does not exist)/i.test(
          message
        );
      const transient =
        /\b(?:ETIMEDOUT|ECONNRESET|ECONNREFUSED|EPIPE|EHOSTUNREACH|ENETUNREACH|EAI_AGAIN|502|503|504)\b|timed? ?out|temporary IPC failure|temporarily unavailable|network error/i.test(
          message
        );
      if (cache.reads.get(key) === read && (denied || !transient)) cache.bindings.delete(key);
      return undefined;
    })
    .finally(() => {
      if (cache.reads.get(key) === read) cache.reads.delete(key);
    });
  cache.reads.set(key, read);
  return read;
}

export async function readCompanionConfig(
  oriaCore: OriaCoreApi | undefined,
  profile: string | null
) {
  const result = oriaCore && (await readWorkspaceBinding(oriaCore, profile));
  return result && readSshConfig(result.values);
}

export async function preloadDefaultCompanionConfig() {
  // A mounted device consumer may already have filled this renderer's cache.
  // Explicit reads still revalidate the binding before a foreground action.
  if (typeof window === 'undefined' || getCachedCompanionConfig(null)) return;
  await readCompanionConfig(window.electronAPI?.oriaCoreRuntime, null);
}

function matchesCompanionConfig(input: BotSshConfigInput, config: BotSshConfigInput) {
  return (
    input.sshHost.toLowerCase() === config.sshHost.toLowerCase() &&
    input.sshUser === config.sshUser &&
    input.sshPort === config.sshPort &&
    input.sshKey === config.sshKey &&
    input.remoteVncPort === config.remoteVncPort &&
    (input.deviceAlias ?? '') === (config.deviceAlias ?? '')
  );
}

// A drawer reopened for the same profile must read after its pending write.
const pendingWrites = new Map<string, Promise<boolean>>();

interface EnvironmentState {
  terminal: TerminalState | null;
  ownConfig: BotSshConfigInput;
  defaultConfig: BotSshConfigInput;
  workspaceCwd: string;
  loading: boolean;
  saving: boolean;
  configLoaded: boolean;
  readError: EnvironmentError | null;
  actionError: EnvironmentError | null;
  feedback: 'saved' | 'routed' | 'removed' | null;
}

type EnvironmentSnapshot = Pick<
  EnvironmentState,
  'terminal' | 'ownConfig' | 'defaultConfig' | 'workspaceCwd' | 'configLoaded' | 'readError'
>;

export type TerminalSelectionResult =
  'ready' | 'needs_setup' | 'unavailable' | 'unverified' | 'changed' | 'different' | 'failed';

function checkTerminal(
  snapshot: EnvironmentSnapshot | undefined,
  route: Route,
  expected: BotSshConfigInput,
  afterSelection: boolean
): TerminalSelectionResult {
  if (route === 'ssh') {
    if (!snapshot?.configLoaded) return 'unverified';
    if (!matchesCompanionConfig(snapshot.ownConfig, expected)) return 'changed';
  }
  const terminal = snapshot?.terminal;
  if (!terminal) return 'unverified';
  const row = terminal.backends.find((backend) => backend.name === route);
  if (afterSelection && terminal.active !== route) return 'different';
  if (!row || row.status === 'unavailable') return 'unavailable';
  if (row.status === 'needs_setup') {
    // Core intentionally leaves an inactive SSH target unprobed. Only a
    // confirmed, explicitly bound profile may activate it for a real check.
    if (
      !afterSelection &&
      route === 'ssh' &&
      terminal.active !== 'ssh' &&
      !row.active &&
      !row.sshTarget &&
      validSshHost(expected.sshHost) &&
      validSshUser(expected.sshUser) &&
      validPort(expected.sshPort)
    )
      return 'ready';
    return 'needs_setup';
  }
  if (row.status !== 'ready') return 'unverified';
  if (route === 'ssh' && !matchesTerminalTarget(row.sshTarget, expected)) return 'changed';
  return 'ready';
}
const environmentSnapshots = new WeakMap<OriaCoreApi, Map<string | null, EnvironmentSnapshot>>();

// Another surface (Settings "Use for a Bot") can rebind a Bot's host; drop stale caches.
// A dedicated event keeps this out of the hook's own write/read ordering.
if (typeof window !== 'undefined') {
  window.addEventListener('oria:bot-companion-rebound', (event) => {
    const detail = (event as CustomEvent<string | null>).detail;
    const api = window.electronAPI?.oriaCoreRuntime;
    if (!api) return;
    invalidateCompanionConfigCache(detail);
    if (detail === null) environmentSnapshots.get(api)?.clear();
    else environmentSnapshots.get(api)?.delete(detail);
  });
}

const INITIAL: EnvironmentState = {
  terminal: null,
  ownConfig: DEFAULT_CONFIG,
  defaultConfig: DEFAULT_CONFIG,
  workspaceCwd: '',
  loading: true,
  saving: false,
  configLoaded: false,
  readError: null,
  actionError: null,
  feedback: null,
};

const validPort = (port: number) => Number.isInteger(port) && port >= 1 && port <= 65535;

type EnvironmentMutation = {
  patch?: BotSshConfigInput;
  route?: Route;
  removing?: boolean;
  detached?: boolean;
  shared?: { patch: BotSshConfigInput; routing: boolean | null };
  expectedSsh?: BotSshConfigInput;
};

export function useBotEnvironment(profile: string | null, enabled = true) {
  const api = typeof window === 'undefined' ? undefined : window.electronAPI;
  const oriaCore = api?.oriaCoreRuntime;
  const isDefaultProfile = isDefaultBotProfile(profile);
  const profileKey = profile === null || isDefaultProfile ? 'default' : profile;
  const scope = useMemo(() => {
    const cached = oriaCore && environmentSnapshots.get(oriaCore)?.get(profile);
    const cachedOwn = getCachedCompanionConfig(profile);
    const cachedDefault = getCachedCompanionConfig(null);
    const ownConfig = cachedOwn ?? DEFAULT_CONFIG;
    const defaultConfig = isDefaultProfile ? ownConfig : (cachedDefault ?? DEFAULT_CONFIG);
    return {
      enabled,
      live: false,
      read: 0,
      state: {
        ...INITIAL,
        ...cached,
        ownConfig,
        defaultConfig,
        configLoaded: Boolean(cachedOwn),
        loading: !cachedOwn,
      },
    };
  }, [oriaCore, profile, enabled, isDefaultProfile]);
  const [snapshot, setSnapshot] = useState(() => ({ scope, state: scope.state }));
  const state = snapshot.scope === scope ? snapshot.state : scope.state;
  const isCurrent = useCallback(() => scope.live, [scope]);
  const update = useCallback(
    (patch: Partial<EnvironmentState>) => {
      if (!scope.live) return;
      scope.state = { ...scope.state, ...patch };
      setSnapshot({ scope, state: scope.state });
    },
    [scope]
  );

  const read = useCallback(
    async (expectedSsh?: BotSshConfigInput) => {
      if (!scope.live) return;
      const request = ++scope.read;
      if (!oriaCore) {
        update({ ...INITIAL, loading: false, readError: 'runtimeUnavailable' });
        return;
      }
      update({ loading: true });
      const pending = pendingWrites.get(profileKey);
      if (pending) {
        await pending;
        if (!scope.live || request !== scope.read) return;
      }
      const binding = readWorkspaceBinding(oriaCore, profile);
      const inventoryRequest = async () => {
        // Listing an active SSH backend contacts the host. Recheck its profile
        // binding before probing, including immediately after the selection PUT.
        if (expectedSsh) {
          const current = await binding;
          if (!current || !matchesCompanionConfig(readSshConfig(current.values), expectedSsh))
            return null;
        }
        if (!scope.live || request !== scope.read) return null;
        return oriaCore.getTerminalBackends?.({ profile });
      };
      const [terminal, workspace, shared] = await Promise.allSettled([
        inventoryRequest(),
        binding,
        isDefaultProfile
          ? undefined
          : Promise.resolve().then(() => readCompanionConfig(oriaCore, null)),
      ]);
      if (!scope.live || request !== scope.read) return;

      const inventory = terminal.status === 'fulfilled' ? terminal.value : null;
      const backends = Array.isArray(inventory?.backends) ? inventory : null;
      const result = workspace.status === 'fulfilled' ? workspace.value : undefined;
      const values = result?.values;
      const sharedConfig = shared.status === 'fulfilled' ? shared.value : undefined;
      const previous = scope.state;
      const ownConfig = values
        ? readSshConfig(values)
        : (getCachedCompanionConfig(profile) ?? DEFAULT_CONFIG);
      const next: EnvironmentSnapshot = {
        terminal: backends,
        ownConfig,
        defaultConfig: isDefaultProfile
          ? ownConfig
          : (sharedConfig ?? getCachedCompanionConfig(null) ?? DEFAULT_CONFIG),
        workspaceCwd: values ? (values.terminalCwd ?? '') : previous.workspaceCwd,
        configLoaded: Boolean(values),
        readError: !backends ? 'runtimeUnavailable' : values ? null : 'configUnavailable',
      };
      if (next.terminal || next.configLoaded) {
        let snapshots = environmentSnapshots.get(oriaCore);
        if (!snapshots) environmentSnapshots.set(oriaCore, (snapshots = new Map()));
        snapshots.set(profile, next);
      }
      update({ ...next, loading: false });
      return next;
    },
    [oriaCore, isDefaultProfile, profile, profileKey, scope, update]
  );

  useLayoutEffect(() => {
    if (!scope.enabled) return;
    scope.live = true;
    void read();
    const reread = () => {
      if (!scope.state.saving) void read();
    };
    const onBotChanged = (event: Event) => {
      if ((event as CustomEvent<string>).detail === profileKey) reread();
    };
    window.addEventListener(DEFAULT_COMPANION_CHANGED_EVENT, reread);
    window.addEventListener(BOT_COMPANION_CHANGED_EVENT, onBotChanged);
    return () => {
      scope.live = false;
      scope.read++;
      window.removeEventListener(DEFAULT_COMPANION_CHANGED_EVENT, reread);
      window.removeEventListener(BOT_COMPANION_CHANGED_EVENT, onBotChanged);
    };
  }, [scope, profileKey, read]);

  // Discovery is optional. A slow or unavailable host list must never block manual setup.
  const discoverHosts = useCallback(async () => {
    // The desktop result includes saved connections and filters interactive SSH
    // aliases. Use the registry for display names, or as a legacy-only source.
    async function candidates(): Promise<
      (CompanionHost & Partial<Pick<CompanionHostWithStatus, 'reachable'>>)[] | undefined
    > {
      try {
        const probed = await api?.sandbox?.companionProbeHosts?.();
        if (Array.isArray(probed)) return probed;
      } catch {
        /* Older preloads may expose a channel the main process does not handle. */
      }
      const known = await api?.sandbox?.companionHosts?.();
      return Array.isArray(known) ? known : undefined;
    }
    const [hosts, connections] = await Promise.allSettled([
      candidates(),
      Promise.resolve().then(() => api?.ssh?.list?.()),
    ]);
    const registry =
      connections.status === 'fulfilled' && Array.isArray(connections.value?.connections)
        ? connections.value.connections
        : [];
    const names = new Map(registry.map((row) => [identity(registryHost(row)), row.name]));
    const legacyOnly = !api?.sandbox?.companionProbeHosts && !api?.sandbox?.companionHosts;
    const discovered =
      (hosts.status === 'fulfilled' && hosts.value) ||
      (legacyOnly ? registry.map(registryHost) : []);
    const choices: HostChoice[] = discovered.map((host) => ({
      label: names.get(identity(host)) || host.alias,
      host: host.host,
      ...('resolvedAddress' in host && typeof host.resolvedAddress === 'string'
        ? { resolvedAddress: host.resolvedAddress }
        : {}),
      // A discovered IP is the reachable destination; a config alias must still
      // go through OpenSSH so its proxy, identity and other directives apply.
      sshHost:
        host.source !== 'ssh-config' &&
        (host.host.includes(':') || /^(?:\d{1,3}\.){3}\d{1,3}$/.test(host.host))
          ? host.host
          : host.alias,
      deviceAlias: host.alias,
      remoteVncPort: host.remoteVncPort,
      sshUser: host.user,
      sshPort: host.port,
      sshKey: isSshIdentityPath(host.keyPath) ? host.keyPath : '',
      reachable:
        'reachable' in host && (host.reachable === 'online' || host.reachable === 'offline')
          ? host.reachable
          : 'unknown',
    }));
    return choices;
  }, [api]);

  const canConfigure = Boolean(state.configLoaded && oriaCore?.saveWorkspaceConfig);
  const canRoute = (route: Route) =>
    Boolean(
      oriaCore?.selectTerminalBackend && state.terminal?.backends.some((b) => b.name === route)
    );

  const { ownConfig, ...environment } = state;
  const effective = resolveEffectiveCompanionConfig(
    profile,
    state.configLoaded ? ownConfig : getCachedCompanionConfig(profile),
    state.defaultConfig
  );
  // A warmed own binding can still be waiting for its inherited default.
  const bindingPending =
    state.loading &&
    !effective.config.sshHost &&
    (!state.configLoaded ||
      (!isDefaultProfile && !effective.detached && !getCachedCompanionConfig(null)));

  async function mutate({
    patch,
    route,
    removing = false,
    detached,
    shared,
    expectedSsh,
  }: EnvironmentMutation) {
    if (
      !scope.live ||
      scope.state.saving ||
      scope.state.loading ||
      pendingWrites.has(profileKey) ||
      (shared && pendingWrites.has('default'))
    )
      return false;
    update({ actionError: null, feedback: null });
    if ((patch || shared) && !canConfigure) {
      update({ actionError: 'configUnavailable' });
      return false;
    }
    if ((route && !canRoute(route)) || (shared?.routing && !oriaCore?.selectTerminalBackend)) {
      update({ actionError: 'runtimeUnavailable' });
      return false;
    }

    let sharedChanged = false;
    let ownChanged = false;
    async function write() {
      let failure: EnvironmentError = 'selectFailed';
      async function select(target: string | null, backend: Route) {
        const result = await oriaCore?.selectTerminalBackend?.({ profile: target, backend });
        if (!result?.ok || result.backend !== backend) throw new Error();
      }
      async function persist(target: string | null, config: BotSshConfigInput) {
        const result = await oriaCore?.saveWorkspaceConfig?.({ profile: target, patch: config });
        if (!result?.ok) throw new Error();
        invalidateCompanionConfigCache(target);
        const snapshots = oriaCore && environmentSnapshots.get(oriaCore);
        if (isDefaultBotProfile(target)) {
          snapshots?.clear();
          sharedChanged = true;
        } else {
          snapshots?.delete(target);
          ownChanged = true;
        }
      }
      try {
        if (shared) {
          failure = 'saveFailed';
          await persist(null, shared.patch);
        }
        // Never clear the active SSH destination before the local route is confirmed.
        const clearing = patch === DEFAULT_CONFIG;
        if (clearing && route) {
          failure = 'selectFailed';
          await select(profile, route);
        }
        if (patch) {
          failure = clearing ? (route ? 'localButNotRemoved' : 'removeFailed') : 'saveFailed';
          await persist(profile, patch);
        }
        if (detached !== undefined && isBotCompanionDetached(profile) !== detached) {
          setBotCompanionDetached(profile, detached);
          ownChanged = true;
        }
        if (!clearing && route) {
          failure = patch ? 'savedButNotSelected' : 'selectFailed';
          await select(profile, route);
          ownChanged = true;
        }
        if (shared && shared.routing !== null) {
          failure = 'savedButNotSelected';
          const terminal =
            profile === null
              ? state.terminal
              : await oriaCore?.getTerminalBackends?.({ profile: null });
          if (shared.routing && terminal?.active !== 'ssh') await select(null, 'ssh');
          if (!shared.routing && terminal?.active === 'ssh') await select(null, 'local');
        }
        update({
          feedback: removing
            ? 'removed'
            : patch || shared || detached !== undefined
              ? 'saved'
              : 'routed',
        });
        return true;
      } catch {
        update({ actionError: failure });
        return false;
      }
    }

    update({ saving: true });
    const operation = write();
    pendingWrites.set(profileKey, operation);
    if (shared) pendingWrites.set('default', operation);
    try {
      return await operation;
    } finally {
      pendingWrites.delete(profileKey);
      if (shared) pendingWrites.delete('default');
      const result = await read(expectedSsh);
      if (sharedChanged) window.dispatchEvent(new Event(DEFAULT_COMPANION_CHANGED_EVENT));
      else if (ownChanged && (!expectedSsh || result?.terminal))
        window.dispatchEvent(new CustomEvent(BOT_COMPANION_CHANGED_EVENT, { detail: profileKey }));
      update({ saving: false });
    }
  }

  // A persisted backend can still be unconfigured. Verify both the choice
  // shown to the user and the post-write inventory, without changing bindings.
  async function confirmTerminal(route: Route): Promise<TerminalSelectionResult> {
    if (!scope.live || scope.state.saving || scope.state.loading) return 'unverified';
    const expected = effective.config;
    const expectedSsh = route === 'ssh' ? expected : undefined;
    const before = await read(expectedSsh);
    const status = checkTerminal(before, route, expected, false);
    if (status !== 'ready') return status;
    if (!scope.live || before?.terminal?.active !== state.terminal?.active) return 'unverified';
    if (!(await mutate({ route, expectedSsh }))) return 'failed';
    // mutate awaits read() in its finally block, including after a failed PUT.
    if (!scope.live || scope.state.loading) return 'unverified';
    const result = checkTerminal(scope.state, route, expected, true);
    if (
      route === 'ssh' &&
      before?.terminal?.active === 'local' &&
      scope.state.terminal?.active === 'ssh' &&
      (result === 'unavailable' || result === 'needs_setup')
    ) {
      // A failed probe of our own switch should not strand a local Bot on
      // SSH. Never restore over another selection or a changed binding.
      if (
        !(await mutate({ route: 'local' })) ||
        checkTerminal(scope.state, 'local', expected, true) !== 'ready'
      )
        return 'unverified';
    }
    return result;
  }

  function validatedConfig(input: BotSshConfigInput) {
    const sshHost = input.sshHost.trim();
    const sshUser = input.sshUser.trim();
    let error: EnvironmentError | null = null;
    if (!sshHost) error = 'hostRequired';
    else if (!validSshHost(sshHost)) error = 'hostInvalid';
    else if (sshUser && !validSshUser(sshUser)) error = 'userInvalid';
    else if (!validPort(input.sshPort) || !validPort(input.remoteVncPort)) error = 'portInvalid';
    else if (!isSshIdentityPath(input.sshKey)) error = 'keyPathInvalid';
    if (error) {
      update({ actionError: error, feedback: null });
      return null;
    }
    return {
      ...input,
      deviceAlias: input.deviceAlias?.trim(),
      sshHost,
      sshUser,
      sshKey: input.sshKey.trim(),
    };
  }

  async function save(input: BotSshConfigInput, routeTerminal: boolean | null) {
    const patch = validatedConfig(input);
    if (!patch) return false;
    const active = state.terminal?.active;
    if (
      !isDefaultProfile &&
      state.defaultConfig.sshHost &&
      matchesCompanionConfig(patch, state.defaultConfig) &&
      routeTerminal !== true &&
      active !== 'ssh'
    ) {
      return mutate({
        patch: ownConfig.sshHost ? DEFAULT_CONFIG : undefined,
        detached: false,
      });
    }
    let route: Route | undefined;
    if (routeTerminal && active !== 'ssh') route = 'ssh';
    if (routeTerminal === false && active === 'ssh') route = 'local';
    return mutate({ patch, route, detached: isDefaultProfile ? undefined : false });
  }

  async function applyAsDefault(input: BotSshConfigInput, routeTerminal: boolean | null) {
    const sharedPatch = validatedConfig(input);
    if (!sharedPatch) return false;
    const clearOverride = !isDefaultProfile && !!ownConfig.sshHost;
    return mutate({
      shared: { patch: sharedPatch, routing: routeTerminal },
      patch: clearOverride ? DEFAULT_CONFIG : undefined,
      route: clearOverride && state.terminal?.active === 'ssh' ? 'local' : undefined,
      detached: isDefaultProfile ? undefined : false,
    });
  }

  async function followDefault() {
    if (isDefaultProfile || (!ownConfig.sshHost && !effective.detached)) return false;
    const clearOverride = !!ownConfig.sshHost;
    return mutate({
      patch: clearOverride ? DEFAULT_CONFIG : undefined,
      route: clearOverride && state.terminal?.active === 'ssh' ? 'local' : undefined,
      detached: false,
    });
  }

  async function remove() {
    if (effective.bindingMode === 'inherited') return mutate({ detached: true, removing: true });
    if (effective.bindingMode === 'none') return false;
    return mutate({
      patch: DEFAULT_CONFIG,
      route: state.terminal?.active === 'local' ? undefined : 'local',
      removing: true,
      detached: !isDefaultProfile && state.defaultConfig.sshHost ? true : undefined,
    });
  }

  return {
    ...environment,
    ...effective,
    bindingPending,
    isCurrent,
    isDefaultProfile,
    canConfigure,
    canRoute,
    discoverHosts,
    save,
    remove,
    applyAsDefault,
    followDefault,
    confirmTerminal,
    setRouting: (enabled: boolean) => mutate({ route: enabled ? 'ssh' : 'local' }),
    refresh: () => {
      if (scope.state.saving) return;
      update({ actionError: null, feedback: null });
      return read();
    },
    error: state.actionError ?? state.readError,
    clearFeedback: () => update({ actionError: null, feedback: null }),
  };
}
