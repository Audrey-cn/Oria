import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type RefObject,
  type SetStateAction,
} from 'react';
import type { ChatSession } from '../../../entities/session';
import { oriaCoreModelCenterAuthority } from '../../../features/model-management';
import {
  DEFAULT_ORIA_CORE_MODEL_CAPABILITY_SELECTION,
  type OriaCoreModelCapabilitySelection,
} from '../components/ModelSelector';
import { resolveCoreTurnAuthority } from '../model/coreTurnContract';
import type { OriaCoreModelIdentity, OriaCoreModelOption } from '../model/oriaCoreModelCatalog';
import { oriaCoreComposerDisplayedModel } from './oriaCoreComposerDisplayedModel';
import type { useOriaCoreComposerSubmit } from './useOriaCoreComposerSubmit';
import { useOriaCoreModelCatalog } from './useOriaCoreModelCatalog';
import type {
  OriaCoreNewConversationDraft,
  OriaCoreNewConversationDraftController,
} from './useOriaCoreNewConversationDraft';
import type { useOriaCoreProfiles } from './useOriaCoreProfiles';

type ModelCatalogController = ReturnType<typeof useOriaCoreModelCatalog>;
type ComposerSubmitOptions = Parameters<typeof useOriaCoreComposerSubmit>[0];

interface ComposerCapabilityState {
  authorityKey: string;
  selection: OriaCoreModelCapabilitySelection;
}

interface ShellModelSelection {
  modelCenterProfile: string | null;
  setModelCenterProfile: Dispatch<SetStateAction<string | null>>;
  modelCenterFocusedProvider: string | null;
  setModelCenterFocusedProvider: Dispatch<SetStateAction<string | null>>;
  oriaCoreModelController: ModelCatalogController;
  composerProfile: string | null;
  composerSessionId: string | null;
  composerModelController: ModelCatalogController;
  draftModelOverride: OriaCoreModelIdentity | null;
  lifecycleProfiles: (string | null)[];
  composerCatalogRef: ComposerSubmitOptions['composerCatalogRef'];
  composerIdentity: OriaCoreModelIdentity | null;
  composerModelOption: OriaCoreModelOption | null;
  composerCapabilityAuthorityKey: string;
  setComposerCapabilityState: Dispatch<SetStateAction<ComposerCapabilityState>>;
  composerCapabilitySelection: OriaCoreModelCapabilitySelection;
  composerCapabilityAuthorityRef: ComposerSubmitOptions['composerCapabilityAuthorityRef'];
}

export function useOriaCoreShellModelSelection(
  activeSession: ChatSession | undefined,
  isSettingsOpen: boolean,
  activeNewConversationDraft: OriaCoreNewConversationDraft | null,
  newConversationDraftRef: RefObject<OriaCoreNewConversationDraftController>,
  oriaCoreProfiles: ReturnType<typeof useOriaCoreProfiles>,
  sessionOwnershipPending = false
): ShellModelSelection {
  const activeModelSession = activeSession
    ? { publicSessionId: activeSession.id, profile: activeSession.oriaCoreProfile ?? null }
    : null;
  const [modelCenterProfile, setModelCenterProfile] = useState<string | null>(
    activeModelSession?.profile ?? null
  );
  const [modelCenterFocusedProvider, setModelCenterFocusedProvider] = useState<string | null>(null);
  useEffect(() => {
    if (!isSettingsOpen) {
      setModelCenterProfile(activeModelSession?.profile ?? null);
      setModelCenterFocusedProvider(null);
    }
  }, [activeModelSession?.profile, isSettingsOpen]);
  const modelCenterAuthority = oriaCoreModelCenterAuthority(modelCenterProfile, activeModelSession);
  const oriaCoreModelController = useOriaCoreModelCatalog({
    ...modelCenterAuthority,
    sessionOwnershipPending,
  });
  const { profile: composerProfile, sessionId: composerSessionId } = resolveCoreTurnAuthority({
    isDraft: Boolean(activeNewConversationDraft),
    draftProfile: activeNewConversationDraft?.profile ?? null,
    activeSession: activeModelSession,
    activeProfile: null,
  });
  const composerModelController = useOriaCoreModelCatalog({
    profile: composerProfile,
    sessionId: composerSessionId,
    sessionOwnershipPending,
  });
  const composerModelAuthorityKey = JSON.stringify([composerProfile, composerSessionId]);
  const draftModelOverride = activeNewConversationDraft?.modelOverride ?? null;
  const lifecycleProfiles = useMemo(
    () => oriaCoreProfiles.profiles.map((profile) => profile.profile),
    [oriaCoreProfiles.profiles]
  );
  useEffect(() => {
    if (oriaCoreProfiles.loading || lifecycleProfiles.length === 0) return;
    const draftController = newConversationDraftRef.current;
    const selectedProfile = draftController.draft?.profile;
    if (selectedProfile && !lifecycleProfiles.includes(selectedProfile)) {
      draftController.setProfile(null);
      draftController.setModelOverride(null);
    }
    if (!lifecycleProfiles.includes(modelCenterProfile)) {
      setModelCenterProfile(oriaCoreProfiles.activeProfile);
      setModelCenterFocusedProvider(null);
    }
  }, [
    oriaCoreProfiles.activeProfile,
    oriaCoreProfiles.loading,
    lifecycleProfiles,
    modelCenterProfile,
    newConversationDraftRef,
  ]);
  const composerCatalogRef = useRef({
    authorityKey: composerModelAuthorityKey,
    catalog: composerModelController.catalog,
    stale: composerModelController.stale,
  });
  composerCatalogRef.current = {
    authorityKey: composerModelAuthorityKey,
    catalog: composerModelController.catalog,
    stale: composerModelController.stale,
  };
  const composerIdentity = oriaCoreComposerDisplayedModel(
    composerModelController.catalog,
    draftModelOverride
  );
  const composerModelOption = composerIdentity
    ? (composerModelController.catalog?.providers
        .find((provider) => provider.slug === composerIdentity.provider && provider.configured)
        ?.models.find(
          (model) =>
            model.provider === composerIdentity.provider && model.model === composerIdentity.model
        ) ?? null)
    : null;
  const composerCapabilityAuthorityKey = composerModelAuthorityKey;
  const capabilityCatalog = composerModelController.catalog;
  const capabilityRestoreRef = useRef<{
    authorityKey: string;
    previousCatalog: ModelCatalogController['catalog'];
    fastRestored: boolean;
  }>({
    authorityKey: composerCapabilityAuthorityKey,
    previousCatalog: null,
    fastRestored: false,
  });
  const [composerCapabilityState, setComposerCapabilityState] = useState<ComposerCapabilityState>(
    () => ({
      authorityKey: composerCapabilityAuthorityKey,
      selection: DEFAULT_ORIA_CORE_MODEL_CAPABILITY_SELECTION,
    })
  );
  const composerCapabilitySelection = activeNewConversationDraft
    ? activeNewConversationDraft.capabilitySelection
    : composerCapabilityState.authorityKey === composerCapabilityAuthorityKey
      ? composerCapabilityState.selection
      : DEFAULT_ORIA_CORE_MODEL_CAPABILITY_SELECTION;
  const composerCapabilityAuthorityRef = useRef({
    profile: composerProfile,
    catalogProfile: composerModelController.catalog?.profile,
    stale: composerModelController.stale,
    model: composerModelOption,
    selection: composerCapabilitySelection,
  });
  composerCapabilityAuthorityRef.current = {
    profile: composerProfile,
    catalogProfile: composerModelController.catalog?.profile,
    stale: composerModelController.stale,
    model: composerModelOption,
    selection: composerCapabilitySelection,
  };
  useLayoutEffect(() => {
    const restore = capabilityRestoreRef.current;
    if (restore.authorityKey !== composerCapabilityAuthorityKey) {
      // Catalogs remain visible during same-profile switches until a new response arrives.
      capabilityRestoreRef.current = {
        authorityKey: composerCapabilityAuthorityKey,
        previousCatalog: capabilityCatalog,
        fastRestored: false,
      };
      setComposerCapabilityState({
        authorityKey: composerCapabilityAuthorityKey,
        selection: DEFAULT_ORIA_CORE_MODEL_CAPABILITY_SELECTION,
      });
      return;
    }
    if (
      !composerSessionId ||
      composerModelController.stale ||
      capabilityCatalog?.profile !== composerProfile ||
      capabilityCatalog === restore.previousCatalog
    ) {
      return;
    }

    const savedEffort = capabilityCatalog.sessionReasoningEffort;
    const savedFast = restore.fastRestored ? undefined : capabilityCatalog.sessionFast;
    if (savedFast !== undefined) restore.fastRestored = true;
    setComposerCapabilityState((current) => {
      const reasoningEffort =
        savedEffort &&
        current.selection.reasoningEffort === null &&
        !current.selection.reasoningIntent
          ? savedEffort
          : current.selection.reasoningEffort;
      const fast = savedFast ?? current.selection.fast;
      if (fast === current.selection.fast && reasoningEffort === current.selection.reasoningEffort)
        return current;
      return { ...current, selection: { ...current.selection, fast, reasoningEffort } };
    });
  }, [
    capabilityCatalog,
    composerCapabilityAuthorityKey,
    composerModelController.stale,
    composerProfile,
    composerSessionId,
  ]);

  return {
    modelCenterProfile,
    setModelCenterProfile,
    modelCenterFocusedProvider,
    setModelCenterFocusedProvider,
    oriaCoreModelController,
    composerProfile,
    composerSessionId,
    composerModelController,
    draftModelOverride,
    lifecycleProfiles,
    composerCatalogRef,
    composerIdentity,
    composerModelOption,
    composerCapabilityAuthorityKey,
    setComposerCapabilityState,
    composerCapabilitySelection,
    composerCapabilityAuthorityRef,
  };
}
