import { botProfileKey } from '../model/botProjection';
import { removeBotPermissionPolicy } from '../model/botPermissionPolicy';
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type RefObject,
  type SetStateAction,
} from 'react';
import { formatBotCreationError, formatBotUserError } from '../model/botErrorFormatting';
import { cliBotRuntime } from '../model/cliBotRuntime';
import {
  removeBotBackendProfile,
  writeBotBackendConfig,
  type BotBackendConfig,
} from '../model/botBackendConfig';
import { forgetBotRuntimeProfile } from '../model/botRuntimePersistence';
import {
  saveBotAppearance,
  randomizeBotAppearance as randomizeAppearance,
  subscribeBotAppearance,
  type BotCustomAppearance,
} from '../model/botAppearance';
import type {
  BotCardView,
  BotOriaCoreApi,
  BotInfoTab,
  BotLanguage,
  BotProfile,
} from '../model/types';
import { appearanceSlug } from './botShellRuntimeHelpers';
import type { BotShellController } from './botShellTypes';

interface BotManagementActionsOptions {
  api: BotOriaCoreApi | undefined;
  runtime: ElectronAPI['oriaCoreRuntime'] | undefined;
  lifetime: RefObject<number>;
  current: (epoch: number) => boolean;
  languageRef: RefObject<BotLanguage>;
  selectedCardRef: RefObject<BotCardView | null>;
  selectedRef: RefObject<string | null | undefined>;
  refreshGeneration: RefObject<number>;
  selectionGeneration: RefObject<number>;
  setProfiles: Dispatch<SetStateAction<BotProfile[]>>;
  setError: Dispatch<SetStateAction<string | null>>;
  setLoading: Dispatch<SetStateAction<boolean>>;
  refresh: BotShellController['refresh'];
  selectProfile: BotShellController['selectProfile'];
  invalidateInfo: (profile?: string | null) => void;
  profiles: BotProfile[];
  selectedProfile: string | null | undefined;
  setDrawerTab: Dispatch<SetStateAction<BotInfoTab | null>>;
  setSelectedProfile: Dispatch<SetStateAction<string | null | undefined>>;
  setSelectedCardId: Dispatch<SetStateAction<string | null>>;
  localProfiles: RefObject<Map<string, BotProfile>>;
  deletedProfiles: RefObject<Set<string>>;
  deletingProfiles: RefObject<Set<string>>;
  clearDeletedBotState: (card: BotCardView, profile: string) => void;
}

export function useBotManagementActions({
  api,
  runtime,
  lifetime,
  current,
  languageRef,
  selectedCardRef,
  selectedRef,
  refreshGeneration,
  selectionGeneration,
  setProfiles,
  setError,
  setLoading,
  refresh,
  selectProfile,
  invalidateInfo,
  profiles,
  selectedProfile,
  setDrawerTab,
  setSelectedProfile,
  setSelectedCardId,
  localProfiles,
  deletedProfiles,
  deletingProfiles,
  clearDeletedBotState,
}: BotManagementActionsOptions) {
  const [creatingEpoch, setCreatingEpoch] = useState<number | null>(null);
  const createQueueRef = useRef<Promise<void> | null>(null);
  const activeCreateCountRef = useRef(0);

  const createBot = useCallback<BotShellController['createBot']>(
    async (input, options) => {
      const value = typeof input === 'string' ? { name: input } : input;
      const createProfile = runtime?.createProfile ?? api?.createProfile;
      if (!createProfile || !value.name.trim()) return false;
      const epoch = lifetime.current;
      if (!current(epoch)) return false;
      const selection = selectionGeneration.current;
      const previous = createQueueRef.current;
      const finished = Promise.withResolvers<void>();
      createQueueRef.current = finished.promise;
      activeCreateCountRef.current += 1;
      setCreatingEpoch(epoch);
      try {
        if (previous) await previous;
        if (!current(epoch)) return false;
        setError(null);
        const created = await createProfile({
          name: value.name.trim(),
          cloneSource: { kind: 'none' },
          ...(value.description !== undefined ? { description: value.description } : {}),
          ...(value.soul !== undefined ? { soul: value.soul } : {}),
          ...(value.model ? { model: value.model, provider: value.provider } : {}),
        });
        if (!current(epoch)) return false;
        const backend = (value as { backend?: BotBackendConfig }).backend;
        if (backend) writeBotBackendConfig(created.profile, backend);
        ++refreshGeneration.current;
        setLoading(false);
        if (created.profile) {
          localProfiles.current.set(created.profile, created);
          deletedProfiles.current.delete(created.profile);
        }
        if (value.displayName || value.appearance) {
          try {
            saveBotAppearance(created.profile, {
              ...value.appearance,
              displayName: value.displayName,
            });
          } catch (cause) {
            // The profile exists even if local identity storage is unavailable.
            setError(formatBotUserError(cause, languageRef.current));
          }
        }
        setProfiles((previous) => [
          ...previous.filter((profile) => profile.profile !== created.profile),
          created,
        ]);
        if (options?.select !== false && selection === selectionGeneration.current)
          selectProfile(created.profile);
        options?.onCreated?.(created.profile);
        void refresh({ silent: true });
        return true;
      } catch (cause) {
        if (!current(epoch)) return false;
        const message = formatBotCreationError(cause, languageRef.current);
        if (options?.throwOnError) throw new Error(message);
        setError(message);
        return false;
      } finally {
        activeCreateCountRef.current -= 1;
        const creating = activeCreateCountRef.current > 0;
        if (!creating) createQueueRef.current = null;
        finished.resolve();
        if (current(epoch)) setCreatingEpoch(creating ? epoch : null);
      }
    },
    [
      api,
      current,
      deletedProfiles,
      languageRef,
      lifetime,
      localProfiles,
      refresh,
      refreshGeneration,
      runtime,
      selectProfile,
      selectionGeneration,
      setError,
      setLoading,
      setProfiles,
    ]
  );

  const deleteBot = useCallback(
    async (input?: BotCardView): Promise<boolean> => {
      const card = input ?? selectedCardRef.current;
      if (
        !card?.profile ||
        card.profile.toLowerCase() === 'default' ||
        card.sessionId ||
        card.kind !== 'direct' ||
        !runtime?.deleteProfile ||
        deletingProfiles.current.has(card.profile)
      )
        return false;
      const profile = card.profile;
      const epoch = lifetime.current;
      deletingProfiles.current.add(profile);
      try {
        if (!(await cliBotRuntime.removeProfile(profile))) {
          if (current(epoch))
            setError(
              'CLI Bot could not be stopped. Retry before deleting. / CLI Bot 未能停止，请重试后再删除。'
            );
          return false;
        }
        await runtime.deleteProfile({ profile });
        clearDeletedBotState(card, profile);
        forgetBotRuntimeProfile(profile);
        removeBotBackendProfile(profile);
        removeBotPermissionPolicy(botProfileKey(profile));
        if (!current(epoch)) return false;
        deletedProfiles.current.add(profile);
        localProfiles.current.delete(profile);
        ++refreshGeneration.current;
        setProfiles((previous) => previous.filter((value) => value.profile !== profile));
        if (selectedCardRef.current?.id === card.id) {
          setDrawerTab(null);
          const fallback = profiles.find((value) => value.profile !== profile);
          if (fallback) selectProfile(fallback.profile);
          else {
            selectedRef.current = undefined;
            selectedCardRef.current = null;
            setSelectedProfile(undefined);
            setSelectedCardId(null);
          }
        }
        await refresh({ silent: true });
        return true;
      } catch (cause) {
        if (current(epoch)) setError(formatBotUserError(cause, languageRef.current));
        return false;
      } finally {
        deletingProfiles.current.delete(profile);
      }
    },
    [
      clearDeletedBotState,
      current,
      deletedProfiles,
      deletingProfiles,
      languageRef,
      lifetime,
      localProfiles,
      profiles,
      refresh,
      refreshGeneration,
      runtime,
      selectProfile,
      selectedCardRef,
      selectedRef,
      setDrawerTab,
      setError,
      setProfiles,
      setSelectedCardId,
      setSelectedProfile,
    ]
  );

  const toggleRoutine = useCallback(
    async (routineId: string, enabled: boolean): Promise<boolean> => {
      const profile = selectedProfile;
      if (profile === undefined || !window.electronAPI?.oriaCore) return false;
      const epoch = lifetime.current;
      try {
        const method = enabled
          ? window.electronAPI.oriaCore.resumeHubCronJob
          : window.electronAPI.oriaCore.pauseHubCronJob;
        await method({ profile, id: routineId });
        if (!current(epoch)) return false;
        invalidateInfo(profile);
        return true;
      } catch (cause) {
        if (current(epoch)) setError(formatBotUserError(cause, languageRef.current));
        return false;
      }
    },
    [current, invalidateInfo, languageRef, lifetime, selectedProfile, setError]
  );

  const creating = creatingEpoch !== null && current(creatingEpoch);
  return { createBot, deleteBot, toggleRoutine, creating };
}

interface BotAppearanceActionsOptions {
  selectedCardRef: RefObject<BotCardView | null>;
}

export function useBotAppearanceActions({ selectedCardRef }: BotAppearanceActionsOptions) {
  const [, setAppearanceRevision] = useState(0);
  useEffect(() => subscribeBotAppearance(() => setAppearanceRevision((value) => value + 1)), []);
  const updateBotAppearance = useCallback(
    (patch: Partial<BotCustomAppearance>) => {
      const card = selectedCardRef.current;
      if (card) saveBotAppearance(appearanceSlug(card), patch);
    },
    [selectedCardRef]
  );
  const randomizeBotAppearance = useCallback(() => {
    const card = selectedCardRef.current;
    if (card) randomizeAppearance(appearanceSlug(card));
  }, [selectedCardRef]);

  return { updateBotAppearance, randomizeBotAppearance };
}
