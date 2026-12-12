import type { DiscoveredModel } from '@/shared/lib/modelDiscoveryFilter';
import { useEffect, useState, type KeyboardEvent, type RefObject } from 'react';
import { tLang } from '@/shared/i18n';

type PublicOriaCoreModelCatalog = Awaited<ReturnType<ElectronAPI['oriaCore']['listModelOptions']>>;
export type PublicOriaCoreAdvancedModelSettings = Awaited<
  ReturnType<ElectronAPI['oriaCore']['listAdvancedModelSettings']>
>;
type PublicOriaCoreModelIdentity = PublicOriaCoreModelCatalog['current'];
export type PublicOriaCoreModelProvider = PublicOriaCoreModelCatalog['providers'][number];
export type PublicOriaCoreModelOption = PublicOriaCoreModelProvider['models'][number];
type PublicOriaCoreSetModelInput = Parameters<ElectronAPI['oriaCore']['setModel']>[0];
type PublicOriaCoreSetModelResult = Awaited<ReturnType<ElectronAPI['oriaCore']['setModel']>>;
type PublicOriaCoreModelAuthAttempt = Awaited<
  ReturnType<ElectronAPI['oriaCore']['startModelProviderAuth']>
>;
type PublicOriaCoreModelAuthStatus = Awaited<
  ReturnType<ElectronAPI['oriaCore']['getModelProviderAuthStatus']>
>;
type PublicOriaCoreCustomProviderMutation = Parameters<
  ElectronAPI['oriaCore']['testCustomModelProvider']
>[0];
type PublicOriaCoreConnectionTestResult = Awaited<
  ReturnType<ElectronAPI['oriaCore']['testCustomModelProvider']>
>;
type PublicOriaCoreProviderConnectionTestInput = Parameters<
  ElectronAPI['oriaCore']['testModelProvider']
>[0];
type PublicOriaCoreProviderConnectionTestResult = Awaited<
  ReturnType<ElectronAPI['oriaCore']['testModelProvider']>
>;
type PublicOriaCoreProviderTarget = Parameters<
  ElectronAPI['oriaCore']['disconnectModelProvider']
>[0];
type PublicOriaCoreProviderDeleteImpact = Awaited<
  ReturnType<ElectronAPI['oriaCore']['preflightDeleteCustomModelProvider']>
>;
type PublicOriaCoreProviderDeleteRequest = Parameters<
  ElectronAPI['oriaCore']['deleteCustomModelProvider']
>[0];
type PublicOriaCoreProfileCopyTarget = Parameters<
  ElectronAPI['oriaCore']['preflightCopyProfileModels']
>[0];
export type PublicOriaCoreProfileCopyResult = Awaited<
  ReturnType<ElectronAPI['oriaCore']['copyProfileModels']>
>;

export interface OriaCoreModelCenterController {
  catalog: PublicOriaCoreModelCatalog | null;
  availableProviders: PublicOriaCoreModelProvider[] | null;
  stale: boolean;
  loading: boolean;
  mutation: {
    operation: string | null;
    pending: boolean;
    error: string | null;
    refreshError: string | null;
    authProvider: string | null;
    authAttempt: PublicOriaCoreModelAuthAttempt | null;
    authStatus: PublicOriaCoreModelAuthStatus | null;
  };
  error: string | null;
  refresh(options?: { force?: boolean }): Promise<'committed' | 'stale'>;
  loadAvailableProviders(): Promise<void>;
  loadProfileProviders(profile: string | null): Promise<PublicOriaCoreModelProvider[]>;
  loadAdvancedModelSettings(profile?: string | null): Promise<PublicOriaCoreAdvancedModelSettings>;
  setAuxiliaryModel(input: {
    task: string;
    provider: string | null;
    model: string | null;
  }): Promise<void>;
  setModel(
    input: Omit<PublicOriaCoreSetModelInput, 'profile'>
  ): Promise<PublicOriaCoreSetModelResult>;
  saveModelProviderKey(input: { provider: string; apiKey: string; clear(): void }): Promise<void>;
  disconnectModelProvider(input: Omit<PublicOriaCoreProviderTarget, 'profile'>): Promise<void>;
  startModelProviderAuth(
    input: Omit<PublicOriaCoreProviderTarget, 'profile'>
  ): Promise<PublicOriaCoreModelAuthAttempt>;
  isModelProviderAuthAttemptCurrent(
    input: Omit<PublicOriaCoreProviderTarget, 'profile'> & { attemptId: string }
  ): boolean;
  getModelProviderAuthStatus(
    input: Omit<PublicOriaCoreProviderTarget, 'profile'> & { attemptId: string }
  ): Promise<PublicOriaCoreModelAuthStatus>;
  completeModelProviderAuth(
    input: Omit<PublicOriaCoreProviderTarget, 'profile'> & {
      attemptId: string;
      authorizationCode: string;
    }
  ): Promise<PublicOriaCoreModelAuthStatus>;
  cancelModelProviderAuth(
    input: Omit<PublicOriaCoreProviderTarget, 'profile'> & { attemptId: string }
  ): Promise<void>;
  testModelProvider(
    input: Omit<PublicOriaCoreProviderConnectionTestInput, 'profile'>
  ): Promise<PublicOriaCoreProviderConnectionTestResult>;
  testCustomModelProvider(
    input: Omit<PublicOriaCoreCustomProviderMutation, 'profile'>
  ): Promise<PublicOriaCoreConnectionTestResult>;
  upsertCustomModelProvider(
    input: Omit<PublicOriaCoreCustomProviderMutation, 'profile'>
  ): Promise<PublicOriaCoreModelProvider>;
  preflightDeleteCustomModelProvider(
    input: Omit<PublicOriaCoreProviderTarget, 'profile'>
  ): Promise<PublicOriaCoreProviderDeleteImpact>;
  deleteCustomModelProvider(
    input: Omit<PublicOriaCoreProviderDeleteRequest, 'profile'>
  ): Promise<void>;
  preflightCopyProfileModels(
    input: PublicOriaCoreProfileCopyTarget
  ): Promise<PublicOriaCoreProfileCopyResult>;
  copyProfileModels(
    input: PublicOriaCoreProfileCopyTarget
  ): Promise<PublicOriaCoreProfileCopyResult>;
  cancelMutation(): void;
}

export interface OriaCoreModelCenterProps {
  controller: OriaCoreModelCenterController;
  language: 'en' | 'zh';
  labels: Record<string, string>;
  profiles: readonly (string | null)[];
  selectedProfile: string | null;
  onSelectProfile(profile: string | null): void;
  focusedProvider?: string | null;
  forceNarrow?: boolean;
}

export interface OriaCoreModelCenterActiveSession {
  publicSessionId: string;
  profile: string | null;
}

export function oriaCoreModelCenterAuthority(
  selectedProfile: string | null,
  activeSession: OriaCoreModelCenterActiveSession | null
): { profile: string | null; sessionId: string | null } {
  return {
    profile: selectedProfile,
    sessionId: activeSession?.profile === selectedProfile ? activeSession.publicSessionId : null,
  };
}

export type NarrowStep = 'providers' | 'models' | 'details';

export type Confirmation =
  | { kind: 'disconnect'; provider: PublicOriaCoreModelProvider }
  | { kind: 'clear-key'; provider: PublicOriaCoreModelProvider }
  | { kind: 'remove-provider'; provider: PublicOriaCoreModelProvider }
  | {
      kind: 'delete';
      provider: PublicOriaCoreModelProvider;
      impact: PublicOriaCoreProviderDeleteImpact;
    }
  | {
      kind: 'expensive';
      model: PublicOriaCoreModelOption;
    };

export function formatProviderLibraryConfirmation(
  confirmation: Exclude<Confirmation, { kind: 'expensive' }>,
  language: 'en' | 'zh'
): string {
  const name = `${confirmation.provider.name} (${confirmation.provider.slug})`;
  if (confirmation.kind === 'delete') {
    const impact = confirmation.impact;
    return language === 'zh'
      ? `从所有角色共享的全局模型库删除 ${name}。主模型默认：${impact.profileDefault ? 1 : 0}；会话：${impact.sessionCount}；自动化：${impact.automationCount}；回退：${impact.fallbackCount}；辅助槽位：${impact.auxiliaryCount}。`
      : `Delete ${name} from the global model library shared by all profiles. Main default: ${impact.profileDefault ? 1 : 0}; Sessions: ${impact.sessionCount}; Automations: ${impact.automationCount}; Fallbacks: ${impact.fallbackCount}; Auxiliary slots: ${impact.auxiliaryCount}.`;
  }
  if (confirmation.kind === 'clear-key') {
    return language === 'zh'
      ? `清除全局模型库中 ${name} 的密钥？使用此服务商的所有角色都将受到影响。`
      : `Clear the saved key for ${name} in the global model library? This affects all profiles using this provider.`;
  }
  return language === 'zh'
    ? `从全局模型库移除 ${name}？已保存的凭据会被清除，使用此服务商的所有角色都将受到影响。之后仍可重新添加。`
    : `Remove ${name} from the global model library? Saved credentials will be cleared for all profiles using this provider. The provider can be added again later.`;
}

export interface CustomProviderDraft {
  provider?: string;
  name: string;
  baseUrl: string;
  apiMode: 'auto' | 'chat_completions' | 'anthropic_messages' | 'codex_responses';
  defaultModel: string;
  models: string;
  discovery: boolean;
  discovered?: DiscoveredModel[];
}

export interface CustomProviderValidation {
  mutation: Omit<PublicOriaCoreCustomProviderMutation, 'profile'> | null;
  error: string | null;
}

export const MAIN_PROFILE_VALUE = '__oria_core_main_profile__';
export const NARROW_LAYOUT_QUERY = '(max-width: 1023px)';

export function useNarrowLayout(forceNarrow: boolean): boolean {
  const [responsiveNarrow, setResponsiveNarrow] = useState(
    () =>
      !forceNarrow &&
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia(NARROW_LAYOUT_QUERY).matches
  );

  useEffect(() => {
    if (forceNarrow || typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return;
    }
    const media = window.matchMedia(NARROW_LAYOUT_QUERY);
    const update = () => setResponsiveNarrow(media.matches);
    update();
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, [forceNarrow]);

  return forceNarrow || responsiveNarrow;
}

export function validateCustomProviderDraft(
  draft: CustomProviderDraft | null,
  _language: 'en' | 'zh'
): CustomProviderValidation {
  const invalid = (key: string): CustomProviderValidation => ({
    mutation: null,
    error: tLang(_language, key),
  });
  if (!draft) return { mutation: null, error: null };
  const name = draft.name.trim();
  if (!name || draft.name.length > 500) {
    return invalid('oriaCoreModelCenter.validation.nameLength');
  }
  const baseUrl = draft.baseUrl.trim();
  if (!baseUrl || draft.baseUrl.length > 16_384) {
    return invalid('oriaCoreModelCenter.validation.baseUrlRequired');
  }
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(baseUrl);
  } catch {
    return invalid('oriaCoreModelCenter.validation.baseUrlProtocol');
  }
  if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
    return invalid('oriaCoreModelCenter.validation.baseUrlHttp');
  }
  if (parsedUrl.username || parsedUrl.password) {
    return invalid('oriaCoreModelCenter.validation.baseUrlCredentials');
  }
  if (
    draft.apiMode !== 'auto' &&
    draft.apiMode !== 'chat_completions' &&
    draft.apiMode !== 'anthropic_messages' &&
    draft.apiMode !== 'codex_responses'
  ) {
    return invalid('oriaCoreModelCenter.validation.apiMode');
  }
  if (typeof draft.discovery !== 'boolean') {
    return invalid('oriaCoreModelCenter.validation.discovery');
  }
  const rawModels = draft.models.split(/[\n,]/u).filter((model) => model.trim().length > 0);
  const models = rawModels.map((model) => model.trim());
  if (
    models.length === 0 ||
    models.length > 500 ||
    rawModels.some((model, index) => model !== models[index] || model.length > 512)
  ) {
    return invalid('oriaCoreModelCenter.validation.modelsRange');
  }
  if (new Set(models).size !== models.length) {
    return invalid('oriaCoreModelCenter.validation.modelsUnique');
  }
  const defaultModel = draft.defaultModel.trim();
  if (
    !defaultModel ||
    defaultModel.length > 512 ||
    draft.defaultModel !== defaultModel ||
    !models.includes(defaultModel)
  ) {
    return invalid('oriaCoreModelCenter.validation.defaultModel');
  }
  return {
    mutation: {
      ...(draft.provider ? { provider: draft.provider } : {}),
      name,
      baseUrl,
      apiMode:
        draft.apiMode === 'auto'
          ? /\/messages\/?$/iu.test(parsedUrl.pathname) ||
            /(?:^|\.)anthropic\.com$/iu.test(parsedUrl.hostname)
            ? 'anthropic_messages'
            : /\/responses\/?$/iu.test(parsedUrl.pathname)
              ? 'codex_responses'
              : 'chat_completions'
          : draft.apiMode,
      defaultModel,
      models,
      discovery: draft.discovery,
    },
    error: null,
  };
}

export function sameIdentity(
  identity: PublicOriaCoreModelIdentity | null,
  model: PublicOriaCoreModelOption
): boolean {
  return identity?.provider === model.provider && identity.model === model.model;
}

export function formatProfile(profile: string | null, _language: 'en' | 'zh'): string {
  if (profile === null) return tLang(_language, 'oriaCoreModelCenter.default');
  return profile;
}

export function formatContext(value: number, _language: 'en' | 'zh'): string {
  const compact =
    value >= 1_000_000
      ? `${Number((value / 1_000_000).toFixed(1))}M`
      : value >= 1_000
        ? `${Number((value / 1_000).toFixed(1))}K`
        : String(value);
  return `${compact} ${tLang(_language, 'oriaCoreModelCenter.contextSuffix')}`;
}

export function optionKeyDown<T>(
  event: KeyboardEvent<HTMLButtonElement>,
  rows: readonly T[],
  currentIndex: number,
  refs: RefObject<Array<HTMLButtonElement | null>>,
  select: (row: T) => void
) {
  let nextIndex = currentIndex;
  if (event.key === 'ArrowDown' || event.key === 'ArrowRight') nextIndex += 1;
  else if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') nextIndex -= 1;
  else if (event.key === 'Home') nextIndex = 0;
  else if (event.key === 'End') nextIndex = rows.length - 1;
  else return;
  event.preventDefault();
  nextIndex = Math.min(rows.length - 1, Math.max(0, nextIndex));
  const row = rows[nextIndex];
  if (!row) return;
  select(row);
  refs.current[nextIndex]?.focus();
}

export function StatusPill({ children }: { children: string }) {
  return (
    <span className="rounded px-1.5 py-0.5 text-[10px] font-medium text-text-400 surface-panel-muted">
      {children}
    </span>
  );
}
