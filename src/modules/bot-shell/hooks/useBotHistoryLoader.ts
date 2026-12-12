import { useCallback, useRef, type Dispatch, type RefObject, type SetStateAction } from 'react';
import { formatBotUserError } from '../model/botErrorFormatting';
import { cliBotRuntime } from '../model/cliBotRuntime';
import { projectBotHistory } from '../model/botProjection';
import { reconcileBotSnapshot } from '../model/botTimeline';
import type {
  BotCardView,
  BotOriaCoreApi,
  BotLanguage,
  BotSession,
  BotSessionClaim,
  BotThread,
} from '../model/types';
import { CHIEF_KEY, rawErrorText } from './botShellRuntimeHelpers';
import { transientReadFailure, type BotSnapshotReader } from './useBotReadRecovery';

interface BotHistoryLoaderOptions {
  api: BotOriaCoreApi | undefined;
  mounted: RefObject<boolean>;
  lifetime: RefObject<number>;
  current: (epoch: number) => boolean;
  readSnapshot: BotSnapshotReader;
  languageRef: RefObject<BotLanguage>;
  selectedCardRef: RefObject<BotCardView | null>;
  sessionsRef: RefObject<BotSession[]>;
  threadsRef: RefObject<Record<string, BotThread>>;
  runningWrites: RefObject<Record<string, number>>;
  activeRef: RefObject<Record<string, string>>;
  refreshGeneration: RefObject<number>;
  setSessions: Dispatch<SetStateAction<BotSession[]>>;
  setLoading: Dispatch<SetStateAction<boolean>>;
  updateThread: (id: string, update: (thread: BotThread) => BotThread) => void;
  setActiveByProfile: Dispatch<SetStateAction<Record<string, string>>>;
}

function sameSession(previous: BotSession, entry: BotSession) {
  return (
    entry.sessionId === previous.sessionId &&
    entry.profile === previous.profile &&
    entry.storedSessionId === previous.storedSessionId
  );
}

export function useBotHistoryLoader({
  api,
  mounted,
  lifetime,
  current,
  readSnapshot,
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
}: BotHistoryLoaderOptions) {
  const dirtyHistory = useRef(new Set<string>());
  // A warm page can render immediately. Selection still claims the session and reads full history.
  const prefetchedHistory = useRef(new Set<string>());
  const historyGeneration = useRef<Record<string, number>>({});
  const historyWatermarkRef = useRef<Record<string, number>>({});
  const historyReads = useRef(new Map<string, number>());
  const historySettlements = useRef(new Map<string, Promise<void>>());
  const sessionClaims = useRef(new Map<string, BotSessionClaim>());
  const disconnectedClaims = useRef(new Map<string, BotSession>());
  // The display list may retain rows absent from a silent refresh. Only the
  // actual host response may authorize reattachment after a disconnect.
  const freshCatalog = useRef<BotSession[] | null>([]);
  const recoveryErrors = useRef(new Map<string, string>());

  const prefetchHistory = useCallback(
    async (id: string, signal: AbortSignal) => {
      if (
        !api?.prefetchHistoryWindow ||
        signal.aborted ||
        !mounted.current ||
        !freshCatalog.current
      )
        return;
      const catalog = freshCatalog.current;
      if (!catalog.some((entry) => entry.sessionId === id)) return;
      const thread = threadsRef.current[id];
      if (thread?.loaded || historyReads.current.has(id)) return;
      const epoch = lifetime.current;
      const watermark = historyWatermarkRef.current[id];
      // A stuck optional IPC must not block all subsequent local previews.
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timeout = Promise.withResolvers<undefined>();
      const cancel = () => timeout.resolve(undefined);
      signal.addEventListener('abort', cancel, { once: true });
      try {
        timer = setTimeout(cancel, 5000);
        const page = await Promise.race([
          api.prefetchHistoryWindow({ sessionId: id }),
          timeout.promise,
        ]);
        if (
          !page ||
          signal.aborted ||
          !current(epoch) ||
          freshCatalog.current !== catalog ||
          historyWatermarkRef.current[id] !== watermark ||
          threadsRef.current[id] !== thread
        )
          return;
        const messages = projectBotHistory(page.messages);
        prefetchedHistory.current.add(id);
        updateThread(id, (value) => ({
          ...value,
          ...reconcileBotSnapshot(messages, value, value.messages),
          loaded: true,
          loading: false,
        }));
      } catch {
        // Selection can still load history through the foreground path.
      } finally {
        clearTimeout(timer);
        signal.removeEventListener('abort', cancel);
      }
    },
    [api, current, lifetime, mounted, threadsRef, updateThread]
  );

  const expireHistoryRead = useCallback(
    (id: string) => {
      historyWatermarkRef.current[id] = (historyWatermarkRef.current[id] ?? 0) + 1;
      historyReads.current.delete(id);
      if (threadsRef.current[id]?.loading)
        updateThread(id, (thread) => ({ ...thread, loading: false }));
    },
    [threadsRef, updateThread]
  );
  const disconnectHistory = useCallback(() => {
    // The host drops ownership on disconnect. Neither a pending activation nor
    // a late "not found" from the previous connection can establish ownership.
    sessionClaims.current.clear();
    freshCatalog.current = null;
    for (const id of historyReads.current.keys()) expireHistoryRead(id);
    for (const session of sessionsRef.current) {
      const id = session.sessionId;
      if (!threadsRef.current[id] || id.startsWith('cli-bot:')) continue;
      if (!disconnectedClaims.current.has(id)) disconnectedClaims.current.set(id, session);
      dirtyHistory.current.add(id);
    }
  }, [expireHistoryRead, sessionsRef, threadsRef]);
  const acceptCatalog = useCallback(
    (catalog: BotSession[]) => {
      // A public ID can be reused. Do not project another Profile's row onto
      // the cached transcript, or complete an obsolete in-flight activation.
      const matching = catalog.filter((entry) => {
        const original = disconnectedClaims.current.get(entry.sessionId);
        return !original || sameSession(original, entry);
      });
      if (disconnectedClaims.current.size) {
        const ids = new Set(matching.map((entry) => entry.sessionId));
        for (const id of disconnectedClaims.current.keys()) {
          if (ids.has(id)) continue;
          sessionClaims.current.delete(id);
          if (historyReads.current.has(id)) expireHistoryRead(id);
        }
      }
      freshCatalog.current = matching;
      return matching;
    },
    [expireHistoryRead]
  );
  const syncCliThread = useCallback(
    (id: string) => {
      const snapshot = cliBotRuntime.getThread(id);
      updateThread(id, (thread) => ({
        ...thread,
        ...snapshot,
        error: snapshot.error ? formatBotUserError(snapshot.error, languageRef.current) : null,
        loaded: true,
        loading: false,
        draft: '',
        activeToolIds: [],
        revision: thread.revision + 1,
      }));
    },
    [languageRef, updateThread]
  );
  const bindSession = useCallback(
    (key: string, id: string) => {
      const previous = activeRef.current[key];
      if (previous && previous !== id && historyReads.current.has(previous))
        expireHistoryRead(previous);
      activeRef.current = { ...activeRef.current, [key]: id };
      setActiveByProfile(activeRef.current);
    },
    [activeRef, expireHistoryRead, setActiveByProfile]
  );
  const loadHistory = useCallback(
    async (id: string, activate = false): Promise<void> => {
      if (!api || !mounted.current) return;
      if (!freshCatalog.current) {
        // Selection may change while the gateway or its replacement list is pending.
        const session = sessionsRef.current.find((entry) => entry.sessionId === id);
        if (session && !disconnectedClaims.current.has(id))
          disconnectedClaims.current.set(id, session);
        return;
      }
      if (historyReads.current.has(id)) return historySettlements.current.get(id);
      const disconnected = disconnectedClaims.current.get(id);
      if (disconnected && !freshCatalog.current.some((entry) => sameSession(disconnected, entry)))
        return;
      const watermark = (historyWatermarkRef.current[id] ?? 0) + 1;
      historyWatermarkRef.current[id] = watermark;
      historyReads.current.set(id, watermark);
      const settled = Promise.withResolvers<void>();
      historySettlements.current.set(id, settled.promise);
      const epoch = lifetime.current;
      const ownsRead = () =>
        current(epoch) &&
        historyWatermarkRef.current[id] === watermark &&
        historyReads.current.get(id) === watermark;
      const revision = threadsRef.current[id]?.revision ?? 0;
      const write = runningWrites.current[id];
      const initial = !threadsRef.current[id]?.loaded;
      const recovering = !!disconnected;
      const keepSnapshot = recovering && !initial && !prefetchedHistory.current.has(id);
      const atRead = threadsRef.current[id]?.messages ?? [];
      const generation = historyGeneration.current[id] ?? 0;
      const shouldActivate = activate || recovering || prefetchedHistory.current.has(id);
      let raced = false;
      let claim = sessionClaims.current.get(id);
      const freshClaim = !claim;
      let activating = shouldActivate || !!claim;
      const priorFailure = recoveryErrors.current.get(id);
      if (activate && (!keepSnapshot || priorFailure))
        updateThread(id, (value) => ({
          ...value,
          loading: !value.loaded && value.messages.length === 0,
          error: keepSnapshot
            ? value.error === priorFailure
              ? null
              : value.error
            : value.interruptedTurn
              ? value.error
              : null,
        }));
      try {
        // An expired snapshot must not cancel or duplicate an outstanding ownership claim.
        if (shouldActivate && !claim) {
          claim = readSnapshot(
            () => api.activateSession(id),
            () =>
              current(epoch) &&
              sessionClaims.current.get(id) === claim &&
              historyReads.current.has(id),
            'claim'
          );
          sessionClaims.current.set(id, claim);
        }
        const activation = claim ? await claim : undefined;
        activating = false;
        if (!ownsRead()) return;
        if (claim && sessionClaims.current.get(id) === claim) sessionClaims.current.delete(id);
        // The catalog predates reattachment. A newer stream event wins over both reads.
        if (
          freshClaim &&
          (recovering || threadsRef.current[id]?.interruptedTurn) &&
          typeof activation?.running === 'boolean' &&
          runningWrites.current[id] === write
        ) {
          updateThread(id, (value) => ({
            ...value,
            running: activation.running,
            error:
              activation.running && value.error === value.interruptedTurn?.notice
                ? null
                : value.error,
          }));
        }
        const history = await readSnapshot(() => api.getHistory(id), ownsRead);
        if (!ownsRead()) return;
        disconnectedClaims.current.delete(id);
        recoveryErrors.current.delete(id);
        updateThread(id, (value) => {
          raced = value.revision !== revision;
          if (raced && !initial && value.running) return { ...value, loading: false };
          // A reconnect can return an empty snapshot before history catches up.
          // The interrupted tail is local evidence, not a confirmed completion.
          const durable = projectBotHistory(history);
          const snapshot =
            (keepSnapshot || value.interruptedTurn) && !durable.length
              ? undefined
              : reconcileBotSnapshot(durable, value, atRead);
          // Once the new owner confirms an idle turn, check durable history
          // before concluding that the preserved partial really was interrupted.
          const interrupted = snapshot ? snapshot.interruptedTurn : value.interruptedTurn;
          const unresolved =
            interrupted?.reconnecting &&
            activation?.running === false &&
            !value.running &&
            !raced &&
            runningWrites.current[id] === write;
          prefetchedHistory.current.delete(id);
          if (generation === (historyGeneration.current[id] ?? 0)) dirtyHistory.current.delete(id);
          return {
            ...value,
            ...snapshot,
            ...(unresolved
              ? {
                  interruptedTurn: { ...interrupted, reconnecting: false },
                  error: value.error ?? interrupted.notice,
                }
              : {}),
            loaded: true,
            loading: false,
            historyRevision: (value.historyRevision ?? 0) + 1,
          };
        });
      } catch (cause) {
        const ownsClaim = claim && sessionClaims.current.get(id) === claim;
        if (ownsClaim) sessionClaims.current.delete(id);
        const rawMessage = rawErrorText(cause);
        if (
          activating &&
          current(epoch) &&
          (ownsClaim || ownsRead()) &&
          !threadsRef.current[id]?.messages.length &&
          /\b(?:not_found|storage_unavailable)\b|session not found/i.test(rawMessage)
        ) {
          // An in-flight list request may still contain the stale session.
          ++refreshGeneration.current;
          setLoading(false);
          sessionsRef.current = sessionsRef.current.filter((session) => session.sessionId !== id);
          setSessions(sessionsRef.current);
          activeRef.current = Object.fromEntries(
            Object.entries(activeRef.current).filter(([, activeId]) => activeId !== id)
          );
          setActiveByProfile(activeRef.current);
          dirtyHistory.current.delete(id);
          updateThread(id, (value) => ({ ...value, loading: false, error: null }));
          expireHistoryRead(id);
        } else if (activate && ownsRead() && (!keepSnapshot || !transientReadFailure(cause))) {
          const message = formatBotUserError(cause, languageRef.current);
          if (keepSnapshot) recoveryErrors.current.set(id, message);
          updateThread(id, (value) => ({
            ...value,
            loading: false,
            error: keepSnapshot ? (value.error ?? message) : message,
          }));
        }
      } finally {
        const latest = ownsRead();
        if (latest) historyReads.current.delete(id);
        if (historySettlements.current.get(id) === settled.promise)
          historySettlements.current.delete(id);
        settled.resolve();
        if (
          latest &&
          !threadsRef.current[id]?.running &&
          (raced || generation !== (historyGeneration.current[id] ?? 0))
        )
          void loadHistory(id);
      }
    },
    [
      activeRef,
      api,
      current,
      expireHistoryRead,
      languageRef,
      lifetime,
      mounted,
      readSnapshot,
      refreshGeneration,
      runningWrites,
      sessionsRef,
      setActiveByProfile,
      setLoading,
      setSessions,
      threadsRef,
      updateThread,
    ]
  );
  const chiefSessionIdRef = useRef<string | undefined>(undefined);
  const companionSessionIdRef = useRef<string | undefined>(undefined);
  const recoverHistory = useCallback(
    (catalog: BotSession[]) => {
      const card = selectedCardRef.current;
      const visible = new Set([
        card && activeRef.current[card.id],
        chiefSessionIdRef.current,
        companionSessionIdRef.current,
      ]);
      for (const id of visible) {
        if (!id) continue;
        const previous = disconnectedClaims.current.get(id);
        // A silent list can retain cached rows. Only fresh, matching identities
        // may be reactivated, never a stale row or a different Profile's session.
        if (!previous || !catalog.some((entry) => sameSession(previous, entry))) continue;
        void loadHistory(id, true);
      }
    },
    [activeRef, loadHistory, selectedCardRef]
  );
  const invalidateHistory = useCallback(
    (id: string, reload = true) => {
      dirtyHistory.current.add(id);
      historyGeneration.current[id] = (historyGeneration.current[id] ?? 0) + 1;
      expireHistoryRead(id);
      const card = selectedCardRef.current;
      if (
        reload &&
        (id === chiefSessionIdRef.current ||
          id === companionSessionIdRef.current ||
          id === activeRef.current[CHIEF_KEY] ||
          (card && activeRef.current[card.id] === id)) &&
        !threadsRef.current[id]?.running &&
        !threadsRef.current[id]?.loading
      )
        void loadHistory(id);
    },
    [activeRef, expireHistoryRead, loadHistory, selectedCardRef, threadsRef]
  );

  return {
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
  };
}
