import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { formatBotUserError } from '../model/botErrorFormatting';
import type { botStrings } from '../model/strings';
import type {
  BotCardView,
  BotOriaCoreApi,
  BotInfoTab,
  BotLanguage,
  BotModelState,
} from '../model/types';
import { normalizeProfileId } from './botShellRuntimeHelpers';
import type { BotSnapshotReader } from './useBotReadRecovery';

const emptyModelState = (): BotModelState => ({
  catalog: null,
  selection: null,
  loading: false,
  saving: false,
  error: null,
  feedback: null,
  confirmation: null,
});
const modelKey = (profile: string | null, sessionId: string | null) =>
  JSON.stringify([profile, sessionId]);

interface BotModelSettingsOptions {
  api: BotOriaCoreApi | undefined;
  mounted: RefObject<boolean>;
  lifetime: RefObject<number>;
  current: (epoch: number) => boolean;
  languageRef: RefObject<BotLanguage>;
  stringsRef: RefObject<ReturnType<typeof botStrings>>;
  selectedRef: RefObject<string | null | undefined>;
  selectedCardRef: RefObject<BotCardView | null>;
  activeRef: RefObject<Record<string, string>>;
  language: BotLanguage;
  selectedProfile: string | null | undefined;
  activeSessionId: string | null;
  readsEnabled: boolean;
  readSnapshot: BotSnapshotReader;
  connectionGeneration: RefObject<number>;
  drawerTab: BotInfoTab | null;
  hasBotDraft: boolean;
}

export function useBotModelSettings({
  api,
  mounted,
  lifetime,
  current,
  languageRef,
  stringsRef,
  selectedRef,
  selectedCardRef,
  activeRef,
  language,
  selectedProfile,
  activeSessionId,
  readsEnabled,
  readSnapshot,
  connectionGeneration,
  drawerTab,
  hasBotDraft,
}: BotModelSettingsOptions) {
  const [modelStates, setModelStates] = useState<Record<string, BotModelState>>({});
  const modelStatesRef = useRef<Record<string, BotModelState>>({});
  const modelWrites = useRef(new Set<string>());

  const updateModelState = useCallback((key: string, patch: Partial<BotModelState>) => {
    modelStatesRef.current = {
      ...modelStatesRef.current,
      [key]: { ...(modelStatesRef.current[key] ?? emptyModelState()), ...patch },
    };
    setModelStates(modelStatesRef.current);
  }, []);
  const setBotModel = useCallback(
    async (provider: string, model: string, confirmExpensiveModel = false): Promise<boolean> => {
      const profile = selectedRef.current;
      if (profile === undefined || !api?.setModel || !mounted.current) return false;
      const sessionId = selectedCardRef.current
        ? (activeRef.current[selectedCardRef.current.id] ?? null)
        : null;
      const key = modelKey(profile, sessionId);
      const state = modelStatesRef.current[key];
      const option = state?.catalog?.providers
        .filter((value) => value.available)
        .flatMap((value) => value.models)
        .find((value) => value.provider === provider && value.model === model);
      if (!option || state.loading || modelWrites.current.has(key)) return false;
      modelWrites.current.add(key);
      const epoch = lifetime.current;
      updateModelState(key, { saving: true, error: null, feedback: null, confirmation: null });
      try {
        const result = await api.setModel({
          profile,
          provider,
          model,
          scope: sessionId ? 'session' : 'profile',
          ...(sessionId ? { sessionId } : {}),
          ...(confirmExpensiveModel ? { confirmExpensiveModel: true } : {}),
        });
        if (!current(epoch)) return false;
        if (result.confirmationRequired) {
          updateModelState(key, {
            confirmation: {
              provider,
              model,
              message:
                result.confirmationMessage ??
                option.warning ??
                (language === 'zh' ? '请确认模型变更。' : 'Please confirm the model change.'),
            },
          });
          return false;
        }
        updateModelState(key, {
          selection: { provider: result.provider, model: result.model },
          feedback: result.deferred ? 'deferred' : 'saved',
        });
        return true;
      } catch (cause) {
        if (current(epoch))
          updateModelState(key, { error: formatBotUserError(cause, languageRef.current) });
        return false;
      } finally {
        modelWrites.current.delete(key);
        if (current(epoch)) updateModelState(key, { saving: false });
      }
    },
    [
      activeRef,
      api,
      current,
      language,
      languageRef,
      lifetime,
      mounted,
      selectedCardRef,
      selectedRef,
      updateModelState,
    ]
  );

  const selectedModelKey =
    selectedProfile === undefined ? null : modelKey(selectedProfile, activeSessionId);
  useEffect(() => {
    if (
      !readsEnabled ||
      (drawerTab !== 'settings' && !hasBotDraft) ||
      selectedProfile === undefined ||
      !selectedModelKey
    )
      return;
    const key = selectedModelKey;
    if (modelWrites.current.has(key)) return;
    const epoch = lifetime.current;
    const connection = connectionGeneration.current;
    let cancelled = false;
    const ownsRead = () =>
      !cancelled &&
      current(epoch) &&
      connection === connectionGeneration.current &&
      !modelWrites.current.has(key);
    updateModelState(key, { loading: true, error: null, feedback: null, confirmation: null });
    void (async () => {
      try {
        const listModels = api?.listModelOptions;
        if (!listModels)
          throw new Error(language === 'zh' ? '模型列表不可用。' : 'Models are unavailable.');
        const catalog = await readSnapshot(
          () =>
            listModels({
              profile: selectedProfile,
              ...(activeSessionId && !activeSessionId.startsWith('cli-bot:')
                ? { sessionId: activeSessionId }
                : {}),
            }),
          ownsRead
        );
        if (normalizeProfileId(catalog.profile) !== normalizeProfileId(selectedProfile))
          throw new Error(stringsRef.current.profileMismatch);
        if (ownsRead())
          updateModelState(key, {
            catalog,
            selection: catalog.deferred ?? catalog.sessionCurrent ?? catalog.current,
            loading: false,
            feedback: catalog.deferred ? 'deferred' : null,
          });
      } catch (cause) {
        if (ownsRead())
          updateModelState(key, {
            loading: false,
            error: formatBotUserError(cause, languageRef.current),
          });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [
    activeSessionId,
    api,
    connectionGeneration,
    current,
    drawerTab,
    hasBotDraft,
    language,
    languageRef,
    lifetime,
    readsEnabled,
    readSnapshot,
    selectedModelKey,
    selectedProfile,
    stringsRef,
    updateModelState,
  ]);

  return {
    modelState: selectedModelKey
      ? (modelStates[selectedModelKey] ?? emptyModelState())
      : emptyModelState(),
    setBotModel,
  };
}
