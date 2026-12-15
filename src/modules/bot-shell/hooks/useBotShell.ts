import { submitWithReceipt } from '../../../shared/lib/oria-core/prompt-receipt';
import { readBridgeStatus } from '../../../shared/lib/bridgeRead';
import { readBotSessionSelection, writeBotSessionSelection } from '../model/botSessionSelection';
import { isMainWorkspaceWindow } from '../../../shared/lib/workspaceWindow';
import { formatBotUserError } from '../model/botErrorFormatting';
import { cliBotRuntime } from '../model/cliBotRuntime';
import {
  bindBotPermissionSession,
  completeBotPermissionSession,
} from '../model/botPermissionRuntime';
import { readBotBackendConfig } from '../model/botBackendConfig';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  botProfileKey,
  filterBotCards,
  isBotGroup,
  projectBotCards,
  selectBotThread,
} from '../model/botProjection';
import {
  botContextDivider,
  botMessageIdentity,
  readBotChatEdits,
  writeBotChatEdits,
} from '../model/botChatEdits';
import { botStrings } from '../model/strings';
import { clearBotStreamDraft } from '../model/botTimeline';
import { botThreadMotionState } from '../model/botMotion';
import {
  parseBotInteractiveCards,
  type BotInteractiveRuntimeState,
} from '../model/botInteractiveCards';
import { prepareBotPrompt, type BotAttachment } from '../model/botAttachments';
import {
  acknowledgeSteerMessages,
  coalesceSteerMessages,
  enqueueSteerMessage,
  type SoftSteerQueue,
} from '../model/softSteerQueue';
import { resolveTaskBotTarget } from '../model/groupCandidates';
import {
  botShellPromptWithContext,
  type BotDeviceAwarenessContext,
} from './useBotShellPromptContext';
import { readBotCapabilityManifestFast } from '../model/botCapabilityLoader';
import { getDesktopMode } from '../model/desktopMode';
import { useBotDeviceAwareness, referenceRule } from './useBotDeviceAwareness';
import {
  companionScreenOptions,
  verifiedCommandRoute,
  DEFAULT_CONFIG,
  getCachedCompanionConfig,
  readCompanionConfig,
  resolveEffectiveCompanionConfig,
} from './useBotEnvironment';
import {
  companionEndpointKey,
  type CompanionScreenStatus,
} from '../../../../electron/shared/companion-screen';
import {
  persistBotRuntimeThread,
  readBotRuntimePersistence,
  retainBotRuntimeSubscription,
} from '../model/botRuntimePersistence';
import { getBotAppearance } from '../model/botAppearance';
import type {
  BotCardView,
  BotOriaCoreApi,
  BotInfoState,
  BotInfoTab,
  BotLanguage,
  BotProfile,
  BotSession,
  BotScope,
  BotThread,
  BotHostEvent,
} from '../model/types';
import {
  appearanceSlug,
  botPreviewText,
  cliThreadKey,
  emptyThread,
  hasLiveBotRuntimeWork,
  normalizeProfileId,
  oriaCoreRunFor,
  oriaCoreRunOwners,
  persistDetachedEvent,
  persistRuntimeExit,
  isReconnectingExit,
  rawErrorText,
} from './botShellRuntimeHelpers';
import type { BotPromptTarget, BotShellCardView, BotShellController } from './botShellTypes';
import { useBotHistoryLoader } from './useBotHistoryLoader';
import { useBotReadRecovery } from './useBotReadRecovery';
import { useBotInteractiveEvents } from './useBotInteractiveEvents';
import { useBotAppearanceActions, useBotManagementActions } from './useBotManagementActions';
import { useBotModelSettings } from './useBotModelSettings';
import { useBotRuntimeStream } from './useBotRuntimeStream';
import type { BotShellCompanionOptions } from './useBotShellCompanion';

export { normalizeProfileId } from './botShellRuntimeHelpers';
export type { BotShellCardView, BotShellController } from './botShellTypes';

const emptyInfo = (loading = false): BotInfoState => ({
  loading,
  memory: null,
  memories: null,
  routines: null,
  errors: {},
});
const botInfoSnapshots = new WeakMap<BotOriaCoreApi, Map<string, BotInfoState>>();
// Bound the complete renderer wait, including any transient read recovery.
// The underlying Electron invocation can still finish after this deadline.
const CATALOG_READ_TIMEOUT_MS = 20_000;
type BotSteerEntry = {
  target: BotPromptTarget;
  queue: SoftSteerQueue;
  dispatching?: boolean;
  checkpointOnly?: boolean;
  failed?: boolean;
};
// Keep an unacknowledged logical send across retries and shell remounts.
interface PendingBotSubmission {
  draft: string;
  submissionId: string;
  wireText: string;
}
const pendingSubmissions = new WeakMap<BotOriaCoreApi, Map<string, PendingBotSubmission>>();

export function buildBoundDeviceContextNote(
  config: { host: string; alias?: string; remoteVncPort?: number },
  screenStatus?: CompanionScreenStatus
): string {
  const host = config.host.trim();
  if (!host) return '';
  const screen =
    screenStatus &&
    screenStatus.state !== 'disconnected' &&
    screenStatus.host.toLowerCase() === host.toLowerCase()
      ? screenStatus
      : undefined;
  const os = screen && 'remoteOs' in screen ? screen.remoteOs : 'unknown';
  const distro = screen?.wslDistro;
  const facts = [
    `Bound desktop: ${config.alias?.trim() || host} (SSH host: ${host})`,
    `remoteOs: ${os}`,
    ...(distro === undefined ? [] : [`wslDistro: ${distro || 'default'}`]),
    `remoteVncPort: ${screen?.remoteVncPort ?? config.remoteVncPort ?? 5900}`,
  ].join('; ');
  return `${facts}. Screen binding and SSH tunnelling do not confirm screen authentication or control. Verify the command target, OS, working directory and named WSL distribution before any remote write. Never bypass the route or fall back to Windows PowerShell or a local browser.`;
}

async function readBoundDeviceContext(
  profile: string | null,
  snapshot: BotDeviceAwarenessContext | undefined
): Promise<BotDeviceAwarenessContext | undefined> {
  const api = window.electronAPI;
  const runtime = api?.oriaCoreRuntime;
  let assigned = snapshot?.assignedScreenDevice;
  if (!snapshot) {
    const own = await readCompanionConfig(runtime, profile);
    if (!own) return undefined;
    const shared =
      profile === null || own.sshHost
        ? undefined
        : (getCachedCompanionConfig(null) ?? (await readCompanionConfig(runtime, null)));
    const { config, bindingMode } = resolveEffectiveCompanionConfig(
      profile,
      own,
      shared ?? DEFAULT_CONFIG
    );
    if (bindingMode === 'none') return undefined;
    assigned = {
      alias: config.deviceAlias || config.sshHost,
      sshHost: config.sshHost,
      sshUser: config.sshUser,
      sshPort: config.sshPort,
      remoteVncPort: config.remoteVncPort,
      ...verifiedCommandRoute(undefined, config),
      bindingMode,
      capabilities: [],
      defaultReferenceRule: referenceRule,
    };
  }
  if (!assigned) return snapshot;
  const options = companionScreenOptions(
    getCachedCompanionConfig(assigned.bindingMode === 'inherited' ? null : profile) ?? {
      sshHost: assigned.sshHost,
      sshUser: assigned.sshUser,
      sshPort: assigned.sshPort,
      remoteVncPort: assigned.remoteVncPort,
    }
  );
  const screen = await api?.sandbox?.companionScreenStatus?.().catch(() => undefined);
  const boundScreen =
    screen &&
    screen.state !== 'disconnected' &&
    companionEndpointKey(screen) === companionEndpointKey(options)
      ? screen
      : undefined;
  const mode = boundScreen?.state === 'connected' ? getDesktopMode(boundScreen.wsUrl) : undefined;
  const note = buildBoundDeviceContextNote(
    { host: assigned.sshHost, alias: assigned.alias, remoteVncPort: assigned.remoteVncPort },
    boundScreen
  );
  return {
    assignedScreenDevice: {
      ...assigned,
      capabilities: mode ? ['authenticated screen', mode] : [],
      defaultReferenceRule: `${assigned.defaultReferenceRule} ${note} Screen mode in this window: ${mode ?? 'not verified'}.`,
    },
    auxiliarySshDevices: snapshot?.auxiliarySshDevices ?? [],
  };
}

/** Live state survives mode switches; Oria Core owns profiles, sessions and durable history. */
export function useBotShell(
  language: BotLanguage = 'en',
  initialDrawerTab: BotInfoTab | null = null,
  historyWarmup: 'startup' | 'idle' = 'idle'
): BotShellController & { companion: BotShellCompanionOptions } {
  const t = botStrings(language);
  const stringsRef = useRef(t);
  stringsRef.current = t;
  const languageRef = useRef(language);
  languageRef.current = language;
  const api = (typeof window !== 'undefined' ? window.electronAPI?.oriaCore : undefined) as
    (BotOriaCoreApi & Partial<Pick<ElectronAPI['oriaCore'], 'steer'>>) | undefined;
  const runtime = typeof window !== 'undefined' ? window.electronAPI?.oriaCoreRuntime : undefined;
  const [profiles, setProfiles] = useState<BotProfile[]>([]);
  const [sessions, setSessions] = useState<BotSession[]>([]);
  const [selectedProfile, setSelectedProfile] = useState<string | null | undefined>(undefined);
  const deviceSnapshot = useBotDeviceAwareness(selectedProfile);
  const [selectedCardId, setSelectedCardId] = useState(() => readBotSessionSelection('card'));
  const initialCardId = useRef(selectedCardId);
  useEffect(() => {
    writeBotSessionSelection('card', selectedCardId);
  }, [selectedCardId]);
  const [scope, setScope] = useState<BotScope>('all');
  const [chatEdits, setChatEdits] = useState(readBotChatEdits);
  const chatEditsRef = useRef(chatEdits);
  const updateChatEdits = useCallback((next: typeof chatEdits) => {
    chatEditsRef.current = next;
    writeBotChatEdits(next);
    setChatEdits(next);
  }, []);
  const [initialRuntime] = useState(readBotRuntimePersistence);
  const [threads, setThreads] = useState<Record<string, BotThread>>(() =>
    Object.fromEntries(
      Object.entries(initialRuntime).map(([id, state]) => [
        id,
        { ...emptyThread(), ...state.thread },
      ])
    )
  );
  const [botActivity, setBotActivity] = useState<
    Record<
      string,
      {
        unread: boolean;
        preview?: string;
        updatedAt?: string;
      }
    >
  >({});
  const [activeByProfile, setActiveByProfile] = useState<Record<string, string>>({});
  const [infoByProfile, setInfoByProfile] = useState<Record<string, BotInfoState>>({});
  const [infoRevision, setInfoRevision] = useState(0);
  const [drawerTab, setDrawerTab] = useState<BotInfoTab | null>(initialDrawerTab);
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [catalogError, setCatalogError] = useState<string | null>(null);
  const refreshWhenReady = useRef(false);
  const waitingForGateway = useRef(false);
  const { readSnapshot, wakeReads } = useBotReadRecovery();
  const [connectionEpoch, setConnectionEpoch] = useState(0);
  const connectionGeneration = useRef(0);
  const [streamError, setStreamError] = useState<string | null>(null);
  const [pendingProfiles, setPendingProfiles] = useState<string[]>([]);
  const [interactiveBySession, setInteractiveBySession] = useState<
    Record<string, BotInteractiveRuntimeState>
  >(() =>
    Object.fromEntries(
      Object.entries(initialRuntime).map(([id, state]) => [id, state.interactiveState])
    )
  );
  const interactiveRef = useRef(interactiveBySession);
  const mounted = useRef(false);
  const lifetime = useRef(0);
  const refreshGeneration = useRef(0);
  const catalogRead = useRef<AbortController | null>(null);
  useEffect(() => () => catalogRead.current?.abort(), [api, runtime]);
  const selectionGeneration = useRef(0);
  const selectedRef = useRef<string | null | undefined>(undefined);
  const selectedCardRef = useRef<BotCardView | null>(null);
  const sessionsRef = useRef<BotSession[]>([]);
  const profilesRef = useRef(profiles);
  profilesRef.current = profiles;
  const threadsRef = useRef(threads);
  const runningWrites = useRef<Record<string, number>>({});
  const runtimeExitGeneration = useRef(0);
  const pendingEvents = useRef<BotHostEvent[]>([]);
  const replayEvent = useRef<((event: BotHostEvent) => void) | null>(null);
  const activeRef = useRef<Record<string, string>>({});
  const infoRef = useRef<Record<string, BotInfoState>>({});
  const infoWatermarkRef = useRef<Record<string, number>>({});
  const infoReads = useRef(new Map<string, number>());
  const staleInfo = useRef(new Set<string>());
  const submitting = useRef(new Set<string>());
  const steerEntries = useRef(new Map<string, BotSteerEntry>());
  const [steerRevision, setSteerRevision] = useState(0);
  const wakeSteering = useCallback(() => setSteerRevision((revision) => revision + 1), []);
  const stoppingSteer = useRef(new Map<string, string>());
  const cliPromptTargets = useRef(new Map<string, BotPromptTarget>());
  const startingPrompts = useRef(new Map<string, BotPromptTarget>());
  const deletingProfiles = useRef(new Set<string>());
  const deletedProfiles = useRef(new Set<string>());
  const localProfiles = useRef(new Map<string, BotProfile>());
  const hasProfileSnapshot = useRef(false);
  const counter = useRef(0);
  const retrySubscription = useRef<(() => void) | null>(null);
  const streamAvailable = useRef(false);
  const current = useCallback((epoch: number) => mounted.current && lifetime.current === epoch, []);
  const invalidateInfo = useCallback((profile?: string | null) => {
    const keys =
      profile === undefined
        ? new Set([...Object.keys(infoRef.current), ...infoReads.current.keys()])
        : [botProfileKey(profile)];
    for (const key of keys) {
      infoWatermarkRef.current[key] = (infoWatermarkRef.current[key] ?? 0) + 1;
      staleInfo.current.add(key);
      infoReads.current.delete(key);
    }
    setInfoRevision((value) => value + 1);
  }, []);
  const { updateBotAppearance, randomizeBotAppearance } = useBotAppearanceActions({
    selectedCardRef,
  });

  const liveUpdatedAt = useRef<Record<string, number>>({});
  const updateThread = useCallback((id: string, update: (thread: BotThread) => BotThread) => {
    if (!mounted.current) return;
    const previous = threadsRef.current[id] ?? emptyThread();
    let next = update(previous);
    if (
      next.running &&
      (!previous.running ||
        next.revision !== previous.revision ||
        next.draft !== previous.draft ||
        next.draftReasoning !== previous.draftReasoning ||
        next.draftToolSteps !== previous.draftToolSteps ||
        next.activeToolIds !== previous.activeToolIds)
    )
      liveUpdatedAt.current[id] = Date.now();
    if (next.running !== previous.running)
      runningWrites.current[id] = (runningWrites.current[id] ?? 0) + 1;
    if (!next.activeToolIds?.length && next.activeToolLabel !== undefined)
      next = { ...next, activeToolLabel: undefined };
    persistBotRuntimeThread(id, next);
    threadsRef.current = {
      ...threadsRef.current,
      [id]: next,
    };
    setThreads(threadsRef.current);
  }, []);
  const {
    acceptCatalog,
    freshCatalog,
    disconnectedClaims,
    disconnectHistory,
    recoverHistory,
    expireHistoryRead,
    syncCliThread,
    bindSession,
    loadHistory,
    prefetchHistory,
    prefetchedHistory,
    invalidateHistory,
    historyReads,
    dirtyHistory,
    sessionClaims,
    chiefSessionIdRef,
    companionSessionIdRef,
  } = useBotHistoryLoader({
    api,
    readSnapshot,
    mounted,
    lifetime,
    current,
    languageRef,
    selectedCardRef,
    sessionsRef,
    threadsRef,
    runningWrites,
    activeRef,
    refreshGeneration,
    setSessions,
    setLoading,
    updateThread,
    setActiveByProfile,
  });
  const markBotActivity = useCallback((key: string, preview?: string, timestamp?: string) => {
    setBotActivity((previous) => ({
      ...previous,
      [key]: {
        ...previous[key],
        unread: selectedCardRef.current?.id !== key,
        ...(preview?.trim() ? { preview } : {}),
        ...(timestamp ? { updatedAt: timestamp } : {}),
      },
    }));
  }, []);
  const listedBotSessionId = useCallback(
    (card: BotCardView) =>
      card.sessionId ??
      selectBotThread(
        sessionsRef.current,
        card.profile,
        card.kind === 'group',
        !!chatEditsRef.current.archives[card.id]?.length
      )?.sessionId,
    []
  );
  const selectBot = useCallback(
    (card: BotCardView) => {
      const profile = normalizeProfileId(card.profile);
      if (card.profile !== profile) card = { ...card, profile };
      const previousCard = selectedCardRef.current;
      if (
        previousCard &&
        (previousCard.id !== card.id || previousCard.sessionId !== card.sessionId)
      ) {
        const previousId = activeRef.current[previousCard.id];
        if (previousId && historyReads.current.has(previousId))
          invalidateHistory(previousId, false);
      }
      selectedRef.current = profile;
      selectedCardRef.current = card;
      setBotActivity((previous) =>
        previous[card.id]?.unread
          ? { ...previous, [card.id]: { ...previous[card.id], unread: false } }
          : previous
      );
      selectionGeneration.current += 1;
      setSelectedProfile(profile);
      setSelectedCardId(card.id);
      setError(null);
      const cliId = cliThreadKey(card.id);
      const previousId = activeRef.current[card.id];
      const oriaCoreId = oriaCoreRunFor(api, card.id);
      const liveId = cliBotRuntime.getThread(cliId).running
        ? cliId
        : previousId && threadsRef.current[previousId]?.running
          ? previousId
          : oriaCoreId && threadsRef.current[oriaCoreId]?.running
            ? oriaCoreId
            : undefined;
      if (liveId) {
        bindSession(card.id, liveId);
        if (liveId === cliId) syncCliThread(liveId);
        else if (
          !threadsRef.current[liveId]?.loaded ||
          prefetchedHistory.current.has(liveId) ||
          disconnectedClaims.current.has(liveId)
        )
          void loadHistory(liveId, true);
        return;
      }
      if (readBotBackendConfig(profile).engine !== 'oriaCore') {
        bindSession(card.id, cliId);
        syncCliThread(cliId);
        return;
      }
      const id = listedBotSessionId(card) ?? activeRef.current[card.id];
      if (!id || !api) return;
      bindSession(card.id, id);
      const thread = threadsRef.current[id];
      if (
        thread?.loading ||
        (thread?.loaded && !dirtyHistory.current.has(id) && !prefetchedHistory.current.has(id))
      )
        return;
      void loadHistory(id, true);
    },
    [
      api,
      bindSession,
      dirtyHistory,
      disconnectedClaims,
      historyReads,
      invalidateHistory,
      listedBotSessionId,
      loadHistory,
      prefetchedHistory,
      syncCliThread,
    ]
  );
  const selectProfile = useCallback(
    (profile: string | null) => {
      profile = normalizeProfileId(profile);
      const card = projectBotCards({ profiles, sessions: sessionsRef.current }).find(
        (value) => value.id === botProfileKey(profile)
      );
      selectBot(
        card ?? {
          id: botProfileKey(profile),
          profile,
          kind: 'direct',
          displayName: profile ?? 'Oria',
          subtitle: '',
          updatedAt: null,
          running: false,
          linkedSessionCount: 0,
          linkedRoutineCount: 0,
        }
      );
    },
    [profiles, selectBot]
  );

  const refresh = useCallback(
    async (options?: { silent?: boolean }) => {
      if (!mounted.current || waitingForGateway.current) return;
      const generation = ++refreshGeneration.current;
      catalogRead.current?.abort();
      const controller = new AbortController();
      catalogRead.current = controller;
      const epoch = lifetime.current;
      const ownsRefresh = () =>
        !controller.signal.aborted && current(epoch) && generation === refreshGeneration.current;
      const writes = { ...runningWrites.current };
      const runtimeGeneration = runtimeExitGeneration.current;
      if (!options?.silent) {
        setLoading(true);
        setError(null);
        setCatalogError(null);
        retrySubscription.current?.();
        invalidateInfo();
      }
      try {
        if (!api) throw new Error(stringsRef.current.unavailable);
        const readCatalog = <T>(read: () => Promise<T>) =>
          readBridgeStatus(
            () => readSnapshot(read, ownsRefresh),
            CATALOG_READ_TIMEOUT_MS,
            controller.signal
          );
        const [names, loadedSessions, catalog] = await Promise.all([
          readCatalog(() => api.listProfiles()),
          readCatalog(() => api.listSessions({ archived: 'include' })),
          api.getProfileCatalog ? readCatalog(api.getProfileCatalog).catch(() => null) : null,
        ]);
        if (!ownsRefresh()) return;
        // listProfiles deliberately excludes Default; the public catalog includes it.
        const seenProfiles = new Set<string | null>();
        const catalogProfiles: BotProfile[] = (
          catalog?.profiles ?? [
            { profile: null, name: 'Default' },
            ...names.map((name) => ({ profile: name, name })),
          ]
        )
          .map((entry) => ({ ...entry, profile: normalizeProfileId(entry.profile) }))
          .filter((entry) => {
            if (seenProfiles.has(entry.profile)) return false;
            seenProfiles.add(entry.profile);
            return true;
          });
        // Canonicalize boundary receipts before any projection or thread comparison.
        const canonicalSessions = acceptCatalog(
          loadedSessions.map((session) => ({
            ...session,
            profile: normalizeProfileId(session.profile),
          }))
        );
        deletedProfiles.current.forEach((profile) => {
          if (!catalogProfiles.some((entry) => entry.profile === profile))
            deletedProfiles.current.delete(profile);
        });
        catalogProfiles.forEach((profile) => {
          if (profile.profile) localProfiles.current.delete(profile.profile);
        });
        const loadedProfiles = [...catalogProfiles, ...localProfiles.current.values()].filter(
          (profile) => !profile.profile || !deletedProfiles.current.has(profile.profile)
        );
        const activeIds = new Set(Object.values(activeRef.current));
        const nextSessions = options?.silent
          ? [
              ...canonicalSessions,
              ...sessionsRef.current.filter(
                (session) =>
                  activeIds.has(session.sessionId) &&
                  !canonicalSessions.some((next) => next.sessionId === session.sessionId)
              ),
            ]
          : canonicalSessions;
        sessionsRef.current = nextSessions;
        setSessions(nextSessions);
        if (runtimeGeneration === runtimeExitGeneration.current)
          for (const session of canonicalSessions) {
            const running = (session as BotSession & { running?: boolean }).running;
            // Idle, unopened rows already have the empty thread's state. Creating
            // one per row clones the entire thread table and evicts real history.
            if (running === false && !threadsRef.current[session.sessionId]) continue;
            if (
              typeof running === 'boolean' &&
              (writes[session.sessionId] ?? 0) === (runningWrites.current[session.sessionId] ?? 0)
            )
              updateThread(session.sessionId, (thread) => ({
                ...thread,
                ...(() => {
                  const key = botProfileKey(session.profile);
                  const recent =
                    Date.now() -
                      (liveUpdatedAt.current[session.sessionId] ??
                        (Date.parse(session.updatedAt ?? '') || 0)) <
                    30000;
                  const busy =
                    submitting.current.has(key) ||
                    startingPrompts.current.has(key) ||
                    pendingSubmissions.get(api)?.has(session.sessionId);
                  const evidence =
                    thread.activeToolIds?.length ||
                    thread.draft ||
                    thread.draftReasoning ||
                    thread.draftToolSteps?.length;
                  return !running && thread.running && (busy || (recent && evidence))
                    ? {}
                    : {
                        running,
                        ...(!running ? { activeToolIds: [], ...clearBotStreamDraft() } : {}),
                      };
                })(),
              }));
          }
        setProfiles(loadedProfiles);
        profilesRef.current = loadedProfiles;
        hasProfileSnapshot.current = true;
        refreshWhenReady.current = false;
        setCatalogError(null);
        const cards = projectBotCards({ profiles: loadedProfiles, sessions: nextSessions });
        const preferredId = selectedCardRef.current?.id ?? initialCardId.current;
        initialCardId.current = null;
        const next = cards.find((card) => card.id === preferredId) ?? cards[0];
        const discoveredThread =
          next && !submitting.current.has(next.id) && listedBotSessionId(next);
        if (
          next &&
          (!options?.silent ||
            next.id !== selectedCardRef.current?.id ||
            (discoveredThread && discoveredThread !== activeRef.current[next.id]))
        )
          selectBot(next);
        else if (next) selectedCardRef.current = next;
        else {
          selectedRef.current = undefined;
          selectedCardRef.current = null;
          setSelectedProfile(undefined);
          setSelectedCardId(null);
        }
        recoverHistory(canonicalSessions);
        const queued = pendingEvents.current;
        pendingEvents.current = [];
        queued
          .filter((event) => nextSessions.some((session) => session.sessionId === event.session_id))
          .forEach((event) => replayEvent.current?.(event));
      } catch (cause) {
        if (ownsRefresh()) {
          refreshWhenReady.current = true;
          if (!options?.silent || !hasProfileSnapshot.current || !freshCatalog.current)
            setCatalogError(formatBotUserError(cause, languageRef.current));
        }
      } finally {
        if (ownsRefresh()) setLoading(false);
        if (catalogRead.current === controller) catalogRead.current = null;
        controller.abort();
      }
    },
    [
      acceptCatalog,
      api,
      current,
      freshCatalog,
      invalidateInfo,
      listedBotSessionId,
      readSnapshot,
      recoverHistory,
      selectBot,
      updateThread,
    ]
  );

  const canReadApprovals = useCallback(
    (id: string) =>
      !!freshCatalog.current &&
      !disconnectedClaims.current.has(id) &&
      !sessionClaims.current.has(id) &&
      !prefetchedHistory.current.has(id) &&
      !id.startsWith('cli-bot:'),
    [disconnectedClaims, freshCatalog, prefetchedHistory, sessionClaims]
  );
  const { handleInteractiveEvent, hydrateApprovals, resolveSessionApproval, updateInteractive } =
    useBotInteractiveEvents({
      canReadApprovals,
      connectionGeneration,
      languageRef,
      runtime,
      mounted,
      lifetime,
      current,
      sessionsRef,
      profilesRef,
      refresh,
      interactiveRef,
      setInteractiveBySession,
      invalidateHistory,
      markBotActivity,
    });

  const { handleRuntimeExit } = useBotRuntimeStream({
    api,
    runtime,
    mounted,
    lifetime,
    current,
    languageRef,
    stringsRef,
    sessionsRef,
    profilesRef,
    threadsRef,
    refreshGeneration,
    setSessions,
    updateThread,
    refresh,
    invalidateInfo,
    runningWrites,
    counter,
    runtimeExitGeneration,
    interactiveRef,
    setThreads,
    setInteractiveBySession,
    setStreamError,
    historyReads,
    sessionClaims,
    retrySubscription,
    streamAvailable,
    replayEvent,
    pendingEvents,
    handleInteractiveEvent,
    updateInteractive,
    invalidateHistory,
    loadHistory,
    markBotActivity,
  });

  useEffect(() => {
    const sync = () => {
      void refresh({ silent: true });
    };
    // Initial window focus must not supersede an in-flight catalog load.
    // Explicit profile changes still invalidate the initial snapshot.
    const unsubscribe = runtime?.onProfilesChanged?.(sync);
    if (!loading) window.addEventListener('focus', sync);
    return () => {
      unsubscribe?.();
      window.removeEventListener('focus', sync);
    };
  }, [loading, refresh, runtime]);

  useEffect(
    () =>
      cliBotRuntime.subscribe((id) => {
        if (!mounted.current) return;
        syncCliThread(id);
        const last = cliBotRuntime.getThread(id).messages.at(-1);
        markBotActivity(
          id.slice('cli-bot:'.length),
          botPreviewText(last, language),
          new Date().toISOString()
        );
      }),
    [markBotActivity, syncCliThread, language]
  );

  useEffect(() => {
    for (const card of projectBotCards({ profiles, sessions })) {
      const id = cliThreadKey(card.id);
      const snapshot = cliBotRuntime.getThread(id);
      if (snapshot.engine || snapshot.messages.length) syncCliThread(id);
    }
  }, [profiles, sessions, syncCliThread]);

  const historyWarmupInFlight = useRef<Promise<void> | null>(null);
  // Only the first two previews bypass idle scheduling, even if the catalog refreshes.
  const immediatePreviews = useRef(historyWarmup === 'startup' ? 2 : 0);
  const catalogReady = !!freshCatalog.current;
  useEffect(() => {
    if (
      !catalogReady ||
      loading ||
      !api?.prefetchHistoryWindow ||
      sessions.length === 0 ||
      !isMainWorkspaceWindow()
    )
      return;
    const listedProfiles = new Set(profiles.map(({ profile }) => profile));
    const localSessions = new Map(
      sessions
        .filter((session) => session.source === 'desktop')
        .map((s) => [s.sessionId, s.profile])
    );
    const sessionIds = new Set<string>();
    for (const card of projectBotCards({ profiles, sessions })) {
      if (
        card.id === selectedCardRef.current?.id ||
        !listedProfiles.has(card.profile) ||
        readBotBackendConfig(card.profile).engine !== 'oriaCore'
      )
        continue;
      const id = listedBotSessionId(card);
      if (!id || localSessions.get(id) !== card.profile) continue;
      sessionIds.add(id);
      if (sessionIds.size === 10) break;
    }
    const queue = sessionIds.values();
    const controller = new AbortController();
    let cancelIdle: (() => void) | undefined;
    const scheduleNext = () => {
      if (controller.signal.aborted) return;
      const pending = historyWarmupInFlight.current;
      if (pending) {
        void pending.then(scheduleNext);
        return;
      }
      const { value: id, done } = queue.next();
      if (done) return;
      const run = () => {
        cancelIdle = undefined;
        const request = prefetchHistory(id, controller.signal);
        historyWarmupInFlight.current = request;
        void request.then(() => {
          historyWarmupInFlight.current = null;
          scheduleNext();
        });
      };
      if (immediatePreviews.current > 0) {
        immediatePreviews.current--;
        run();
      } else if (typeof window.requestIdleCallback === 'function') {
        const handle = window.requestIdleCallback(run, { timeout: 1800 });
        cancelIdle = () => window.cancelIdleCallback(handle);
      } else {
        const handle = window.setTimeout(run, 150);
        cancelIdle = () => window.clearTimeout(handle);
      }
    };
    // Let foreground effects claim their sessions first (including the Chief relay).
    queueMicrotask(scheduleNext);
    return () => {
      controller.abort();
      cancelIdle?.();
    };
  }, [api, catalogReady, listedBotSessionId, loading, prefetchHistory, profiles, sessions]);

  const durableThreadKey = useCallback((id: string) => {
    return sessionsRef.current.find((session) => session.sessionId === id)?.storedSessionId ?? id;
  }, []);

  const clearContext = useCallback(async (): Promise<boolean> => {
    const card = selectedCardRef.current;
    if (!card || card.kind !== 'direct' || deletingProfiles.current.has(card.profile ?? ''))
      return false;
    const key = card.id;
    const id = activeRef.current[key];
    const archiveSession = api?.setSessionArchived;
    const currentContext = id && !id.startsWith('cli-bot:') ? id : undefined;
    const cliId = cliThreadKey(key);
    const liveId = oriaCoreRunFor(api, key);
    const thread = threadsRef.current[id];
    const interaction = interactiveRef.current[id];
    if (
      submitting.current.has(key) ||
      steerEntries.current.has(key) ||
      thread?.running ||
      thread?.loading ||
      interaction?.pendingPrompt ||
      interaction?.pendingApprovals.length ||
      cliBotRuntime.getThread(cliId).running ||
      (liveId && threadsRef.current[liveId]?.running)
    )
      return false;

    const divider = botContextDivider();
    if (readBotBackendConfig(card.profile).engine !== 'oriaCore') {
      if (!cliBotRuntime.archiveContext(cliId, divider)) return false;
      bindSession(key, cliId);
      syncCliThread(cliId);
      return true;
    }
    if (currentContext && (!archiveSession || !thread?.loaded)) return false;
    const previous = chatEditsRef.current.archives[key] ?? [];
    if (!currentContext && previous.length) return true;

    const epoch = lifetime.current;
    const durableId = currentContext ? durableThreadKey(currentContext) : divider.id;
    submitting.current.add(key);
    setPendingProfiles([...submitting.current]);
    try {
      if (currentContext && archiveSession) await archiveSession(currentContext, true);
      const alive = current(epoch);
      const next = alive ? chatEditsRef.current : readBotChatEdits();
      const edits = {
        ...next,
        archives: {
          ...next.archives,
          [key]: [...new Set([...(next.archives[key] ?? []), durableId])],
        },
      };
      if (!alive) {
        writeBotChatEdits(edits);
        return true;
      }
      updateChatEdits(edits);
      if (currentContext) {
        expireHistoryRead(currentContext);
        ++refreshGeneration.current;
        setLoading(false);
        sessionsRef.current = sessionsRef.current.map((session) =>
          session.sessionId === currentContext ? { ...session, archived: true } : session
        );
        setSessions(sessionsRef.current);
      }
      if (id && activeRef.current[key] === id) {
        const active = { ...activeRef.current };
        delete active[key];
        activeRef.current = active;
        setActiveByProfile(active);
      }
      if (selectedCardRef.current?.id === key) setError(null);
      return true;
    } catch {
      if (current(epoch) && selectedCardRef.current?.id === key)
        setError(
          language === 'zh'
            ? '清空当前上下文失败，请重试。'
            : 'Could not clear active context. Try again.'
        );
      return false;
    } finally {
      submitting.current.delete(key);
      if (current(epoch)) setPendingProfiles([...submitting.current]);
    }
  }, [
    api,
    bindSession,
    current,
    durableThreadKey,
    expireHistoryRead,
    language,
    syncCliThread,
    updateChatEdits,
  ]);

  const deleteMessage = useCallback(
    (messageId: string, archivedId?: string) => {
      const key = selectedCardRef.current?.id;
      if (!key) return;
      const next = chatEditsRef.current;
      if (archivedId && !next.archives[key]?.includes(archivedId)) return;
      const id = archivedId
        ? (sessionsRef.current.find((session) => session.storedSessionId === archivedId)
            ?.sessionId ?? archivedId)
        : activeRef.current[key];
      if (!id) return;
      const message = threadsRef.current[id]?.messages.find((item) => item.id === messageId);
      if (!message || message.pending || message.kind === 'context-archive') return;
      const durableId = archivedId ?? durableThreadKey(id);
      const identity = botMessageIdentity(message);
      const hidden = next.hidden[durableId] ?? [];
      if (hidden.includes(identity)) return;
      updateChatEdits({ ...next, hidden: { ...next.hidden, [durableId]: [...hidden, identity] } });
    },
    [durableThreadKey, updateChatEdits]
  );

  const sendToBot = useCallback(
    async (
      target: BotPromptTarget,
      input: string,
      attachments: readonly BotAttachment[],
      canDispatch: () => boolean = () => true,
      storedAttachmentIds: readonly string[] = [],
      fixedSubmissionId?: string
    ): Promise<boolean> => {
      const { key, profile, direct, backend } = target;
      if (
        !mounted.current ||
        !canDispatch() ||
        submitting.current.has(key) ||
        deletingProfiles.current.has(profile ?? '')
      )
        return false;
      if (backend.engine !== 'oriaCore') {
        const id = cliThreadKey(key);
        cliPromptTargets.current.set(key, target);
        bindSession(key, id);
        if (selectedCardRef.current?.id === key) setError(null);
        const sending = cliBotRuntime.send(id, {
          profile,
          text: input,
          backend: { ...backend, engine: backend.engine },
          botKey: key,
          attachments,
        });
        syncCliThread(id);
        return sending;
      }
      if (!api || !streamAvailable.current || !freshCatalog.current) return false;
      let id = target.sessionId;
      if (id && threadsRef.current[id]?.running) return false;
      submitting.current.add(key);
      startingPrompts.current.set(key, target);
      setPendingProfiles([...submitting.current]);
      const epoch = lifetime.current;
      const localId = `local:${++counter.current}`;
      const connection = connectionGeneration.current;
      const canSend = () =>
        current(epoch) && connection === connectionGeneration.current && canDispatch();
      let submitted = false;
      try {
        const needsClaim = (sessionId: string) =>
          !threadsRef.current[sessionId]?.loaded ||
          prefetchedHistory.current.has(sessionId) ||
          disconnectedClaims.current.has(sessionId);
        if (id && needsClaim(id)) await loadHistory(id, true);
        if (!canSend() || (id && needsClaim(id))) return false;
        const { text, attachmentIds: uploadedAttachmentIds } = await prepareBotPrompt(
          input,
          attachments,
          language,
          canSend
        );
        const attachmentIds = [...uploadedAttachmentIds, ...storedAttachmentIds];
        if (!canSend() || (id && threadsRef.current[id]?.running)) return false;
        if (!id) {
          const created = await api.createSession({
            workspaceKind: 'projectless',
            ...(direct ? { title: 'Bot Chat' } : {}),
            ...(profile === null ? {} : { profile }),
          });
          if (!current(epoch)) return false;
          if (normalizeProfileId(created.profile) !== normalizeProfileId(profile))
            throw new Error(stringsRef.current.profileMismatch);
          // A list request begun before this mutation cannot erase the new session.
          ++refreshGeneration.current;
          setLoading(false);
          id = created.sessionId;
          const summary: BotSession = {
            ...created,
            profile: normalizeProfileId(created.profile),
            title: direct ? 'Bot Chat' : text.slice(0, 100),
            updatedAt: new Date().toISOString(),
            parentSessionId: null,
            pinned: false,
            source: 'desktop',
            archived: false,
            semanticArchive: null,
          };
          sessionsRef.current = [...sessionsRef.current, summary];
          setSessions(sessionsRef.current);
          bindSession(key, id);
        }
        if (!canSend() || threadsRef.current[id]?.running) return false;
        target.sessionId = id;
        const pending = pendingSubmissions.get(api) ?? new Map<string, PendingBotSubmission>();
        pendingSubmissions.set(api, pending);
        const draft = JSON.stringify([text, attachmentIds]);
        let submission = pending.get(id);
        const retry = submission?.draft === draft;
        if (submission?.draft !== draft) {
          const devices =
            direct && !text.trimStart().startsWith('/')
              ? await readBoundDeviceContext(profile, deviceSnapshot.current.get(profile))
              : undefined;
          if (!canSend() || threadsRef.current[id]?.running) return false;
          const isChief = profile === null || profile.toLowerCase() === 'default';
          const capabilities =
            direct && isChief && !text.trimStart().startsWith('/')
              ? await readBotCapabilityManifestFast(
                  profilesRef.current.flatMap((bot) => (bot.profile ? [bot.profile] : []))
                ).catch(() => undefined)
              : undefined;
          if (!canSend() || threadsRef.current[id]?.running) return false;
          submission = {
            draft,
            submissionId: fixedSubmissionId ?? crypto.randomUUID(),
            wireText: botShellPromptWithContext(
              text,
              profile,
              direct,
              profilesRef.current,
              language,
              devices,
              capabilities
            ),
          };
          pending.set(id, submission);
        }
        if (activeRef.current[key] !== id) bindSession(key, id);
        sessionsRef.current = sessionsRef.current.map((session) =>
          session.sessionId === id ? { ...session, updatedAt: new Date().toISOString() } : session
        );
        setSessions(sessionsRef.current);
        if (!oriaCoreRunOwners.has(api)) oriaCoreRunOwners.set(api, new Map());
        oriaCoreRunOwners.get(api)!.set(key, id);
        updateThread(id, (thread) => ({
          ...thread,
          loaded: true,
          revision: thread.revision + 1,
          interruptedTurn: undefined,
          error: null,
          running: true,
          activeToolIds: [],
          ...clearBotStreamDraft(),
          messages: [...thread.messages, { id: localId, role: 'user', text, pending: true }],
        }));
        invalidateHistory(id, false);
        invalidateInfo(profile);
        submitted = true;
        await bindBotPermissionSession(
          key,
          id,
          runtime ?? window.electronAPI?.oriaCore,
          submission.submissionId
        );
        if (!canSend()) throw new Error('Bot submission expired before dispatch.');
        const lastDisposition = await submitWithReceipt(
          api,
          {
            sessionId: id,
            submissionId: submission.submissionId,
            text: submission.wireText,
            ...(backend.engineeringStrictMode ? { engineeringStrictMode: true as const } : {}),
            ...(attachmentIds.length ? { attachmentIds } : {}),
          },
          retry,
          canSend
        );
        if (pending.get(id) === submission) pending.delete(id);
        if (!current(epoch)) return false;
        if (lastDisposition === 'completed') {
          // The completion may have arrived before the missing acknowledgement.
          // Replace the optimistic row from canonical history, never start a new turn.
          if (threadsRef.current[id]?.messages.some((row) => row.id === localId)) {
            completeBotPermissionSession(id);
            updateThread(id, (thread) => ({
              ...thread,
              running: false,
              activeToolIds: [],
              ...clearBotStreamDraft(),
              messages: thread.messages.filter((row) => row.id !== localId),
            }));
          }
          invalidateHistory(id, false);
          await loadHistory(id, true);
          return true;
        }
        updateThread(id, (thread) => ({
          ...thread,
          messages: thread.messages.map((message) =>
            message.id === localId ? { ...message, pending: false } : message
          ),
        }));
        return true;
      } catch (cause) {
        if (id && submitted) completeBotPermissionSession(id);
        if (current(epoch) && (submitted || canDispatch())) {
          // Recover ownership for the user's next retry. Never reinterpret a
          // refused or unconfirmed write as permission to send a second time.
          if (
            id &&
            submitted &&
            canSend() &&
            /(?:^|: )session_not_found$/i.test(rawErrorText(cause))
          ) {
            const session = sessionsRef.current.find((entry) => entry.sessionId === id);
            if (session) disconnectedClaims.current.set(id, session);
          }
          if (id)
            updateThread(id, (thread) => ({
              ...thread,
              running: false,
              activeToolIds: [],
              messages: thread.messages.filter((message) => message.id !== localId),
              error: formatBotUserError(cause, languageRef.current),
            }));
          else if (selectedCardRef.current?.id === key)
            setError(formatBotUserError(cause, languageRef.current));
        }
        return false;
      } finally {
        submitting.current.delete(key);
        startingPrompts.current.delete(key);
        if (current(epoch)) setPendingProfiles([...submitting.current]);
      }
    },
    [
      api,
      bindSession,
      current,
      deviceSnapshot,
      disconnectedClaims,
      freshCatalog,
      invalidateHistory,
      invalidateInfo,
      language,
      loadHistory,
      prefetchedHistory,
      runtime,
      syncCliThread,
      updateThread,
    ]
  );

  const livePromptSession = useCallback(
    (key: string) => {
      const cliId = cliThreadKey(key);
      if (cliBotRuntime.getThread(cliId).running) return cliId;
      return [oriaCoreRunFor(api, key), activeRef.current[key]].find(
        (id) => id && !id.startsWith('cli-bot:') && threadsRef.current[id]?.running
      );
    },
    [api]
  );

  const sendPrompt = useCallback(
    async (input: string, attachments: readonly BotAttachment[] = []): Promise<boolean> => {
      const profile = selectedRef.current;
      const card = selectedCardRef.current;
      const direct = card?.kind === 'direct';
      if (input.trim() === '/clear' && direct) return clearContext();
      if (!mounted.current || profile === undefined || (!input.trim() && !attachments.length))
        return false;
      const key = card?.id ?? botProfileKey(profile);
      if (deletingProfiles.current.has(profile ?? '')) return false;
      const stoppingId = stoppingSteer.current.get(key);
      if (stoppingId && threadsRef.current[stoppingId]?.running) return false;
      stoppingSteer.current.delete(key);
      const existing = steerEntries.current.get(key);
      if (existing?.failed) return false;
      const liveId = livePromptSession(key);
      const starting = startingPrompts.current.get(key);
      const backend = readBotBackendConfig(profile);
      const cli = cliBotRuntime.getThread(cliThreadKey(key));
      const liveBackend = liveId
        ? liveId.startsWith('cli-bot:') && cli.engine
          ? (cliPromptTargets.current.get(key)?.backend ?? { ...backend, engine: cli.engine })
          : { ...backend, engine: 'oriaCore' as const }
        : backend;
      if (existing || liveId || starting) {
        const target = existing?.target ??
          starting ?? { key, profile, direct, backend: liveBackend, sessionId: liveId };
        if (target.backend.engine !== 'oriaCore' && attachments.length) return false;
        const queue = enqueueSteerMessage(
          existing?.queue,
          { text: input, attachments },
          Date.now()
        );
        if (existing) existing.queue = queue;
        else steerEntries.current.set(key, { target, queue });
        wakeSteering();
        return true;
      }
      let sessionId: string | undefined = activeRef.current[key];
      if (sessionId === cliThreadKey(key)) {
        sessionId =
          card?.sessionId ??
          selectBotThread(
            sessionsRef.current,
            profile,
            !direct,
            !!chatEditsRef.current.archives[key]?.length
          )?.sessionId;
      }
      if (
        backend.engine === 'oriaCore' &&
        sessionId &&
        activeRef.current[key] === sessionId &&
        !threadsRef.current[sessionId]?.loaded
      )
        return false;
      return sendToBot({ key, profile, direct, backend, sessionId }, input, attachments);
    },
    [clearContext, livePromptSession, sendToBot, wakeSteering]
  );
  const resolveSessionIdForBot = useCallback((card: BotCardView): string | undefined => {
    const activeId = activeRef.current[card.id];
    if (activeId && activeId !== cliThreadKey(card.id)) return activeId;
    return (
      card.sessionId ??
      selectBotThread(
        sessionsRef.current,
        card.profile,
        false,
        !!chatEditsRef.current.archives[card.id]?.length
      )?.sessionId
    );
  }, []);
  const sendHandoff = useCallback(
    (botId: string, text: string, receiptId: string, sessionOverride?: string) => {
      const card = projectBotCards({
        profiles: profilesRef.current,
        sessions: sessionsRef.current,
      }).find((entry) => entry.id === botId && entry.kind === 'direct');
      // Re-check at submit time: a candidate can change after the recipient list was offered.
      // False covers a definite refusal or an unconfirmed dispatch, never a receipt.
      if (!card) return Promise.resolve(false);
      const backend = readBotBackendConfig(card.profile);
      if (backend.engine !== 'oriaCore') return Promise.resolve(false);
      const sessionId =
        sessionOverride && sessionsRef.current.some((entry) => entry.sessionId === sessionOverride)
          ? sessionOverride
          : resolveSessionIdForBot(card);
      return sendToBot(
        {
          key: card.id,
          profile: card.profile,
          direct: true,
          backend,
          sessionId,
        },
        text,
        [],
        undefined,
        [],
        receiptId
      );
    },
    [resolveSessionIdForBot, sendToBot]
  );

  const flushSteering = useCallback(() => {
    if (!mounted.current) return;
    const epoch = lifetime.current;
    const now = Date.now();
    let wakeAt = Infinity;
    for (const [key, entry] of steerEntries.current) {
      if (
        entry.dispatching ||
        entry.failed ||
        submitting.current.has(key) ||
        deletingProfiles.current.has(entry.target.profile ?? '')
      )
        continue;
      const { target, queue } = entry;
      const id = target.backend.engine === 'oriaCore' ? target.sessionId : cliThreadKey(key);
      const running = !!(id && threadsRef.current[id]?.running);
      const interaction = id ? interactiveRef.current[id] : undefined;
      if (interaction?.pendingPrompt || interaction?.pendingApprovals.length) continue;
      const steer =
        running &&
        !entry.checkpointOnly &&
        target.backend.engine === 'oriaCore' &&
        !queue.pendingSteerMessages.some((message) => message.attachments.length)
          ? api?.steer
          : undefined;
      if ((running && !steer) || (livePromptSession(key) && !running)) continue;
      if (now < queue.quietUntil) {
        wakeAt = Math.min(wakeAt, queue.quietUntil);
        continue;
      }
      const batch = queue.pendingSteerMessages;
      const { text, attachments } = coalesceSteerMessages(batch);
      const isCurrent = () => current(epoch) && steerEntries.current.get(key) === entry;
      entry.dispatching = true;
      void (async () => {
        try {
          if (steer && id) {
            const receipt = await steer({ sessionId: id, text });
            if (!isCurrent()) return;
            if (!receipt.accepted) {
              entry.checkpointOnly = true;
              return;
            }
          } else if (
            !(await sendToBot({ ...target, sessionId: id }, text, attachments, isCurrent))
          ) {
            if (isCurrent()) entry.failed = true;
            return;
          }
          if (isCurrent()) entry.queue = acknowledgeSteerMessages(entry.queue, batch);
        } catch (cause) {
          if (!isCurrent()) return;
          // Only fall back automatically when the host could not accept the steer.
          const error = rawErrorText(cause);
          if (
            /method not found|invalid params|invalid_params|unsupported_control|does not support steer|execution_not_ready|stale_(?:execution_)?generation/i.test(
              error
            )
          ) {
            entry.checkpointOnly = true;
          } else {
            entry.failed = true;
            if (id)
              updateThread(id, (thread) => ({
                ...thread,
                error: formatBotUserError(cause, languageRef.current),
              }));
          }
        } finally {
          if (isCurrent()) {
            entry.dispatching = false;
            if (!entry.queue.pendingSteerMessages.length) steerEntries.current.delete(key);
            wakeSteering();
          }
        }
      })();
    }
    return wakeAt;
  }, [api, current, livePromptSession, sendToBot, updateThread, wakeSteering]);

  useEffect(() => {
    const next = flushSteering();
    if (next === undefined || !Number.isFinite(next)) return;
    const timer = setTimeout(wakeSteering, Math.max(0, next - Date.now()));
    return () => clearTimeout(timer);
  }, [flushSteering, interactiveBySession, pendingProfiles, steerRevision, threads, wakeSteering]);

  const stopBotTurn = useCallback(
    async (key: string, id?: string) => {
      const cleared = steerEntries.current.delete(key);
      if (cleared) wakeSteering();
      if (!id || (cleared && !threadsRef.current[id]?.running)) return cleared;
      stoppingSteer.current.set(key, id);
      const epoch = lifetime.current;
      try {
        if (id.startsWith('cli-bot:')) {
          const stopped = await cliBotRuntime.stop(id);
          if (!stopped) stoppingSteer.current.delete(key);
          return stopped;
        }
        if (!api?.interrupt) throw new Error(t.unsupported);
        const receipt = await api.interrupt(id);
        if (!receipt.accepted) throw new Error(receipt.reason);
        // Final text/status still comes from the terminal message.complete event.
        return true;
      } catch (cause) {
        stoppingSteer.current.delete(key);
        if (current(epoch))
          updateThread(id, (thread) => ({
            ...thread,
            error: formatBotUserError(cause, languageRef.current),
          }));
        return false;
      }
    },
    [api, current, t.unsupported, updateThread, wakeSteering]
  );

  const stopTurn = useCallback(async () => {
    const profile = selectedRef.current;
    if (profile === undefined) return false;
    const key = selectedCardRef.current?.id ?? botProfileKey(profile);
    return stopBotTurn(key, livePromptSession(key) ?? activeRef.current[key]);
  }, [livePromptSession, stopBotTurn]);

  const clearDeletedBotState = useCallback(
    (card: BotCardView, profile: string) => {
      steerEntries.current.delete(card.id);
      cliPromptTargets.current.delete(card.id);
      stoppingSteer.current.delete(card.id);
      const next = chatEditsRef.current;
      const { [card.id]: archivedIds, ...archives } = next.archives;
      const hidden = { ...next.hidden };
      for (const id of [...(archivedIds ?? []), cliThreadKey(card.id)]) delete hidden[id];
      for (const session of sessionsRef.current)
        if (session.profile === profile)
          delete hidden[session.storedSessionId ?? session.sessionId];
      updateChatEdits({ archives, hidden });
    },
    [updateChatEdits]
  );
  const { createBot, deleteBot, toggleRoutine, creating } = useBotManagementActions({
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
  });

  const backgroundInfoRead = useRef<Promise<void> | null>(null);
  useEffect(() => {
    if (!api || !catalogReady) return;
    let snapshots = botInfoSnapshots.get(api);
    if (!snapshots) botInfoSnapshots.set(api, (snapshots = new Map()));
    const cache = snapshots;
    const loadInfo = (profile: string | null) => {
      const key = botProfileKey(profile);
      if (!freshCatalog.current || infoReads.current.has(key)) return;
      const local = infoRef.current[key];
      if (
        !staleInfo.current.delete(key) &&
        local &&
        !local.loading &&
        !Object.keys(local.errors).length
      )
        return;
      const cached = local?.loading ? undefined : (local ?? cache.get(key));
      const epoch = lifetime.current;
      const watermark = (infoWatermarkRef.current[key] ?? 0) + 1;
      infoWatermarkRef.current[key] = watermark;
      infoReads.current.set(key, watermark);
      const value = cached ?? emptyInfo(true);
      infoRef.current = { ...infoRef.current, [key]: value };
      setInfoByProfile(infoRef.current);
      const ownsInfo = () =>
        current(epoch) &&
        infoWatermarkRef.current[key] === watermark &&
        infoReads.current.get(key) === watermark;
      const { getHubMemoryStatus, listHubCronJobs, getStarmapGraph } = api;
      return Promise.allSettled([
        getHubMemoryStatus ? readSnapshot(() => getHubMemoryStatus({ profile }), ownsInfo) : null,
        listHubCronJobs ? readSnapshot(() => listHubCronJobs({ profile }), ownsInfo) : null,
        getStarmapGraph
          ? readSnapshot(() => getStarmapGraph({ profile }), ownsInfo).then((result) => {
              if (normalizeProfileId(result.profile) !== normalizeProfileId(profile))
                throw new Error(stringsRef.current.profileMismatch);
              return result.graph.memory;
            })
          : null,
      ]).then(([memory, routines, memories]) => {
        if (!ownsInfo()) return;
        infoReads.current.delete(key);
        const next: BotInfoState = {
          loading: false,
          memory: memory.status === 'fulfilled' ? memory.value : (cached?.memory ?? null),
          memories: memories.status === 'fulfilled' ? memories.value : (cached?.memories ?? null),
          routines:
            routines.status === 'fulfilled'
              ? (routines.value?.map((job) => ({
                  id: job.id,
                  profile,
                  name: job.name || job.id,
                  detail: job.scheduleDisplay ?? job.schedule?.display ?? '',
                  updatedAt: job.lastRunAt,
                  enabled: job.enabled,
                  state: job.state,
                  nextRunAt: job.nextRunAt,
                  lastStatus: job.lastStatus,
                  lastError: job.lastError,
                  lastDeliveryError: job.lastDeliveryError ?? null,
                  deliver: job.deliver,
                })) ?? null)
              : (cached?.routines ?? null),
          errors: {
            ...(memory.status === 'rejected'
              ? { memory: formatBotUserError(memory.reason, languageRef.current) }
              : {}),
            ...(memories.status === 'rejected'
              ? { memory: formatBotUserError(memories.reason, languageRef.current) }
              : {}),
            ...(routines.status === 'rejected'
              ? { routines: formatBotUserError(routines.reason, languageRef.current) }
              : {}),
          },
        };
        cache.set(key, next);
        infoRef.current = { ...infoRef.current, [key]: next };
        setInfoByProfile(infoRef.current);
      });
    };
    if (
      historyWarmup !== 'startup' ||
      !(api.getHubMemoryStatus || api.listHubCronJobs || api.getStarmapGraph)
    ) {
      for (const { profile } of profiles) void loadInfo(profile);
      return;
    }

    // These inventories cost three reads per profile. Give an open drawer
    // priority and let all other profiles share a single background slot.
    const queue = profiles.filter(({ profile }) => {
      if (profile === selectedProfile && (drawerTab === 'memory' || drawerTab === 'routines')) {
        void loadInfo(profile);
        return false;
      }
      const key = botProfileKey(profile);
      const local = infoRef.current[key];
      return (
        !infoReads.current.has(key) &&
        (!local ||
          local.loading ||
          staleInfo.current.has(key) ||
          Object.keys(local.errors).length > 0)
      );
    });
    let cancelled = false;
    let cancelIdle: (() => void) | undefined;
    const schedule = () => {
      if (cancelled || !queue.length) return;
      const pending = backgroundInfoRead.current;
      if (pending) {
        void pending.then(schedule);
        return;
      }
      const start = () => {
        cancelIdle = undefined;
        if (cancelled) return;
        const entry = queue.shift();
        if (!entry) return;
        const read = loadInfo(entry.profile);
        if (!read) {
          schedule();
          return;
        }
        backgroundInfoRead.current = read;
        void read.then(() => {
          if (backgroundInfoRead.current === read) backgroundInfoRead.current = null;
          schedule();
        });
      };
      if (typeof window.requestIdleCallback === 'function') {
        const id = window.requestIdleCallback(start, { timeout: 1500 });
        cancelIdle = () => window.cancelIdleCallback?.(id);
      } else {
        const id = window.setTimeout(start, 100);
        cancelIdle = () => window.clearTimeout(id);
      }
    };
    schedule();
    return () => {
      cancelled = true;
      cancelIdle?.();
    };
  }, [
    api,
    catalogReady,
    current,
    freshCatalog,
    profiles,
    infoRevision,
    drawerTab,
    historyWarmup,
    readSnapshot,
    selectedProfile,
  ]);

  const selectedKey = selectedCardId;
  const activeStreamError =
    selectedProfile !== undefined && readBotBackendConfig(selectedProfile).engine !== 'oriaCore'
      ? null
      : streamError;
  const infoKey = selectedProfile === undefined ? null : botProfileKey(selectedProfile);
  const activeSessionId = selectedKey ? (activeByProfile[selectedKey] ?? null) : null;
  const activeDurableSessionId = useMemo(() => {
    if (!activeSessionId) return null;
    return (
      sessions.find((session) => session.sessionId === activeSessionId)?.storedSessionId ??
      activeSessionId
    );
  }, [activeSessionId, sessions]);
  const activeHistoryPrefetched =
    !!activeSessionId && prefetchedHistory.current.has(activeSessionId);
  const liveThread = activeSessionId ? (threads[activeSessionId] ?? emptyThread()) : emptyThread();
  const hiddenMessages = activeSessionId
    ? chatEdits.hidden[durableThreadKey(activeSessionId)]
    : undefined;
  const thread = useMemo(
    () =>
      hiddenMessages?.length
        ? {
            ...liveThread,
            messages: liveThread.messages.filter(
              (message) => !hiddenMessages.includes(botMessageIdentity(message))
            ),
          }
        : liveThread,
    [hiddenMessages, liveThread]
  );
  const archivedContexts = useMemo(
    () =>
      (selectedKey ? (chatEdits.archives[selectedKey] ?? []) : []).map((id) => {
        const archive = sessions.find(
          (session) => session.storedSessionId === id || session.sessionId === id
        );
        const publicId = archive?.sessionId ?? id;
        const hidden = chatEdits.hidden[id] ?? [];
        return {
          id,
          sessionId: publicId,
          workspace: archive?.cwd,
          messages: (threads[publicId]?.messages ?? []).filter(
            (message) => !hidden.includes(botMessageIdentity(message))
          ),
        };
      }),
    [chatEdits, selectedKey, sessions, threads]
  );
  const hasBotDraft = useMemo(
    () =>
      [
        thread.draft,
        ...thread.messages
          .filter((message) => message.role === 'assistant')
          .map((message) => message.text),
      ].some((text) =>
        parseBotInteractiveCards(text).some((segment) => segment.type === 'bot-draft')
      ),
    [thread.draft, thread.messages]
  );
  const resolveApproval = useCallback(
    (id: string) => resolveSessionApproval(activeSessionId, id),
    [activeSessionId, resolveSessionApproval]
  );
  useEffect(() => {
    if (!runtime?.onEvent || runtime === api) return;
    const epoch = lifetime.current;
    let unsubscribe: (() => void) | undefined;
    try {
      unsubscribe = runtime.onEvent((event) => {
        if (current(epoch)) {
          if (event.type === 'host.runtime-exit')
            handleRuntimeExit(event.session_id, isReconnectingExit(event));
          else handleInteractiveEvent(event);
        } else persistDetachedEvent(event, false, true, stringsRef.current.runtimeEnded);
      });
    } catch {
      // The conversation stream owns the user-visible subscription error and retry action.
    }
    return () => {
      if (hasLiveBotRuntimeWork(threadsRef, interactiveRef)) {
        retainBotRuntimeSubscription(unsubscribe);
      } else {
        unsubscribe?.();
      }
    };
  }, [api, runtime, current, handleInteractiveEvent, handleRuntimeExit]);
  useEffect(() => {
    const statusApi = runtime?.onStatus ? runtime : window.electronAPI?.oriaCore;
    if (!statusApi?.onStatus) return;
    const epoch = lifetime.current;
    let unsubscribe: (() => void) | undefined;
    try {
      unsubscribe = statusApi.onStatus((status) => {
        if (current(epoch)) {
          if (status.state === 'ready') {
            waitingForGateway.current = false;
            wakeReads();
            if (refreshWhenReady.current) {
              refreshWhenReady.current = false;
              if (!hasProfileSnapshot.current) setLoading(true);
              // Keep the event subscription and user actions intact. Only
              // re-read the catalog and reclaim sessions that still belong to it.
              void refresh({ silent: true });
            }
            return;
          }
          if (
            ['starting', 'restarting', 'crashed', 'stopping', 'stopped', 'invalid'].includes(
              status.state
            )
          ) {
            ++refreshGeneration.current;
            catalogRead.current?.abort();
            waitingForGateway.current = true;
            refreshWhenReady.current = true;
            disconnectHistory();
            invalidateInfo();
            backgroundInfoRead.current = null;
            wakeReads();
            // Cached history remains readable while the new connection reclaims each session.
            setConnectionEpoch(++connectionGeneration.current);
            setLoading(
              !hasProfileSnapshot.current && ['starting', 'restarting'].includes(status.state)
            );
          }
        }
        if (!['crashed', 'restarting', 'stopped', 'invalid'].includes(status.state)) return;
        // A failed attach probe can change the reason while the same recovery
        // is still in progress. Only a terminal state warrants an error.
        const reconnecting = status.state === 'restarting';
        if (current(epoch)) handleRuntimeExit(undefined, reconnecting);
        else persistRuntimeExit(stringsRef.current.runtimeEnded, undefined, reconnecting);
      });
    } catch {
      // The conversation stream still handles hosts without runtime status subscriptions.
    }
    return () => {
      if (hasLiveBotRuntimeWork(threadsRef, interactiveRef, false))
        retainBotRuntimeSubscription(unsubscribe);
      else unsubscribe?.();
    };
  }, [
    api,
    runtime,
    current,
    disconnectHistory,
    handleRuntimeExit,
    invalidateInfo,
    refresh,
    wakeReads,
  ]);
  const activeSessionEpoch =
    activeSessionId &&
    catalogReady &&
    thread.loaded &&
    !activeHistoryPrefetched &&
    !disconnectedClaims.current.has(activeSessionId)
      ? connectionEpoch
      : null;
  useEffect(() => {
    if (!activeSessionId || activeSessionEpoch === null) return;
    let cancelled = false;
    void hydrateApprovals(activeSessionId, () => cancelled);
    return () => {
      cancelled = true;
    };
  }, [activeSessionId, activeSessionEpoch, hydrateApprovals]);
  const { modelState, setBotModel } = useBotModelSettings({
    api,
    connectionGeneration,
    readSnapshot,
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
    readsEnabled: catalogReady && (!activeSessionId || activeSessionEpoch !== null),
    drawerTab,
    hasBotDraft,
  });
  const projectedCards = useMemo(
    () =>
      projectBotCards({
        profiles,
        sessions,
        routines: Object.values(infoByProfile).flatMap((value) => value.routines ?? []),
        runningSessionIds: Object.keys(threads).filter((id) => threads[id].running),
        previews: Object.fromEntries(
          Object.entries(threads).flatMap(([id, value]) => {
            const last = value.messages.at(-1);
            const preview = value.draft || botPreviewText(last, language);
            return preview ? [[id, preview]] : [];
          })
        ),
      }),
    [profiles, sessions, infoByProfile, threads, language]
  );
  const companion = {
    api,
    sessionsRef,
    threadsRef,
    activeRef,
    language,
    profiles,
    sessions,
    threads,
    activeByProfile,
    chatEdits,
    pendingProfiles,
    interactiveBySession,
    chiefSessionIdRef,
    companionSessionIdRef,
    streamAvailable,
    submitting,
    loadHistory,
    durableThreadKey,
    livePromptSession,
    selectBot,
    sendToBot,
    stopBotTurn,
  } satisfies BotShellCompanionOptions;
  const cards: BotShellCardView[] = projectedCards.map((card) => {
    const activity = botActivity[card.id];
    const recentActivity =
      activity?.updatedAt &&
      Date.parse(activity.updatedAt) >= (Date.parse(card.updatedAt ?? '') || 0);
    const delegated = Object.values(interactiveBySession).some((state) =>
      state.tasks.some(
        (task) =>
          task.toolName === 'message_agent' &&
          (task.value.status === 'dispatched' || task.value.status === 'running') &&
          resolveTaskBotTarget(projectedCards, task.value.target)?.id === card.id
      )
    );
    const cliThread = threads[cliThreadKey(card.id)];
    const oriaCoreId = oriaCoreRunFor(api, card.id);
    const oriaCoreRunning = !!(oriaCoreId && threads[oriaCoreId]?.running);
    const cliBacked =
      !!cliThread?.running ||
      (!oriaCoreRunning && readBotBackendConfig(card.profile).engine !== 'oriaCore');
    const running = cliBacked ? !!cliThread?.running : card.running || delegated || oriaCoreRunning;
    const appearance = getBotAppearance(appearanceSlug(card));
    const linked = sessions.filter((session) =>
      card.sessionId
        ? session.sessionId === card.sessionId
        : session.profile === card.profile && (card.kind === 'group' || !isBotGroup(session))
    );
    const sessionId =
      card.sessionId ??
      activeByProfile[card.id] ??
      selectBotThread(linked, card.profile, card.kind === 'group')?.sessionId;
    const awaitingApproval = linked.some(
      (session) => !!interactiveBySession[session.sessionId]?.pendingApprovals.length
    );
    const executingThread = linked
      .map((session) => threads[session.sessionId])
      .find((value) => value?.running && value.activeToolIds?.length);
    const motionState = botThreadMotionState(
      cliBacked ? cliThread : (executingThread ?? (sessionId ? threads[sessionId] : undefined)),
      !cliBacked && awaitingApproval,
      running,
      card.kind === 'group'
    );
    return {
      ...card,
      running,
      unread: activity?.unread ?? false,
      ...(recentActivity && activity.preview ? { subtitle: activity.preview } : {}),
      ...(recentActivity ? { updatedAt: activity.updatedAt } : {}),
      appearance,
      motionState,
      displayName: appearance.displayName ?? card.displayName,
    };
  });
  const pendingSteerCount = selectedKey
    ? (steerEntries.current.get(selectedKey)?.queue.pendingSteerMessages.length ?? 0)
    : 0;
  return {
    companion,
    cards: filterBotCards(cards, search, scope),
    allCards: cards,
    totalBots: cards.length,
    selectedBot: cards.find((card) => card.id === selectedCardId) ?? null,
    selectedProfile,
    selectProfile,
    selectBot,
    scope,
    setScope,
    activeSessionId,
    activeDurableSessionId,
    activeHistoryPrefetched,
    activeSessionEpoch,
    onAnswer: api?.respond,
    workspace: sessions.find((session) => session.sessionId === activeSessionId)?.cwd,
    pendingApprovals: activeSessionId
      ? (interactiveBySession[activeSessionId]?.pendingApprovals ?? [])
      : [],
    interactiveState: activeSessionId ? interactiveBySession[activeSessionId] : undefined,
    taskRecoveries: activeSessionId
      ? (interactiveBySession[activeSessionId]?.tasks.map((task) => task.value) ?? [])
      : [],
    resolveApproval,
    thread,
    search,
    setSearch,
    loading,
    error: error ?? catalogError ?? activeStreamError,
    refresh,
    retryConversation: () => {
      if (selectedCardRef.current) selectBot(selectedCardRef.current);
    },
    sendPrompt,
    sendHandoff,
    resolveSessionIdForBot,
    pendingSteerCount,
    clearContext: selectedCardRef.current?.kind === 'direct' ? clearContext : undefined,
    deleteMessage,
    archivedContexts,
    stopTurn,
    createBot,
    deleteBot,
    creating,
    canCreateBot: !!(runtime?.createProfile ?? api?.createProfile),
    running:
      thread.running ||
      pendingSteerCount > 0 ||
      (!!selectedKey && pendingProfiles.includes(selectedKey)),
    motionState: botThreadMotionState(
      thread,
      !!(activeSessionId && interactiveBySession[activeSessionId]?.pendingApprovals.length),
      thread.running || (!!selectedKey && pendingProfiles.includes(selectedKey)),
      selectedCardRef.current?.kind === 'group',
      thread.error || error || catalogError || activeStreamError
    ),
    drawerTab,
    setDrawerTab,
    updateBotAppearance,
    randomizeBotAppearance,
    modelState,
    setBotModel,
    refreshInfo: selectedProfile === undefined ? undefined : () => invalidateInfo(selectedProfile),
    toggleRoutine: window.electronAPI?.oriaCore ? toggleRoutine : undefined,
    info:
      infoKey && !selectedCardRef.current?.sessionId
        ? (infoByProfile[infoKey] ??
          (api && botInfoSnapshots.get(api)?.get(infoKey)) ??
          emptyInfo(!!api && profiles.some(({ profile }) => botProfileKey(profile) === infoKey)))
        : emptyInfo(),
    archives: sessions.filter(
      (session) =>
        session.profile === selectedProfile &&
        (session.archived || session.semanticArchive) &&
        (selectedCardRef.current?.sessionId
          ? session.sessionId === selectedCardRef.current.sessionId
          : selectedCardRef.current?.kind === 'group' || !isBotGroup(session))
    ),
  };
}
