import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { oriaCoreInvalidationBus } from '../model/oriaCoreInvalidationBus';

import {
  availableOriaCoreProviders,
  isSelectableOriaCoreModelIdentity,
  projectOriaCoreModelCatalog,
  type OriaCoreAdvancedModelSettings,
  type OriaCoreConnectionTestResult,
  type OriaCoreCustomProviderMutation,
  type OriaCoreModelCatalog,
  type OriaCoreModelAuthAttempt,
  type OriaCoreModelAuthStatus,
  type OriaCoreModelProvider,
  type OriaCoreProfileCopyResult,
  type OriaCoreProfileCopyTarget,
  type OriaCoreProviderConnectionTestInput,
  type OriaCoreProviderConnectionTestResult,
  type OriaCoreProviderDeleteImpact,
  type OriaCoreProviderDeleteRequest,
  type OriaCoreProviderTarget,
  type OriaCoreSessionModelRepairRequest,
  type OriaCoreSessionModelRepairResult,
  type OriaCoreSessionModelCapabilityInput,
  type OriaCoreSessionModelCapabilityResult,
  type OriaCoreSetModelInput,
  type OriaCoreSetModelResult,
} from '../model/oriaCoreModelCatalog';

export interface OriaCoreModelCatalogOptions {
  /** Session-scoped reads must wait for the renderer to acquire ownership. */
  sessionOwnershipPending?: boolean;
  profile: string | null;
  sessionId?: string | null;
}

export interface OriaCoreModelMutationState {
  operation: OriaCoreModelMutationOperation | null;
  pending: boolean;
  error: string | null;
  refreshError: string | null;
  authProvider: string | null;
  authAttempt: OriaCoreModelAuthAttempt | null;
  authStatus: OriaCoreModelAuthStatus | null;
}

export type OriaCoreModelMutationOperation =
  | 'setModel'
  | 'setAuxiliaryModel'
  | 'setCapability'
  | 'saveKey'
  | 'disconnectProvider'
  | 'startAuth'
  | 'getAuthStatus'
  | 'completeAuth'
  | 'cancelAuth'
  | 'testProvider'
  | 'testCustomProvider'
  | 'upsertCustomProvider'
  | 'deleteCustomProvider'
  | 'copyProfileModels'
  | 'repairSessionIdentity';

type OriaCoreSessionModelCapabilitySelectionInput =
  OriaCoreSessionModelCapabilityInput extends infer Input
    ? Input extends { profile: string | null }
      ? Omit<Input, 'profile'>
      : never
    : never;

export interface OriaCoreModelCatalogController {
  catalog: OriaCoreModelCatalog | null;
  availableProviders: OriaCoreModelProvider[] | null;
  stale: boolean;
  loading: boolean;
  mutation: OriaCoreModelMutationState;
  error: string | null;
  refresh(options?: { force?: boolean }): Promise<'committed' | 'stale'>;
  loadAvailableProviders(): Promise<void>;
  loadProfileProviders(profile: string | null): Promise<OriaCoreModelProvider[]>;
  loadAdvancedModelSettings(profile?: string | null): Promise<OriaCoreAdvancedModelSettings>;
  setAuxiliaryModel(input: {
    task: string;
    provider: string | null;
    model: string | null;
  }): Promise<void>;
  setModel(input: Omit<OriaCoreSetModelInput, 'profile'>): Promise<OriaCoreSetModelResult>;
  setSessionModelCapability(
    input: OriaCoreSessionModelCapabilitySelectionInput
  ): Promise<OriaCoreSessionModelCapabilityResult>;
  saveModelProviderKey(input: { provider: string; apiKey: string; clear(): void }): Promise<void>;
  disconnectModelProvider(input: Omit<OriaCoreProviderTarget, 'profile'>): Promise<void>;
  startModelProviderAuth(
    input: Omit<OriaCoreProviderTarget, 'profile'>
  ): Promise<OriaCoreModelAuthAttempt>;
  isModelProviderAuthAttemptCurrent(
    input: Omit<OriaCoreProviderTarget, 'profile'> & { attemptId: string }
  ): boolean;
  getModelProviderAuthStatus(
    input: Omit<OriaCoreProviderTarget, 'profile'> & { attemptId: string }
  ): Promise<OriaCoreModelAuthStatus>;
  completeModelProviderAuth(
    input: Omit<OriaCoreProviderTarget, 'profile'> & {
      attemptId: string;
      authorizationCode: string;
    }
  ): Promise<OriaCoreModelAuthStatus>;
  cancelModelProviderAuth(
    input: Omit<OriaCoreProviderTarget, 'profile'> & { attemptId: string }
  ): Promise<void>;
  testModelProvider(
    input: Omit<OriaCoreProviderConnectionTestInput, 'profile'>
  ): Promise<OriaCoreProviderConnectionTestResult>;
  testCustomModelProvider(
    input: Omit<OriaCoreCustomProviderMutation, 'profile'>
  ): Promise<OriaCoreConnectionTestResult>;
  upsertCustomModelProvider(
    input: Omit<OriaCoreCustomProviderMutation, 'profile'>
  ): Promise<OriaCoreModelProvider>;
  preflightDeleteCustomModelProvider(
    input: Omit<OriaCoreProviderTarget, 'profile'>
  ): Promise<OriaCoreProviderDeleteImpact>;
  deleteCustomModelProvider(input: Omit<OriaCoreProviderDeleteRequest, 'profile'>): Promise<void>;
  preflightCopyProfileModels(input: OriaCoreProfileCopyTarget): Promise<OriaCoreProfileCopyResult>;
  copyProfileModels(input: OriaCoreProfileCopyTarget): Promise<OriaCoreProfileCopyResult>;
  repairSessionModelIdentity(
    input: Omit<OriaCoreSessionModelRepairRequest, 'profile'>
  ): Promise<OriaCoreSessionModelRepairResult>;
  cancelMutation(): void;
}

interface ActiveOriaCoreAuthAttempt {
  profile: string | null;
  provider: string;
  attempt: OriaCoreModelAuthAttempt;
  authorityKey: string;
  generation: number;
  statusMutationGeneration: number | null;
}

type LoadingRequestKind = 'refresh' | 'available';

interface LoadingRequest {
  authorityKey: string;
  kind: LoadingRequestKind;
  generation: number;
}

type RefreshOutcome =
  | { status: 'committed'; error: null }
  | { status: 'failed'; error: string }
  | { status: 'superseded'; error: null };

const idleMutation = (): OriaCoreModelMutationState => ({
  operation: null,
  pending: false,
  error: null,
  refreshError: null,
  authProvider: null,
  authAttempt: null,
  authStatus: null,
});

function message(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

function modelAuthorityKey(profile: string | null, sessionId: string | null | undefined): string {
  return JSON.stringify([profile, sessionId ?? null]);
}

// The model center and composer mount in the same commit. Share only that
// turn's automatic read. A later refresh must never join a pre-mutation read,
// even if the old IPC is still pending on the same renderer bridge.
const mountingCatalogs = new WeakMap<
  ElectronAPI['oriaCore'],
  Map<string, Promise<OriaCoreModelCatalog>>
>();

function readMountCatalog(
  api: ElectronAPI['oriaCore'],
  key: string,
  load: () => Promise<OriaCoreModelCatalog>
) {
  let reads = mountingCatalogs.get(api);
  if (!reads) {
    reads = new Map();
    mountingCatalogs.set(api, reads);
    queueMicrotask(() => mountingCatalogs.delete(api));
  }
  const pending = reads.get(key);
  if (pending) return pending;
  const request = load();
  reads.set(key, request);
  return request;
}

function isCanonicalOutboundProvider(provider: string): boolean {
  return provider.trim().length > 0 && !/^openai-compatible-\d+$/u.test(provider);
}

function excludeConfiguredProviders(
  providers: OriaCoreModelProvider[],
  catalog: OriaCoreModelCatalog | null
): OriaCoreModelProvider[] {
  if (!catalog) return providers;
  const configured = new Set(
    catalog.providers.filter((provider) => provider.configured).map((provider) => provider.slug)
  );
  return providers.filter((provider) => !configured.has(provider.slug));
}

export function useOriaCoreModelCatalog(
  options: OriaCoreModelCatalogOptions
): OriaCoreModelCatalogController {
  const sessionId = options.sessionId ?? null;
  const waitingForOwner = sessionId !== null && options.sessionOwnershipPending === true;
  const authorityKey = modelAuthorityKey(options.profile, sessionId);
  const [catalog, setCatalog] = useState<OriaCoreModelCatalog | null>(null);
  const [availableProviders, setAvailableProviders] = useState<OriaCoreModelProvider[] | null>(
    null
  );
  const [stale, setStale] = useState(false);
  const [loading, setLoading] = useState(false);
  const [mutation, setMutation] = useState<OriaCoreModelMutationState>(idleMutation);
  const [error, setError] = useState<string | null>(null);
  const errorRef = useRef<string | null>(null);
  const mountedRef = useRef(true);
  const currentAuthorityKeyRef = useRef(authorityKey);
  const previousAuthorityKeyRef = useRef(authorityKey);
  const previousProfileRef = useRef(options.profile);
  const catalogRef = useRef<OriaCoreModelCatalog | null>(null);
  const availableProvidersRef = useRef<OriaCoreModelProvider[] | null>(null);
  const staleRef = useRef(false);
  const mutationRef = useRef(mutation);
  const refreshGenerationRef = useRef(0);
  const availableGenerationRef = useRef(0);
  const mutationGenerationRef = useRef(0);
  const authGenerationRef = useRef(0);
  const activeAuthRef = useRef<ActiveOriaCoreAuthAttempt | null>(null);
  const authExpiryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const secretClearRef = useRef<{ generation: number; clear: () => void } | null>(null);
  const loadingRequestsRef = useRef(new Map<string, LoadingRequest>());
  const readyRefreshRef = useRef<{ authorityKey: string } | null>(null);
  currentAuthorityKeyRef.current = authorityKey;

  const publishError = useCallback((next: string | null) => {
    errorRef.current = next;
    setError(next);
  }, []);

  const publishMutation = useCallback((next: OriaCoreModelMutationState) => {
    mutationRef.current = next;
    if (mountedRef.current) setMutation(next);
  }, []);

  const patchMutation = useCallback(
    (patch: Partial<OriaCoreModelMutationState>) => {
      publishMutation({ ...mutationRef.current, ...patch });
    },
    [publishMutation]
  );

  const publishLoading = useCallback(() => {
    if (!mountedRef.current) return;
    const currentKey = currentAuthorityKeyRef.current;
    setLoading(
      [...loadingRequestsRef.current.values()].some(
        (request) =>
          request.authorityKey === currentKey &&
          (request.kind === 'refresh'
            ? request.generation === refreshGenerationRef.current
            : request.generation === availableGenerationRef.current)
      )
    );
  }, []);

  const beginLoading = useCallback(
    (kind: LoadingRequestKind, generation: number, expectedAuthorityKey: string) => {
      for (const [key, request] of loadingRequestsRef.current) {
        if (request.kind === kind) loadingRequestsRef.current.delete(key);
      }
      loadingRequestsRef.current.set(`${kind}:${generation}`, {
        authorityKey: expectedAuthorityKey,
        kind,
        generation,
      });
      publishLoading();
    },
    [publishLoading]
  );

  const finishLoading = useCallback(
    (kind: LoadingRequestKind, generation: number) => {
      loadingRequestsRef.current.delete(`${kind}:${generation}`);
      publishLoading();
    },
    [publishLoading]
  );

  const clearPendingSecret = useCallback((generation?: number) => {
    const pending = secretClearRef.current;
    if (!pending || (generation !== undefined && pending.generation !== generation)) return;
    secretClearRef.current = null;
    try {
      pending.clear();
    } catch {
      // The caller owns the uncontrolled input. Cleanup remains best-effort.
    }
  }, []);

  const clearAuthTimer = useCallback(() => {
    if (authExpiryTimerRef.current !== null) clearTimeout(authExpiryTimerRef.current);
    authExpiryTimerRef.current = null;
  }, []);

  const cancelActiveAuth = useCallback(
    (status: 'cancelled' | 'expired' | null, sendCancel: boolean) => {
      const active = activeAuthRef.current;
      authGenerationRef.current += 1;
      activeAuthRef.current = null;
      clearAuthTimer();
      if (mountedRef.current) {
        patchMutation({
          authProvider: null,
          authAttempt: null,
          authStatus: status && active ? { attemptId: active.attempt.attemptId, status } : null,
        });
      }
      if (active && sendCancel) {
        void window.electronAPI.oriaCore
          .cancelModelProviderAuth({
            profile: active.profile,
            provider: active.provider,
            attemptId: active.attempt.attemptId,
          })
          .catch(() => undefined);
      }
      return active;
    },
    [clearAuthTimer, patchMutation]
  );

  const requireFreshCatalog = useCallback(() => {
    if (!catalogRef.current || staleRef.current) {
      throw new Error('A fresh catalog from Oria Core is required for this operation');
    }
    return catalogRef.current;
  }, []);

  const requireConfiguredProvider = useCallback(
    (provider: string) => {
      if (!isCanonicalOutboundProvider(provider)) {
        throw new Error('A canonical Oria Core provider identity is required');
      }
      const currentCatalog = requireFreshCatalog();
      if (!currentCatalog.providers.some((row) => row.slug === provider && row.configured)) {
        throw new Error('A configured provider from the fresh Oria Core model catalog is required');
      }
      return currentCatalog;
    },
    [requireFreshCatalog]
  );

  const requireKnownProvider = useCallback(
    (provider: string) => {
      const currentCatalog = requireFreshCatalog();
      if (
        !isCanonicalOutboundProvider(provider) ||
        ![
          ...currentCatalog.providers.filter((row) => row.configured),
          ...(availableProvidersRef.current ?? []),
        ].some((row) => row.slug === provider)
      ) {
        throw new Error('A provider from the exact Oria Core catalog is required');
      }
    },
    [requireFreshCatalog]
  );

  const refreshInternal = useCallback(
    async (
      force: boolean,
      stillOwnsRequest: () => boolean = () => true,
      mounting = false
    ): Promise<RefreshOutcome> => {
      const generation = ++refreshGenerationRef.current;
      if (waitingForOwner) return { status: 'superseded', error: null };
      const expectedAuthorityKey = authorityKey;
      const expectedProfile = options.profile;
      const silentRevalidate = !force && catalogRef.current !== null;
      if (!silentRevalidate) {
        beginLoading('refresh', generation, expectedAuthorityKey);
      }
      try {
        const api = window.electronAPI.oriaCore;
        const load = async () => {
          const raw = await api.listModelOptions({
            profile: expectedProfile,
            explicitOnly: true,
            ...(sessionId !== null ? { sessionId } : {}),
            ...(force ? { refresh: true } : {}),
          });
          if (raw.profile !== expectedProfile) {
            throw new Error('Oria Core returned a model catalog for a mismatched Profile');
          }
          return projectOriaCoreModelCatalog(raw);
        };
        const projected = await (mounting
          ? readMountCatalog(api, expectedAuthorityKey, load)
          : load());
        if (
          !mountedRef.current ||
          refreshGenerationRef.current !== generation ||
          currentAuthorityKeyRef.current !== expectedAuthorityKey ||
          !stillOwnsRequest()
        ) {
          return { status: 'superseded', error: null };
        }
        catalogRef.current = projected;
        const nextAvailableProviders =
          availableProvidersRef.current === null
            ? null
            : excludeConfiguredProviders(availableProvidersRef.current, projected);
        availableProvidersRef.current = nextAvailableProviders;
        staleRef.current = false;
        setCatalog(projected);
        setAvailableProviders(nextAvailableProviders);
        setStale(false);
        publishError(null);
        return { status: 'committed', error: null };
      } catch (cause) {
        const refreshError = message(cause);
        if (
          !mountedRef.current ||
          refreshGenerationRef.current !== generation ||
          currentAuthorityKeyRef.current !== expectedAuthorityKey ||
          !stillOwnsRequest()
        ) {
          return { status: 'superseded', error: null };
        }
        const hasSnapshot = catalogRef.current !== null;
        staleRef.current = hasSnapshot;
        setStale(hasSnapshot);
        publishError(refreshError);
        return { status: 'failed', error: refreshError };
      } finally {
        finishLoading('refresh', generation);
      }
    },
    [
      authorityKey,
      beginLoading,
      finishLoading,
      options.profile,
      publishError,
      sessionId,
      waitingForOwner,
    ]
  );

  const refresh = useCallback(
    async (refreshOptions?: { force?: boolean }) => {
      const outcome = await refreshInternal(refreshOptions?.force === true);
      return outcome.status === 'committed' ? 'committed' : 'stale';
    },
    [refreshInternal]
  );

  const loadAvailableProviders = useCallback(async () => {
    const generation = ++availableGenerationRef.current;
    const expectedAuthorityKey = authorityKey;
    const expectedProfile = null;
    beginLoading('available', generation, expectedAuthorityKey);
    try {
      const raw = await window.electronAPI.oriaCore.listModelOptions({
        profile: expectedProfile,
        includeUnconfigured: true,
      });
      if (raw.profile !== expectedProfile) {
        throw new Error('Oria Core returned a model catalog for a mismatched Profile');
      }
      const projected = projectOriaCoreModelCatalog(raw);
      if (
        !mountedRef.current ||
        availableGenerationRef.current !== generation ||
        currentAuthorityKeyRef.current !== expectedAuthorityKey
      ) {
        return;
      }
      const nextAvailableProviders = excludeConfiguredProviders(
        availableOriaCoreProviders(projected),
        catalogRef.current
      );
      availableProvidersRef.current = nextAvailableProviders;
      setAvailableProviders(nextAvailableProviders);
      publishError(null);
    } catch (cause) {
      if (
        mountedRef.current &&
        availableGenerationRef.current === generation &&
        currentAuthorityKeyRef.current === expectedAuthorityKey
      ) {
        availableProvidersRef.current = null;
        setAvailableProviders(null);
        publishError(message(cause));
      }
    } finally {
      finishLoading('available', generation);
    }
  }, [authorityKey, beginLoading, finishLoading, publishError]);

  const loadProfileProviders = useCallback(async (profile: string | null) => {
    const raw = await window.electronAPI.oriaCore.listModelOptions({ profile, explicitOnly: true });
    if (raw.profile !== profile) {
      throw new Error('Oria Core returned a model catalog for a mismatched source Profile');
    }
    return projectOriaCoreModelCatalog(raw).providers.filter((provider) => provider.configured);
  }, []);

  const loadAdvancedModelSettings = useCallback(
    async (profile: string | null = options.profile) => {
      const settings = await window.electronAPI.oriaCore.listAdvancedModelSettings({ profile });
      if (settings.profile !== profile) {
        throw new Error('Oria Core returned advanced model settings for a mismatched Profile');
      }
      return settings;
    },
    [options.profile]
  );

  const runMutation = useCallback(
    async <T>(
      operation: OriaCoreModelMutationOperation,
      action: (generation: number) => Promise<T>,
      mutationOptions: {
        refresh?: boolean;
        clearSecret?: () => void;
        preflight?: () => void;
        isCurrent?: () => boolean;
      } = {}
    ): Promise<T> => {
      const generation = ++mutationGenerationRef.current;
      const expectedAuthorityKey = authorityKey;
      clearPendingSecret();
      if (mutationOptions.clearSecret) {
        secretClearRef.current = { generation, clear: mutationOptions.clearSecret };
      }
      const isCurrentMutation = () =>
        mutationGenerationRef.current === generation &&
        currentAuthorityKeyRef.current === expectedAuthorityKey &&
        mountedRef.current &&
        (mutationOptions.isCurrent?.() ?? true);
      try {
        patchMutation({ operation, pending: true, error: null, refreshError: null });
        mutationOptions.preflight?.();
        const result = await action(generation);
        if (!isCurrentMutation()) {
          return result;
        }
        let refreshError: string | null = null;
        if (mutationOptions.refresh) {
          const refreshed = await refreshInternal(false, isCurrentMutation);
          refreshError = refreshed.status === 'failed' ? refreshed.error : null;
        }
        if (isCurrentMutation()) {
          patchMutation({ operation, pending: false, error: null, refreshError });
        }
        return result;
      } catch (cause) {
        if (isCurrentMutation()) {
          patchMutation({ operation, pending: false, error: message(cause), refreshError: null });
        }
        throw cause;
      } finally {
        clearPendingSecret(generation);
      }
    },
    [authorityKey, clearPendingSecret, patchMutation, refreshInternal]
  );

  const setModel = useCallback(
    async (input: Omit<OriaCoreSetModelInput, 'profile'>) => {
      const currentCatalog = requireFreshCatalog();
      if (
        !isCanonicalOutboundProvider(input.provider) ||
        !isSelectableOriaCoreModelIdentity(currentCatalog, input) ||
        !currentCatalog.providers.some(
          (provider) => provider.slug === input.provider && provider.configured
        )
      ) {
        throw new Error('Select a canonical Oria Core model from the fresh configured catalog');
      }
      if (input.sessionId !== undefined && input.sessionId !== sessionId) {
        throw new Error('Oria Core model selection does not match the current session');
      }
      const targetSessionId = input.sessionId ?? sessionId ?? undefined;
      if ((input.scope === 'session' || input.scope === 'once') && !targetSessionId) {
        throw new Error('A current public session is required for this model selection');
      }
      return runMutation(
        'setModel',
        () =>
          window.electronAPI.oriaCore.setModel({
            provider: input.provider,
            model: input.model,
            scope: input.scope,
            profile: options.profile,
            ...(targetSessionId && input.scope !== 'profile' ? { sessionId: targetSessionId } : {}),
            ...(input.confirmExpensiveModel === undefined
              ? {}
              : { confirmExpensiveModel: input.confirmExpensiveModel }),
          }),
        { refresh: true }
      );
    },
    [options.profile, requireFreshCatalog, runMutation, sessionId]
  );

  const setAuxiliaryModel = useCallback(
    async (input: { task: string; provider: string | null; model: string | null }) => {
      const currentCatalog = requireFreshCatalog();
      if (currentAuthorityKeyRef.current !== authorityKey) {
        throw new Error('The selected Profile changed before the routing update');
      }
      const tasks = new Set([
        'vision',
        'web_extract',
        'compression',
        'skills_hub',
        'approval',
        'mcp',
        'title_generation',
        'triage_specifier',
        'kanban_decomposer',
        'profile_describer',
        'curator',
      ]);
      if (!tasks.has(input.task)) throw new Error('Unknown auxiliary model task');
      if (input.provider === null || input.model === null) {
        if (input.provider !== null || input.model !== null) {
          throw new Error('Automatic routing must clear both provider and model');
        }
      } else if (
        !isSelectableOriaCoreModelIdentity(currentCatalog, {
          provider: input.provider,
          model: input.model,
        })
      ) {
        throw new Error('Select a model from the fresh global model library');
      }
      return runMutation('setAuxiliaryModel', () =>
        window.electronAPI.oriaCore.setAuxiliaryModel({ ...input, profile: options.profile })
      );
    },
    [authorityKey, options.profile, requireFreshCatalog, runMutation]
  );

  const setSessionModelCapability = useCallback(
    async (input: OriaCoreSessionModelCapabilitySelectionInput) => {
      requireFreshCatalog();
      if (input.sessionId !== sessionId) {
        throw new Error('Oria Core live capability selection does not match the current session');
      }
      return runMutation('setCapability', () =>
        window.electronAPI.oriaCore.setSessionModelCapability({
          ...input,
          profile: options.profile,
        } as OriaCoreSessionModelCapabilityInput)
      );
    },
    [options.profile, requireFreshCatalog, runMutation, sessionId]
  );

  const credentialProfile = catalog?.profileCredentials ? options.profile : null;
  const saveModelProviderKey = useCallback(
    async (input: { provider: string; apiKey: string; clear(): void }) => {
      return runMutation(
        'saveKey',
        () =>
          window.electronAPI.oriaCore.saveModelProviderKey({
            profile: credentialProfile,
            provider: input.provider,
            apiKey: input.apiKey,
          }),
        {
          refresh: true,
          clearSecret: input.clear,
          preflight: () => requireKnownProvider(input.provider),
        }
      );
    },
    [credentialProfile, requireKnownProvider, runMutation]
  );

  const disconnectModelProvider = useCallback(
    async (input: Omit<OriaCoreProviderTarget, 'profile'>) => {
      requireConfiguredProvider(input.provider);
      return runMutation(
        'disconnectProvider',
        () =>
          window.electronAPI.oriaCore.disconnectModelProvider({
            profile: credentialProfile,
            provider: input.provider,
          }),
        { refresh: true }
      );
    },
    [credentialProfile, requireConfiguredProvider, runMutation]
  );

  const expireAuth = useCallback(
    (active: ActiveOriaCoreAuthAttempt) => {
      if (
        activeAuthRef.current !== active ||
        authGenerationRef.current !== active.generation ||
        currentAuthorityKeyRef.current !== active.authorityKey
      ) {
        return;
      }
      cancelActiveAuth('expired', true);
      if (
        active.statusMutationGeneration !== null &&
        mutationGenerationRef.current === active.statusMutationGeneration
      ) {
        mutationGenerationRef.current += 1;
        patchMutation({ pending: false, error: null, refreshError: null });
      }
    },
    [cancelActiveAuth, patchMutation]
  );

  const startModelProviderAuth = useCallback(
    async (input: Omit<OriaCoreProviderTarget, 'profile'>) => {
      requireKnownProvider(input.provider);
      cancelActiveAuth(null, true);
      const generation = ++authGenerationRef.current;
      const expectedAuthorityKey = authorityKey;
      patchMutation({ authProvider: input.provider, authAttempt: null, authStatus: null });
      try {
        return await runMutation('startAuth', async () => {
          const attempt = await window.electronAPI.oriaCore.startModelProviderAuth({
            profile: credentialProfile,
            provider: input.provider,
          });
          if (
            !mountedRef.current ||
            authGenerationRef.current !== generation ||
            currentAuthorityKeyRef.current !== expectedAuthorityKey
          ) {
            void window.electronAPI.oriaCore
              .cancelModelProviderAuth({
                profile: credentialProfile,
                provider: input.provider,
                attemptId: attempt.attemptId,
              })
              .catch(() => undefined);
            return attempt;
          }
          const active: ActiveOriaCoreAuthAttempt = {
            profile: credentialProfile,
            provider: input.provider,
            attempt,
            authorityKey: expectedAuthorityKey,
            generation,
            statusMutationGeneration: null,
          };
          activeAuthRef.current = active;
          patchMutation({
            authProvider: active.provider,
            authAttempt: attempt,
            authStatus: { attemptId: attempt.attemptId, status: 'pending' },
          });
          clearAuthTimer();
          authExpiryTimerRef.current = setTimeout(
            () => expireAuth(active),
            Math.max(0, Date.parse(attempt.expiresAt) - Date.now())
          );
          return attempt;
        });
      } catch (cause) {
        if (
          mountedRef.current &&
          authGenerationRef.current === generation &&
          currentAuthorityKeyRef.current === expectedAuthorityKey &&
          activeAuthRef.current === null &&
          mutationRef.current.authProvider === input.provider
        ) {
          patchMutation({ authProvider: null, authAttempt: null, authStatus: null });
        }
        throw cause;
      }
    },
    [
      credentialProfile,
      authorityKey,
      cancelActiveAuth,
      clearAuthTimer,
      expireAuth,
      patchMutation,
      requireKnownProvider,
      runMutation,
    ]
  );

  const isModelProviderAuthAttemptCurrent = useCallback(
    (
      input: Omit<OriaCoreProviderTarget, 'profile'> & {
        attemptId: string;
      }
    ) => {
      const active = activeAuthRef.current;
      return Boolean(
        mountedRef.current &&
        currentAuthorityKeyRef.current === authorityKey &&
        active &&
        active.authorityKey === authorityKey &&
        authGenerationRef.current === active.generation &&
        active.provider === input.provider &&
        active.attempt.attemptId === input.attemptId
      );
    },
    [authorityKey]
  );

  const runAuthStatus = useCallback(
    async (
      operation: 'getAuthStatus' | 'completeAuth',
      input: Omit<OriaCoreProviderTarget, 'profile'> & {
        attemptId: string;
        authorizationCode?: string;
      }
    ) => {
      const active = activeAuthRef.current;
      if (
        !active ||
        active.provider !== input.provider ||
        active.attempt.attemptId !== input.attemptId ||
        active.authorityKey !== authorityKey
      ) {
        throw new Error('The Oria Core OAuth attempt is no longer active');
      }
      const generation = active.generation;
      let statusMutationGeneration: number | null = null;
      const status = await runMutation(
        operation,
        async (mutationGeneration) => {
          statusMutationGeneration = mutationGeneration;
          active.statusMutationGeneration = mutationGeneration;
          const result =
            operation === 'completeAuth'
              ? await window.electronAPI.oriaCore.completeModelProviderAuth({
                  profile: active.profile,
                  provider: input.provider,
                  attemptId: input.attemptId,
                  authorizationCode: input.authorizationCode ?? '',
                })
              : await window.electronAPI.oriaCore.getModelProviderAuthStatus({
                  profile: active.profile,
                  provider: input.provider,
                  attemptId: input.attemptId,
                });
          if (result.attemptId !== input.attemptId) {
            throw new Error('Oria Core returned an OAuth status for a mismatched attempt identity');
          }
          return result;
        },
        {
          isCurrent: () =>
            authGenerationRef.current === generation &&
            activeAuthRef.current === active &&
            currentAuthorityKeyRef.current === authorityKey,
        }
      );
      if (
        !mountedRef.current ||
        authGenerationRef.current !== generation ||
        activeAuthRef.current !== active ||
        currentAuthorityKeyRef.current !== authorityKey
      ) {
        return status;
      }
      const ownsStatusMutation =
        statusMutationGeneration !== null &&
        mutationGenerationRef.current === statusMutationGeneration;
      if (status.status === 'pending') {
        if (ownsStatusMutation) {
          patchMutation({
            authProvider: active.provider,
            authAttempt: active.attempt,
            authStatus: status,
          });
        }
        return status;
      }
      if (!ownsStatusMutation) {
        return status;
      }
      activeAuthRef.current = null;
      authGenerationRef.current += 1;
      const completedAuthGeneration = authGenerationRef.current;
      const completedAuthorityKey = active.authorityKey;
      clearAuthTimer();
      patchMutation({ authProvider: null, authAttempt: null, authStatus: status });
      if (status.status === 'connected') {
        const ownsCompletedStatusMutation = () =>
          mountedRef.current &&
          authGenerationRef.current === completedAuthGeneration &&
          mutationGenerationRef.current === statusMutationGeneration &&
          currentAuthorityKeyRef.current === completedAuthorityKey;
        const refreshed = await refreshInternal(false, ownsCompletedStatusMutation);
        if (refreshed.status === 'failed' && ownsCompletedStatusMutation()) {
          patchMutation({ refreshError: refreshed.error });
        }
      }
      return status;
    },
    [authorityKey, clearAuthTimer, patchMutation, refreshInternal, runMutation]
  );

  const getModelProviderAuthStatus = useCallback(
    (
      input: Omit<OriaCoreProviderTarget, 'profile'> & {
        attemptId: string;
      }
    ) => runAuthStatus('getAuthStatus', input),
    [runAuthStatus]
  );

  const completeModelProviderAuth = useCallback(
    (
      input: Omit<OriaCoreProviderTarget, 'profile'> & {
        attemptId: string;
        authorizationCode: string;
      }
    ) => runAuthStatus('completeAuth', input),
    [runAuthStatus]
  );

  const cancelModelProviderAuth = useCallback(
    async (
      input: Omit<OriaCoreProviderTarget, 'profile'> & {
        attemptId: string;
      }
    ) => {
      const active = activeAuthRef.current;
      if (
        !active ||
        active.provider !== input.provider ||
        active.attempt.attemptId !== input.attemptId ||
        active.authorityKey !== authorityKey
      ) {
        throw new Error('The Oria Core OAuth attempt is no longer active');
      }
      await runMutation('cancelAuth', () =>
        window.electronAPI.oriaCore.cancelModelProviderAuth({
          profile: active.profile,
          provider: active.provider,
          attemptId: active.attempt.attemptId,
        })
      );
      if (
        mountedRef.current &&
        activeAuthRef.current === active &&
        authGenerationRef.current === active.generation &&
        currentAuthorityKeyRef.current === active.authorityKey
      ) {
        cancelActiveAuth('cancelled', false);
      }
    },
    [authorityKey, cancelActiveAuth, runMutation]
  );

  const testCustomModelProvider = useCallback(
    async (input: Omit<OriaCoreCustomProviderMutation, 'profile'>) => {
      requireFreshCatalog();
      if (input.provider && !isCanonicalOutboundProvider(input.provider)) {
        throw new Error('A canonical Oria Core provider identity is required');
      }
      return runMutation('testCustomProvider', () =>
        window.electronAPI.oriaCore.testCustomModelProvider({
          ...input,
          profile: credentialProfile,
        })
      );
    },
    [credentialProfile, requireFreshCatalog, runMutation]
  );

  const testModelProvider = useCallback(
    async (input: Omit<OriaCoreProviderConnectionTestInput, 'profile'>) => {
      requireConfiguredProvider(input.provider);
      return runMutation('testProvider', () =>
        window.electronAPI.oriaCore.testModelProvider({
          profile: credentialProfile,
          provider: input.provider,
        })
      );
    },
    [credentialProfile, requireConfiguredProvider, runMutation]
  );

  const upsertCustomModelProvider = useCallback(
    async (input: Omit<OriaCoreCustomProviderMutation, 'profile'>) => {
      requireFreshCatalog();
      if (input.provider && !isCanonicalOutboundProvider(input.provider)) {
        throw new Error('A canonical Oria Core provider identity is required');
      }
      return runMutation(
        'upsertCustomProvider',
        () =>
          window.electronAPI.oriaCore.upsertCustomModelProvider({
            ...input,
            profile: credentialProfile,
          }),
        { refresh: true }
      );
    },
    [credentialProfile, requireFreshCatalog, runMutation]
  );

  const preflightDeleteCustomModelProvider = useCallback(
    async (input: Omit<OriaCoreProviderTarget, 'profile'>) => {
      requireConfiguredProvider(input.provider);
      return window.electronAPI.oriaCore.preflightDeleteCustomModelProvider({
        profile: credentialProfile,
        provider: input.provider,
      });
    },
    [credentialProfile, requireConfiguredProvider]
  );

  const deleteCustomModelProvider = useCallback(
    async (input: Omit<OriaCoreProviderDeleteRequest, 'profile'>) => {
      requireConfiguredProvider(input.provider);
      return runMutation(
        'deleteCustomProvider',
        () =>
          window.electronAPI.oriaCore.deleteCustomModelProvider({
            ...input,
            profile: credentialProfile,
          }),
        { refresh: true }
      );
    },
    [credentialProfile, requireConfiguredProvider, runMutation]
  );

  const validateProfileCopy = useCallback(
    (input: OriaCoreProfileCopyTarget) => {
      requireFreshCatalog();
      if (input.targetProfile !== options.profile) {
        throw new Error('Profile copy target Profile does not match the controller Profile');
      }
      if (!input.providers.every(isCanonicalOutboundProvider)) {
        throw new Error('Profile copy requires canonical Oria Core provider identities');
      }
    },
    [options.profile, requireFreshCatalog]
  );

  const preflightCopyProfileModels = useCallback(
    async (input: OriaCoreProfileCopyTarget) => {
      validateProfileCopy(input);
      return window.electronAPI.oriaCore.preflightCopyProfileModels(input);
    },
    [validateProfileCopy]
  );

  const copyProfileModels = useCallback(
    async (input: OriaCoreProfileCopyTarget) => {
      validateProfileCopy(input);
      return runMutation(
        'copyProfileModels',
        () => window.electronAPI.oriaCore.copyProfileModels(input),
        { refresh: true }
      );
    },
    [runMutation, validateProfileCopy]
  );

  const repairSessionModelIdentity = useCallback(
    async (input: Omit<OriaCoreSessionModelRepairRequest, 'profile'>) => {
      requireConfiguredProvider(input.provider);
      if (sessionId === null || input.sessionId !== sessionId) {
        throw new Error('Oria Core model identity repair does not match the current session');
      }
      return runMutation(
        'repairSessionIdentity',
        () =>
          window.electronAPI.oriaCore.repairSessionModelIdentity({
            ...input,
            profile: options.profile,
          }),
        { refresh: true }
      );
    },
    [options.profile, requireConfiguredProvider, runMutation, sessionId]
  );

  const cancelMutation = useCallback(() => {
    mutationGenerationRef.current += 1;
    clearPendingSecret();
    publishMutation({
      ...idleMutation(),
      authProvider: mutationRef.current.authProvider,
      authAttempt: mutationRef.current.authAttempt,
      authStatus: mutationRef.current.authStatus,
    });
  }, [clearPendingSecret, publishMutation]);

  useLayoutEffect(() => {
    if (previousAuthorityKeyRef.current === authorityKey) return;
    const sameProfile = previousProfileRef.current === options.profile;
    previousAuthorityKeyRef.current = authorityKey;
    previousProfileRef.current = options.profile;
    refreshGenerationRef.current += 1;
    availableGenerationRef.current += 1;
    mutationGenerationRef.current += 1;
    clearPendingSecret();
    cancelActiveAuth(null, true);
    readyRefreshRef.current = null;
    loadingRequestsRef.current.clear();
    publishError(null);
    publishMutation(idleMutation());
    // Same-profile session switch: keep the last valid catalog rendered (SWR) to avoid composer reload flicker.
    if (sameProfile && catalogRef.current !== null) {
      setLoading(false);
      return;
    }
    catalogRef.current = null;
    availableProvidersRef.current = null;
    staleRef.current = false;
    setCatalog(null);
    setAvailableProviders(null);
    setStale(false);
    setLoading(true);
  }, [
    authorityKey,
    cancelActiveAuth,
    clearPendingSecret,
    options.profile,
    publishError,
    publishMutation,
  ]);

  useEffect(() => {
    void refreshInternal(false, undefined, true);
  }, [refreshInternal]);

  useEffect(
    () =>
      oriaCoreInvalidationBus.subscribe(['config', 'profiles'], () => {
        if (loadingRequestsRef.current.has('refresh')) return;
        void refresh({ force: false });
      }),
    [refresh]
  );

  useEffect(() => {
    const onStatus = window.electronAPI?.oriaCore?.onStatus;
    if (typeof onStatus !== 'function') return;
    return onStatus((status) => {
      if (
        status?.state !== 'ready' ||
        !mountedRef.current ||
        currentAuthorityKeyRef.current !== authorityKey ||
        (!staleRef.current &&
          catalogRef.current &&
          !/(?:Oria Engine|Hermes Gateway) is not ready \((?:starting|restarting)\)/i.test(
            errorRef.current ?? ''
          )) ||
        readyRefreshRef.current?.authorityKey === authorityKey
      ) {
        return;
      }
      const recovery = { authorityKey };
      readyRefreshRef.current = recovery;
      const finishRecovery = () => {
        if (readyRefreshRef.current === recovery) readyRefreshRef.current = null;
      };
      void refresh({ force: true }).then(finishRecovery, finishRecovery);
    });
  }, [authorityKey, refresh]);

  useEffect(() => {
    mountedRef.current = true;
    const loadingRequests = loadingRequestsRef.current;
    return () => {
      mountedRef.current = false;
      refreshGenerationRef.current += 1;
      availableGenerationRef.current += 1;
      mutationGenerationRef.current += 1;
      loadingRequests.clear();
      readyRefreshRef.current = null;
      clearPendingSecret();
      cancelActiveAuth(null, true);
    };
  }, [cancelActiveAuth, clearPendingSecret]);

  return {
    catalog,
    availableProviders,
    stale: stale || waitingForOwner,
    loading: loading || waitingForOwner,
    get mutation() {
      return mutationRef.current;
    },
    error,
    refresh,
    loadAvailableProviders,
    loadProfileProviders,
    loadAdvancedModelSettings,
    setModel,
    setAuxiliaryModel,
    setSessionModelCapability,
    saveModelProviderKey,
    disconnectModelProvider,
    startModelProviderAuth,
    isModelProviderAuthAttemptCurrent,
    getModelProviderAuthStatus,
    completeModelProviderAuth,
    cancelModelProviderAuth,
    testModelProvider,
    testCustomModelProvider,
    upsertCustomModelProvider,
    preflightDeleteCustomModelProvider,
    deleteCustomModelProvider,
    preflightCopyProfileModels,
    copyProfileModels,
    repairSessionModelIdentity,
    cancelMutation,
  };
}
