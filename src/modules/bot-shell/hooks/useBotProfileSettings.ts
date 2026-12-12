import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { formatBotUserError } from '../model/botErrorFormatting';
import {
  readBotBackendConfig,
  writeBotBackendConfig,
  type BotBackendConfig,
} from '../model/botBackendConfig';
import type { BotShellController } from './useBotShell';
import type { BotCardView, BotLanguage, BotModelState } from '../model/types';
type OriaCore = ElectronAPI['oriaCore'];
type ProfileDescription = Awaited<ReturnType<OriaCore['describeProfile']>>;
type ConfigureInput = Parameters<OriaCore['configureProfile']>[0];
type ConfigureResult = Awaited<ReturnType<OriaCore['configureProfile']>>;
interface DraftState {
  original: ProfileDescription | null;
  draft: ProfileDescription | null;
  originalBackend: BotBackendConfig;
  backend: BotBackendConfig;
}
type DraftUpdate =
  ProfileDescription | null | ((current: ProfileDescription | null) => ProfileDescription | null);

function sameBackend(left: BotBackendConfig, right: BotBackendConfig): boolean {
  return (
    left.engine === right.engine &&
    (left.engineeringStrictMode ?? false) === (right.engineeringStrictMode ?? false) &&
    (left.engine === 'oriaCore' ||
      ((left.cwd?.trim() || '') === (right.cwd?.trim() || '') &&
        (left.permissionMode ?? 'workspace-write') === (right.permissionMode ?? 'workspace-write')))
  );
}

function isDirty({ original, draft, originalBackend, backend }: DraftState): boolean {
  return (
    !sameBackend(originalBackend, backend) ||
    (!!original &&
      !!draft &&
      (original.description !== draft.description ||
        original.soul !== draft.soul ||
        !sameOptions(original.skills, draft.skills) ||
        original.toolsetsPinned !== draft.toolsetsPinned ||
        (draft.toolsetsPinned && !sameOptions(original.toolsets, draft.toolsets)) ||
        !sameOptions(original.mcpServers, draft.mcpServers)))
  );
}

// Keep unsaved drafts through parent-driven dismissal and Bot navigation. Scope
// them to the runtime bridge so another runtime never inherits these drafts.
const draftCaches = new WeakMap<object, Map<string, ReturnType<typeof createDraftStore>>>();
const unavailableRuntime = {};
function createDraftStore(profile: string | null, retain: () => void, release: () => void) {
  const backend = readBotBackendConfig(profile);
  let state: DraftState = { original: null, draft: null, originalBackend: backend, backend };
  let discarded = false;
  const listeners = new Set<() => void>();
  const mutationPending = { current: false };
  const notify = () => {
    listeners.forEach((listener) => listener());
    if (!listeners.size && !mutationPending.current && !isDirty(state)) release();
  };
  const update = (field: 'original' | 'draft', value: DraftUpdate) => {
    state = { ...state, [field]: typeof value === 'function' ? value(state[field]) : value };
    // A submitted save can finish after the user discards subsequent edits.
    // Follow that persisted baseline unless they have started another draft.
    if (field === 'original' && discarded) state = { ...state, draft: state.original };
    notify();
  };
  return {
    mutationPending,
    setMutationPending: (pending: boolean) => {
      mutationPending.current = pending;
      state = { ...state };
      notify();
    },
    getSnapshot: () => state,
    subscribe: (listener: () => void) => {
      retain();
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
        if (!listeners.size && !mutationPending.current && !isDirty(state)) release();
      };
    },
    setOriginal: (value: DraftUpdate) => update('original', value),
    setDraft: (value: DraftUpdate) => {
      discarded = false;
      update('draft', value);
    },
    setBackend: (backend: BotBackendConfig) => {
      discarded = false;
      state = { ...state, backend };
      notify();
    },
    setOriginalBackend: (backend: BotBackendConfig) => {
      state = {
        ...state,
        originalBackend: backend,
        ...(discarded ? { backend } : {}),
      };
      notify();
    },
    discard: () => {
      discarded = true;
      state = { ...state, draft: state.original, backend: state.originalBackend };
      notify();
    },
  };
}
function getDraftStore(runtime: object, key: string, profile: string | null) {
  let cache = draftCaches.get(runtime);
  if (!cache) draftCaches.set(runtime, (cache = new Map()));
  let store = cache.get(key);
  if (!store) {
    const owner = cache;
    store = createDraftStore(
      profile,
      () => {
        if (store) owner.set(key, store);
      },
      () => {
        if (owner.get(key) === store) owner.delete(key);
      }
    );
    cache.set(key, store);
  }
  return store;
}

function sameOptions(
  left: Array<{ name: string; enabled: boolean }>,
  right: Array<{ name: string; enabled: boolean }>
): boolean {
  return (
    left.length === right.length &&
    left.every(
      (item, index) => item.name === right[index].name && item.enabled === right[index].enabled
    )
  );
}
function applied(result: ConfigureResult, sections: string[]): boolean {
  return (
    result.ok &&
    !result.confirmRequired &&
    sections.every((section) => result.applied[section] === true)
  );
}

export interface BotProfileEditor extends DraftState {
  loading: boolean;
  loadError: string | null;
  retry(): void;
  supportsEditor: boolean;
  busy: boolean;
  engineLocked: boolean;
  engineLockedHint: string;
  engineSaveBlocked: boolean;
  profileDirty: boolean;
  profileSaving: boolean;
  profileFeedback: string | null;
  profileError: string | null;
  changeProfile(patch: Partial<Pick<ProfileDescription, 'description' | 'soul'>>): void;
  changeBackend(patch: Partial<BotBackendConfig>): void;
  saveProfile(): Promise<void>;
  capabilitiesDirty: boolean;
  emptyCustomToolsets: boolean;
  capabilitiesSaving: boolean;
  capabilitiesFeedback: string | null;
  capabilitiesError: string | null;
  changeCapabilities(
    patch: Partial<
      Pick<ProfileDescription, 'skills' | 'toolsets' | 'toolsetsPinned' | 'mcpServers'>
    >
  ): void;
  saveCapabilities(): Promise<void>;
  exclusiveState: BotModelState;
  setExclusiveModel(
    provider: string,
    model: string,
    confirmExpensiveModel?: boolean
  ): Promise<boolean>;
  saveReasoning(effort: NonNullable<ProfileDescription['reasoningEffort']>): Promise<void>;
}

export function useBotProfileSettings(
  c: BotShellController,
  bot: BotCardView,
  language: BotLanguage,
  onDirtyChange?: (dirty: boolean, discard: () => void) => void
): BotProfileEditor {
  const zh = language === 'zh';
  const engineLocked = c.running || bot.running;
  const engineLockedRef = useRef(engineLocked);
  engineLockedRef.current = engineLocked;
  const engineLockedHint = zh
    ? '请先停止此智能体，再切换执行引擎。'
    : 'Stop this Bot before changing its execution engine.';
  const api =
    typeof window === 'undefined'
      ? undefined
      : (window.electronAPI?.oriaCoreRuntime ?? window.electronAPI?.oriaCore);
  const supportsEditor =
    !bot.sessionId &&
    typeof api?.describeProfile === 'function' &&
    typeof api?.configureProfile === 'function';
  const [draftStore] = useState(() =>
    getDraftStore(
      api ?? unavailableRuntime,
      JSON.stringify([bot.id, bot.profile, bot.sessionId]),
      bot.profile
    )
  );
  const { original, draft, originalBackend, backend } = useSyncExternalStore(
    draftStore.subscribe,
    draftStore.getSnapshot,
    draftStore.getSnapshot
  );
  const { setOriginal, setDraft, setBackend, setOriginalBackend } = draftStore;
  const [loading, setLoading] = useState(supportsEditor);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);
  const [profileSaving, setProfileSaving] = useState(false);
  const [capabilitiesSaving, setCapabilitiesSaving] = useState(false);
  const [profileError, setProfileError] = useState<string | null>(null);
  const [capabilitiesError, setCapabilitiesError] = useState<string | null>(null);
  const [profileFeedback, setProfileFeedback] = useState<string | null>(null);
  const [capabilitiesFeedback, setCapabilitiesFeedback] = useState<string | null>(null);
  const [model, setModel] = useState<
    Pick<BotModelState, 'saving' | 'error' | 'feedback' | 'confirmation'>
  >({
    saving: false,
    error: null,
    feedback: null,
    confirmation: null,
  });
  const mounted = useRef(false);
  const profileRevision = useRef(0);
  const capabilitiesRevision = useRef(0);
  const { mutationPending, setMutationPending } = draftStore;
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    if (!supportsEditor || !api) return;
    const retained = draftStore.getSnapshot().original;
    if (retained) {
      setLoading(false);
      return;
    }
    let active = true;
    setLoading(true);
    setLoadError(null);
    setOriginal(null);
    setDraft(null);
    void api
      .describeProfile({ profile: bot.profile })
      .then((value) => {
        if (!active) return;
        setOriginal(value);
        setDraft(value);
      })
      .catch((cause: unknown) => {
        if (active) setLoadError(formatBotUserError(cause, language));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [api, bot.profile, draftStore, language, retry, setDraft, setOriginal, supportsEditor]);

  const dirty = isDirty({ original, draft, originalBackend, backend });
  useEffect(() => {
    const discard = () => {
      draftStore.discard();
      setProfileFeedback(null);
      setCapabilitiesFeedback(null);
    };
    onDirtyChange?.(dirty, discard);
    return () => onDirtyChange?.(false, discard);
  }, [dirty, draftStore, onDirtyChange, setDraft]);

  const busy = profileSaving || capabilitiesSaving || model.saving || mutationPending.current;
  const backendDirty = !sameBackend(originalBackend, backend);
  const engineDirty = originalBackend.engine !== backend.engine;
  const engineSaveBlocked = engineLocked && engineDirty;
  const descriptionDirty =
    !!draft &&
    !!original &&
    (draft.description !== original.description || draft.soul !== original.soul);
  const profileDirty = descriptionDirty || backendDirty;
  const capabilitiesInput: ConfigureInput = { profile: bot.profile };
  const capabilitiesSections: string[] = [];
  if (draft && original) {
    if (!sameOptions(draft.skills, original.skills)) {
      capabilitiesInput.disabledSkills = draft.skills
        .filter((entry) => !entry.enabled)
        .map((entry) => entry.name);
      capabilitiesSections.push('skills');
    }
    if (
      draft.toolsetsPinned !== original.toolsetsPinned ||
      (draft.toolsetsPinned && !sameOptions(draft.toolsets, original.toolsets))
    ) {
      capabilitiesInput.enabledToolsets = draft.toolsetsPinned
        ? draft.toolsets.filter((entry) => entry.enabled).map((entry) => entry.name)
        : [];
      capabilitiesSections.push('toolsets');
    }
    if (!sameOptions(draft.mcpServers, original.mcpServers)) {
      capabilitiesInput.enabledMcpServers = draft.mcpServers
        .filter((entry) => entry.enabled)
        .map((entry) => entry.name);
      capabilitiesSections.push('mcp_servers');
    }
  }
  const emptyCustomToolsets =
    !!draft?.toolsetsPinned &&
    capabilitiesSections.includes('toolsets') &&
    !draft.toolsets.some((entry) => entry.enabled);
  const changeProfile = (patch: Partial<Pick<ProfileDescription, 'description' | 'soul'>>) => {
    profileRevision.current += 1;
    setDraft((current) => (current ? { ...current, ...patch } : current));
    setProfileFeedback(null);
  };
  const changeBackend = (patch: Partial<BotBackendConfig>) => {
    if (patch.engine && (engineLockedRef.current || busy)) return;
    profileRevision.current += 1;
    setBackend({ ...backend, ...patch });
    setProfileFeedback(null);
  };
  const changeCapabilities = (
    patch: Partial<
      Pick<ProfileDescription, 'skills' | 'toolsets' | 'toolsetsPinned' | 'mcpServers'>
    >
  ) => {
    capabilitiesRevision.current += 1;
    setDraft((current) => (current ? { ...current, ...patch } : current));
    setCapabilitiesFeedback(null);
  };
  const saveProfile = async () => {
    if (!profileDirty || mutationPending.current || (descriptionDirty && !api)) return;
    if (engineDirty && engineLockedRef.current) {
      setProfileError(engineLockedHint);
      return;
    }
    setMutationPending(true);
    const revision = profileRevision.current;
    const submitted = draft ? { description: draft.description, soul: draft.soul } : null;
    const submittedBackend: BotBackendConfig = {
      engine: backend.engine,
      ...(backend.engineeringStrictMode && { engineeringStrictMode: true }),
      ...(backend.engine !== 'oriaCore' && {
        cwd: backend.cwd?.trim() || undefined,
        permissionMode: backend.permissionMode ?? 'workspace-write',
      }),
    };
    setProfileSaving(true);
    setProfileError(null);
    setProfileFeedback(null);
    try {
      if (descriptionDirty && api && submitted) {
        const result = await api.configureProfile({ profile: bot.profile, ...submitted });
        if (!applied(result, ['description', 'soul'])) {
          throw new Error(
            result.confirmMessage ||
              (zh ? '资料保存失败，请重试。' : 'Profile could not be saved. Please try again.')
          );
        }
        setOriginal((current) => (current ? { ...current, ...submitted } : current));
      }
      if (backendDirty) {
        if (engineDirty && engineLockedRef.current) throw new Error(engineLockedHint);
        if (!writeBotBackendConfig(bot.profile, submittedBackend)) {
          throw new Error(
            zh
              ? '执行引擎设置保存失败，请重试。'
              : 'Execution engine settings could not be saved. Please try again.'
          );
        }
        setOriginalBackend(submittedBackend);
      }
      if (!mounted.current) return;
      setProfileFeedback(
        revision === profileRevision.current
          ? zh
            ? '资料已保存。'
            : 'Profile saved.'
          : zh
            ? '先前的修改已保存，仍有未保存的内容。'
            : 'Earlier changes saved. Unsaved edits remain.'
      );
    } catch (cause) {
      if (mounted.current) setProfileError(formatBotUserError(cause, language));
    } finally {
      setMutationPending(false);
      if (mounted.current) setProfileSaving(false);
    }
  };
  const saveCapabilities = async () => {
    if (
      !api ||
      !draft ||
      !capabilitiesSections.length ||
      emptyCustomToolsets ||
      mutationPending.current
    )
      return;
    setMutationPending(true);
    const revision = capabilitiesRevision.current;
    const submitted = draft;
    setCapabilitiesSaving(true);
    setCapabilitiesError(null);
    setCapabilitiesFeedback(null);
    try {
      const result = await api.configureProfile(capabilitiesInput);
      if (!applied(result, capabilitiesSections)) {
        throw new Error(
          result.confirmMessage ||
            (zh ? '能力保存失败，请重试。' : 'Capabilities could not be saved. Please try again.')
        );
      }
      setOriginal((current) =>
        current
          ? {
              ...current,
              ...(capabilitiesInput.disabledSkills !== undefined
                ? { skills: submitted.skills }
                : {}),
              ...(capabilitiesInput.enabledToolsets !== undefined
                ? { toolsets: submitted.toolsets, toolsetsPinned: submitted.toolsetsPinned }
                : {}),
              ...(capabilitiesInput.enabledMcpServers !== undefined
                ? { mcpServers: submitted.mcpServers }
                : {}),
            }
          : current
      );
      if (!mounted.current) return;
      setCapabilitiesFeedback(
        revision === capabilitiesRevision.current
          ? zh
            ? '能力已保存。'
            : 'Capabilities saved.'
          : zh
            ? '先前的修改已保存，仍有未保存的内容。'
            : 'Earlier changes saved. Unsaved edits remain.'
      );
    } catch (cause) {
      if (mounted.current) setCapabilitiesError(formatBotUserError(cause, language));
    } finally {
      setMutationPending(false);
      if (mounted.current) setCapabilitiesSaving(false);
    }
  };
  const setExclusiveModel = async (
    provider: string,
    selectedModel: string,
    confirmExpensiveModel = false
  ): Promise<boolean> => {
    if (!api || !original || mutationPending.current) return false;
    setMutationPending(true);
    setModel((current) => ({
      ...current,
      saving: true,
      error: null,
      feedback: null,
      confirmation: null,
    }));
    try {
      const result = await api.configureProfile({
        profile: bot.profile,
        provider,
        model: selectedModel,
        ...(confirmExpensiveModel ? { confirmExpensiveModel: true } : {}),
      });
      if (result.confirmRequired) {
        if (!mounted.current) return false;
        setModel((current) => ({
          ...current,
          confirmation: {
            provider,
            model: selectedModel,
            message: result.confirmMessage || (zh ? '确认使用此模型？' : 'Use this model?'),
          },
        }));
        return false;
      }
      if (!applied(result, ['model']))
        throw new Error(
          zh ? '模型保存失败，请重试。' : 'Model could not be saved. Please try again.'
        );
      if (mounted.current) setModel((current) => ({ ...current, feedback: 'saved' }));
      setOriginal((current) =>
        current ? { ...current, model: { provider, default: selectedModel } } : current
      );
      return true;
    } catch (cause) {
      if (mounted.current)
        setModel((current) => ({ ...current, error: formatBotUserError(cause, language) }));
      return false;
    } finally {
      setMutationPending(false);
      if (mounted.current) setModel((current) => ({ ...current, saving: false }));
    }
  };
  const exclusiveState: BotModelState = supportsEditor
    ? {
        ...c.modelState,
        ...model,
        selection: original?.model?.default
          ? { provider: original.model.provider, model: original.model.default }
          : null,
        loading: loading || c.modelState.loading,
        catalog: original ? c.modelState.catalog : null,
      }
    : c.modelState;

  const saveReasoning = async (effort: NonNullable<ProfileDescription['reasoningEffort']>) => {
    if (!api || !original || mutationPending.current)
      throw new Error(zh ? '请稍后重试。' : 'Try again in a moment.');
    setMutationPending(true);
    try {
      const result = await api.configureProfile({ profile: bot.profile, reasoningEffort: effort });
      if (!applied(result, ['reasoning']))
        throw new Error(zh ? '思考等级未保存。' : 'Thinking effort was not saved.');
      setOriginal((current) => (current ? { ...current, reasoningEffort: effort } : current));
    } finally {
      setMutationPending(false);
    }
  };
  return {
    original,
    draft,
    backend,
    originalBackend,
    loading,
    loadError,
    retry: () => setRetry((value) => value + 1),
    supportsEditor,
    busy,
    engineLocked,
    engineLockedHint,
    engineSaveBlocked,
    profileDirty,
    profileSaving,
    profileFeedback,
    profileError,
    changeProfile,
    changeBackend,
    saveProfile,
    capabilitiesDirty: capabilitiesSections.length > 0,
    emptyCustomToolsets,
    capabilitiesSaving,
    capabilitiesFeedback,
    capabilitiesError,
    changeCapabilities,
    saveCapabilities,
    exclusiveState,
    setExclusiveModel,
    saveReasoning,
  };
}
