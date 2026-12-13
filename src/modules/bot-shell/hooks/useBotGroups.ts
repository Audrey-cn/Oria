import { readBotSessionSelection, writeBotSessionSelection } from '../model/botSessionSelection';
import { formatBotUserError } from '../model/botErrorFormatting';
import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  PublicOriaCoreGroupApi,
  PublicOriaCoreGroupCapabilities,
} from '../../../types/electron-api-oria-core';
import type {
  BotGroupContext,
  BotGroupCreateInput,
  BotGroupEvent,
  BotGroupRoom,
  BotGroupState,
  BotGroupTask,
} from '../model/groupTypes';
import type { BotLanguage } from '../model/types';
import { groupStrings } from '../model/groupStrings';
import {
  groupConvergencePrompt,
  groupSupervisorIsOpen,
  isGroupSupervisorDispatch,
  nextGroupSupervisorDispatch,
  observedGroupToolSource,
} from '../model/groupConvergence';
import {
  buildGoalGrillPrompt,
  buildStrategyPivotPrompt,
  createGroupGoal,
  evaluateGroupStagnation,
  GROUP_GOAL_CHANGE_EVENT,
  GROUP_GOAL_STORAGE_KEY,
  hydrateGroupGoalsFromHost,
  readGroupGoal,
  removeGroupGoal,
  saveGroupGoal,
  setGroupGoalStageStatus,
  type GroupGoalActions,
  type GroupGoalRecord,
  type GroupGoalStageStatus,
} from '../model/groupGoalState';

export interface BotGroupRoomSummary {
  state: BotGroupState | null;
  events?: BotGroupEvent[];
  sending: boolean;
  running: boolean;
  busy: boolean;
  error: string | null;
}

export interface BotGroupsController {
  available: boolean;
  capabilities?: PublicOriaCoreGroupCapabilities;
  groups: BotGroupRoom[];
  /** Per-room activity remains available while a different conversation is selected. */
  roomStates?: Record<string, BotGroupRoomSummary>;
  activeGroupId: string | null;
  activeGroup: BotGroupRoom | null;
  state: BotGroupState | null;
  events: BotGroupEvent[];
  /** Readiness of the selected room's log, independent of room metadata and catalog refreshes. */
  historyStatus?: 'loading' | 'ready' | 'error';
  loading: boolean;
  creating: boolean;
  sending: boolean;
  busy: boolean;
  error: string | null;
  selectGroup: (id: string | null) => void;
  refresh: () => Promise<void>;
  createGroupRoom: (
    input: BotGroupCreateInput,
    options?: { select?: boolean; onCreated?: (room: BotGroupRoom) => void }
  ) => Promise<boolean>;
  sendMessage: (
    text: string,
    threadId?: string,
    roomId?: string,
    eventId?: string
  ) => Promise<boolean>;
  stopRoom: (roomId?: string) => Promise<boolean>;
  retryTask: (task: BotGroupTask) => Promise<boolean>;
  discardTask: (task: BotGroupTask) => Promise<boolean>;
  approveTask: (
    task: BotGroupTask & { request_id: string },
    choice: 'once' | 'deny'
  ) => Promise<boolean>;
  renameRoom: (name: string) => Promise<boolean>;
  updateContext: (
    context: Pick<BotGroupContext, 'purpose' | 'notes' | 'routing' | 'lead_member_id'>
  ) => Promise<boolean>;
  updateGroupMembers: (
    roomId: string,
    patch: { add_members?: string[]; remove_members?: string[]; lead?: string | null }
  ) => Promise<boolean>;
  goalController: GroupGoalActions;
  disbandRoom: (id?: string) => Promise<boolean>;
}

type ErrorScope = 'state' | 'log' | 'action' | 'context';
interface RoomSnapshot {
  state: BotGroupState | null;
  events: BotGroupEvent[];
  cursor: number;
  historyReady: boolean;
  loading: boolean;
  convergenceReady?: boolean;
  observedToolSourceId?: string;
  errors: Partial<Record<ErrorScope, string>>;
}
const emptyRoom = (): RoomSnapshot => ({
  state: null,
  events: [],
  cursor: 0,
  historyReady: false,
  loading: false,
  errors: {},
});
const roomIsRunning = (state: BotGroupState | null | undefined): boolean =>
  !!(
    state?.driver_status?.working ||
    state?.driver_status?.member_activity?.some((activity) =>
      ['queued', 'running', 'stopping'].includes(activity.status)
    ) ||
    state?.driver_status?.pending_actions.some((action) => action.kind === 'approval')
  );
const errorText = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause));
function isGroupApiUnavailable(cause: unknown): boolean {
  const code = cause && typeof cause === 'object' && 'code' in cause ? cause.code : undefined;
  if (typeof code === 'number') return code === -32601;
  if (
    typeof code === 'string' &&
    [
      '-32601',
      'METHOD_NOT_FOUND',
      'UNSUPPORTED_METHOD',
      'METHOD_UNAVAILABLE',
      'NOT_IMPLEMENTED',
    ].includes(code.toUpperCase())
  )
    return true;
  return /\b(?:method (?:not found|unavailable|unsupported|not supported)|unknown method|no such method|unsupported rpc)\b|(?:^|\D)-32601(?:\D|$)|\b(?:hosted groups|groups(?:\.\w+)*|group api)\s+(?:(?:are|is)\s+)?(?:unavailable|unsupported|not supported)\b/i.test(
    errorText(cause)
  );
}
const newId = () => crypto.randomUUID();
const latestRoom = (previous: BotGroupRoom | undefined, next: BotGroupRoom): BotGroupRoom => {
  if (!previous) return next;
  const order =
    next.authority_epoch - previous.authority_epoch ||
    next.revision - previous.revision ||
    next.updated_at - previous.updated_at;
  return order < 0 ? previous : next;
};

/** Keep the durable log ordered even when pages or action receipts overlap. */
function mergeEvents(existing: BotGroupEvent[], incoming: BotGroupEvent[]): BotGroupEvent[] {
  const sequences = new Set<number>();
  const ids = new Set<string>();
  return [...existing, ...incoming]
    .sort((a, b) => a.seq - b.seq)
    .filter((event) => {
      if (sequences.has(event.seq) || ids.has(event.event_id)) return false;
      sequences.add(event.seq);
      ids.add(event.event_id);
      return true;
    });
}

/** Optional hosted rooms are separate from the direct Bot session controller. */
export function useBotGroups(
  language: BotLanguage = 'en'
): BotGroupsController & { watchRoom: (roomId: string | null) => void } {
  const strings = useRef(groupStrings(language));
  strings.current = groupStrings(language);
  const languageRef = useRef(language);
  languageRef.current = language;
  const api = (typeof window === 'undefined' ? undefined : window.electronAPI?.oriaCoreRuntime) as
    Partial<PublicOriaCoreGroupApi> | undefined;
  const runtime = typeof window === 'undefined' ? undefined : window.electronAPI?.oriaCoreRuntime;
  const conversationApi = typeof window === 'undefined' ? undefined : window.electronAPI?.oriaCore;
  const [available, setAvailable] = useState(false);
  const [capabilities, setCapabilities] = useState<PublicOriaCoreGroupCapabilities>();
  const [groups, setGroups] = useState<BotGroupRoom[]>([]);
  const groupsRef = useRef<BotGroupRoom[]>([]);
  const [activeGroupId, setActiveGroupId] = useState<string | null>(null);
  const [watchedRoomId, watchRoom] = useState<string | null>(null);
  const [savedGroupId] = useState(() => readBotSessionSelection('group'));
  const groupToRestore = useRef(savedGroupId);
  const selected = useRef<string | null>(null);
  const [snapshots, setSnapshots] = useState<Record<string, RoomSnapshot>>({});
  const snapshotsRef = useRef<Record<string, RoomSnapshot>>({});
  const [listLoading, setListLoading] = useState(!!api?.listGroups);
  const [listError, setListError] = useState<string | null>(null);
  const [creatingEpoch, setCreatingEpoch] = useState<number | null>(null);
  const [, setGoalRevision] = useState(0);
  const goals = useRef(new Map<string, GroupGoalRecord | null>());
  const goalConflicts = useRef(new Set<string>());
  const hostGoalConflicts = useRef(new Set<string>());
  const [, setActionRevision] = useState(0);
  const mounted = useRef(false);
  const lifetime = useRef(0);
  const selectionVersion = useRef(0);
  const listVersion = useRef(0);
  const capabilitiesVersion = useRef(0);
  const roomVersions = useRef<Record<string, number>>({});
  const listReady = useRef(false);
  const createQueueRef = useRef<Promise<void> | null>(null);
  const activeCreateCountRef = useRef(0);
  const actions = useRef(new Map<string, { kind: string; token: symbol }>());
  // A list can briefly lag a successful create or disband response.
  const localRooms = useRef(new Map<string, BotGroupRoom>());
  const disbanded = useRef(new Set<string>());
  const resumePolling = useRef(new Map<string, () => void>());
  const current = useCallback((epoch: number) => mounted.current && lifetime.current === epoch, []);
  const creating = creatingEpoch !== null && current(creatingEpoch);
  const getGoal = useCallback((id: string) => {
    if (!goals.current.has(id)) goals.current.set(id, readGroupGoal(id));
    return goals.current.get(id) ?? null;
  }, []);
  // Reapply an action to a newer version of the same goal. Replacements and
  // deletions require the user to review the new board before retrying.
  const updateGoal = useCallback(
    (
      id: string,
      edit: (goal: GroupGoalRecord | null) => GroupGoalRecord | null,
      expectedGoalId: string | null
    ) => {
      let previous = getGoal(id);
      for (let attempt = 0; attempt < 3; attempt += 1) {
        if ((previous?.goalId ?? null) !== expectedGoalId) break;
        const next = edit(previous);
        if (next === previous) {
          const latest = readGroupGoal(id);
          if (latest?.version === previous?.version && latest?.goalId === previous?.goalId)
            return previous;
          goals.current.set(id, latest);
          setGoalRevision((value) => value + 1);
          previous = latest;
          continue;
        }
        const result = next ? saveGroupGoal(next, previous) : removeGroupGoal(id, previous);
        goals.current.set(id, result.goal);
        if (result.status === 'saved') {
          if (!hostGoalConflicts.current.has(id)) goalConflicts.current.delete(id);
          setGoalRevision((value) => value + 1);
          return result.goal;
        }
        previous = result.goal;
        setGoalRevision((value) => value + 1);
      }
      goalConflicts.current.add(id);
      setGoalRevision((value) => value + 1);
      return previous;
    },
    [getGoal]
  );

  useEffect(() => {
    const sync = (event: StorageEvent) => {
      if (event.key !== GROUP_GOAL_STORAGE_KEY && event.key !== null) return;
      for (const [id, previous] of goals.current) {
        const next = readGroupGoal(id);
        // localStorage has no atomic cross-renderer CAS. If racing writes both
        // used the same version, reload the winner and make the conflict visible.
        if (
          previous &&
          next &&
          next.version <= previous.version &&
          JSON.stringify(next) !== JSON.stringify(previous)
        )
          goalConflicts.current.add(id);
        goals.current.set(id, next);
      }
      setGoalRevision((value) => value + 1);
    };
    const changed = (event: Event) => {
      const detail = (event as CustomEvent<{ roomId?: string; conflict?: boolean }>).detail;
      if (detail?.conflict && detail.roomId) {
        goalConflicts.current.add(detail.roomId);
        hostGoalConflicts.current.add(detail.roomId);
      } else if (detail?.roomId && detail.conflict === false) {
        goalConflicts.current.delete(detail.roomId);
        hostGoalConflicts.current.delete(detail.roomId);
      }
      for (const id of goals.current.keys()) goals.current.set(id, readGroupGoal(id));
      setGoalRevision((value) => value + 1);
    };
    window.addEventListener('storage', sync);
    window.addEventListener(GROUP_GOAL_CHANGE_EVENT, changed);
    void hydrateGroupGoalsFromHost();
    return () => {
      window.removeEventListener('storage', sync);
      window.removeEventListener(GROUP_GOAL_CHANGE_EVENT, changed);
    };
  }, []);

  const observeGoalTurns = useCallback(
    (id: string, events: BotGroupEvent[]) => {
      const original = getGoal(id);
      if (!original) return;
      updateGoal(
        id,
        (goal) => {
          if (!goal) return goal;
          // Legacy records have no exact cursor. Only already-finished discussions
          // predate the last saved edit; an open discussion may finish after unmount.
          const legacyBoundary = Math.max(
            0,
            ...events
              .filter((event) => {
                const time = event.created_at < 1e12 ? event.created_at * 1000 : event.created_at;
                return (
                  event.kind === 'room.activity' &&
                  ['settled', 'bounded'].includes(String(event.payload.status)) &&
                  time <= goal.updatedAt
                );
              })
              .map((event) => event.seq)
          );
          const progress = goal.logProgress ?? {
            goalBoundarySeq: 0,
            lastConsumedSeq: legacyBoundary,
            stageRevision: 0,
            consumedStageRevision: 0,
          };
          const byId = new Map(events.map((event) => [event.event_id, event]));
          const bySeq = new Map(events.map((event) => [event.seq, event]));
          const discussionId = (event: BotGroupEvent): string => {
            const explicit = event.payload.discussion_event_id;
            if (typeof explicit === 'string' && explicit) return explicit;
            const sourceSeq = Number(/^d(\d+)\.r/.exec(String(event.payload.turn_id ?? ''))?.[1]);
            const source = bySeq.get(sourceSeq);
            return source?.kind === 'message.user' ? source.event_id : '';
          };
          const attempts = new Map<
            string,
            { sourceSeq: number; events: BotGroupEvent[]; end?: BotGroupEvent }
          >();
          for (const event of events) {
            const discussion = discussionId(event);
            const source = byId.get(discussion);
            // A member terminal alone does not establish a user-triggered attempt.
            // Scheduled posts use this log format too, but do not belong to the goal.
            if (
              !source ||
              source.kind !== 'message.user' ||
              source.actor.kind !== 'user' ||
              isGroupSupervisorDispatch(source)
            )
              continue;
            const attemptId = discussion;
            const attempt = attempts.get(attemptId) ?? { sourceSeq: source.seq, events: [] };
            attempt.events.push(event);
            // The gateway may schedule more members or rounds after a member settles.
            if (
              !attempt.end &&
              event.kind === 'room.activity' &&
              ['settled', 'bounded'].includes(String(event.payload.status))
            )
              attempt.end = event;
            attempts.set(attemptId, attempt);
          }
          const normalize = (text: string) => text.trim().replace(/\s+/g, ' ');
          const committed = (attempt: { events: BotGroupEvent[]; end?: BotGroupEvent }) =>
            attempt.events
              .filter(
                (event) =>
                  event.kind === 'turn.settled' &&
                  event.payload.passed !== true &&
                  event.seq <= attempt.end!.seq
              )
              .map((event) => byId.get(String(event.payload.message_event_id ?? '')))
              .filter(
                (event): event is BotGroupEvent =>
                  !!event &&
                  event.kind === 'message.member' &&
                  attempt.events.includes(event) &&
                  typeof event.payload.text === 'string' &&
                  !!normalize(event.payload.text) &&
                  !/^\(pass\)$/i.test(normalize(event.payload.text))
              );
          const seen = new Set<string>();
          let next = goal.logProgress ? goal : { ...goal, logProgress: progress };
          for (const [attemptId, attempt] of [...attempts]
            .filter(([, value]) => value.end)
            .sort((a, b) => a[1].end!.seq - b[1].end!.seq)) {
            if (attempt.sourceSeq <= progress.goalBoundarySeq) continue;
            const messages = committed(attempt);
            const hasNewAssistantContent = messages.some(
              (message) => !seen.has(normalize(String(message.payload.text)))
            );
            messages.forEach((message) => seen.add(normalize(String(message.payload.text))));
            const end = attempt.end!;
            const cursor = next.logProgress ?? progress;
            if (end.seq <= cursor.lastConsumedSeq) continue;
            const turns = attempt.events.filter(
              (event) =>
                ['turn.failed', 'turn.settled'].includes(event.kind) &&
                event.seq <= end.seq &&
                event.payload.passed !== true &&
                !/^\(pass\)$/i.test(
                  String(
                    byId.get(String(event.payload.message_event_id ?? ''))?.payload.text ??
                      event.payload.text ??
                      ''
                  ).trim()
                )
            );
            if (turns.length) {
              const failure = turns.findLast((event) => event.kind === 'turn.failed');
              next = evaluateGroupStagnation(next, {
                runFailed: !!failure,
                noStageProgress:
                  cursor.stageRevision ===
                  (cursor.attemptStageRevisions?.[attemptId] ?? cursor.consumedStageRevision),
                hasNewAssistantContent,
                summaryText:
                  typeof failure?.payload.error === 'string' ? failure.payload.error : undefined,
              });
            }
            const attemptStageRevisions = { ...cursor.attemptStageRevisions };
            delete attemptStageRevisions[attemptId];
            next = {
              ...next,
              logProgress: {
                ...cursor,
                lastConsumedSeq: end.seq,
                lastAttemptId: attemptId,
                consumedStageRevision: turns.length
                  ? cursor.stageRevision
                  : cursor.consumedStageRevision,
                ...(cursor.attemptStageRevisions ? { attemptStageRevisions } : {}),
              },
            };
          }
          return next;
        },
        original.goalId
      );
    },
    [getGoal, updateGoal]
  );
  const publishGroups = useCallback((next: BotGroupRoom[]) => {
    groupsRef.current = next;
    setGroups(next);
  }, []);
  const patchRoom = useCallback((id: string, update: (previous: RoomSnapshot) => RoomSnapshot) => {
    snapshotsRef.current = {
      ...snapshotsRef.current,
      [id]: update(snapshotsRef.current[id] ?? emptyRoom()),
    };
    setSnapshots(snapshotsRef.current);
  }, []);
  const roomError = useCallback(
    (id: string, scope: ErrorScope, message: string | null) => {
      patchRoom(id, (previous) => ({
        ...previous,
        errors: { ...previous.errors, [scope]: message ?? undefined },
      }));
    },
    [patchRoom]
  );
  const upsertRoom = useCallback(
    (room: BotGroupRoom, retain = false) => {
      if (disbanded.current.has(room.room_id)) return;
      const next = latestRoom(
        groupsRef.current.find((value) => value.room_id === room.room_id),
        room
      );
      if (retain || localRooms.current.has(room.room_id))
        localRooms.current.set(room.room_id, next);
      const found = groupsRef.current.some((value) => value.room_id === room.room_id);
      publishGroups(
        found
          ? groupsRef.current.map((value) => (value.room_id === room.room_id ? next : value))
          : [...groupsRef.current, next]
      );
    },
    [publishGroups]
  );

  const selectGroup = useCallback((id: string | null) => {
    groupToRestore.current = null;
    writeBotSessionSelection('group', id);
    // Reopening a room also reloads a known host conflict for review.
    if (id !== null) void hydrateGroupGoalsFromHost();
    if (selected.current === id) {
      // Selecting a direct Bot is still navigation while room creation is pending.
      if (id === null) selectionVersion.current += 1;
      return;
    }
    selected.current = id;
    selectionVersion.current += 1;
    setActiveGroupId(id);
  }, []);

  const loadList = useCallback(
    async (silent = false) => {
      if (!api?.listGroups || !mounted.current) return;
      const epoch = lifetime.current;
      const version = ++listVersion.current;
      const valid = () => current(epoch) && listVersion.current === version;
      if (!silent) setListLoading(true);
      try {
        const rooms = new Map<string, BotGroupRoom>();
        let offset = 0;
        for (;;) {
          const page = await api.listGroups({ offset, limit: 100 });
          if (!valid()) return;
          page.rooms.forEach((room) => {
            if (!room.disbanded_at && !disbanded.current.has(room.room_id))
              rooms.set(room.room_id, room);
          });
          if (page.next_offset == null) break;
          if (page.next_offset <= offset) throw new Error(strings.current.rpcErrors.listPagination);
          offset = page.next_offset;
        }
        localRooms.current.forEach((room, id) => {
          if (!rooms.has(id) && !disbanded.current.has(id)) rooms.set(id, room);
        });
        publishGroups(
          [...rooms.values()].map((room) =>
            latestRoom(
              groupsRef.current.find((value) => value.room_id === room.room_id),
              room
            )
          )
        );
        const restoreId = groupToRestore.current;
        if (restoreId) selectGroup(rooms.has(restoreId) ? restoreId : null);
        listReady.current = true;
        setAvailable(true);
        setListError(null);
      } catch (cause) {
        if (!valid()) return;
        // Older hosts may expose a bridge stub while their gateway has no groups.* methods.
        if (!listReady.current && isGroupApiUnavailable(cause)) {
          setAvailable(false);
          setListError(null);
        } else {
          // A transport/startup failure leaves the exposed API usable for retry or creation.
          listReady.current = true;
          setAvailable(true);
          setListError(formatBotUserError(cause, languageRef.current));
        }
      } finally {
        if (valid()) setListLoading(false);
      }
    },
    [api, current, publishGroups, selectGroup]
  );

  const loadCapabilities = useCallback(async () => {
    if (!api?.getGroupCapabilities || !mounted.current) return;
    const epoch = lifetime.current;
    const version = ++capabilitiesVersion.current;
    try {
      const next = await api.getGroupCapabilities();
      if (current(epoch) && capabilitiesVersion.current === version) setCapabilities(next);
    } catch {
      /* Older hosts can list rooms without exposing seatability. */
    }
  }, [api, current]);

  const loadRoom = useCallback(
    async (id: string, allowAction = false) => {
      if (!mounted.current || (!allowAction && actions.current.has(id))) return;
      const epoch = lifetime.current;
      const version = (roomVersions.current[id] ?? 0) + 1;
      roomVersions.current[id] = version;
      const valid = () =>
        current(epoch) && roomVersions.current[id] === version && !disbanded.current.has(id);
      patchRoom(id, (previous) => ({
        ...previous,
        loading: previous.state === null,
        convergenceReady: false,
      }));
      let logLoaded = false;
      let stateLoaded = false;
      // State and log refresh independently: one transient failure must not hide the other.
      await Promise.all([
        (async () => {
          try {
            if (!api?.getGroupState) throw new Error(strings.current.rpcErrors.stateUnavailable);
            const next = await api.getGroupState({ room_id: id });
            if (!valid()) return;
            if (next.room.room_id !== id) throw new Error(strings.current.rpcErrors.stateMismatch);
            const room = latestRoom(
              groupsRef.current.find((value) => value.room_id === id),
              next.room
            );
            patchRoom(id, (previous) => ({
              ...previous,
              state: { ...next, room },
              errors: { ...previous.errors, state: undefined },
            }));
            stateLoaded = true;
            upsertRoom(room);
          } catch (cause) {
            if (valid()) roomError(id, 'state', formatBotUserError(cause, languageRef.current));
          }
        })(),
        (async () => {
          let cursor = snapshotsRef.current[id]?.cursor ?? 0;
          const events: BotGroupEvent[] = [];
          let logError: string | undefined;
          try {
            if (!api?.getGroupLog) throw new Error(strings.current.rpcErrors.logUnavailable);
            for (;;) {
              const page = await api.getGroupLog({ room_id: id, since_seq: cursor, limit: 200 });
              if (!valid()) return;
              const incoming = page.events.filter((event) => event.room_id === id);
              const nextCursor = Math.max(
                cursor,
                page.cursor,
                ...incoming.map((event) => event.seq)
              );
              events.push(...incoming);
              if (page.has_more && nextCursor <= cursor)
                throw new Error(strings.current.rpcErrors.logPagination);
              cursor = nextCursor;
              if (!page.has_more) break;
            }
            logLoaded = true;
          } catch (cause) {
            logError = formatBotUserError(cause, languageRef.current);
          }
          // Publish a contiguous batch. On failure keep the pages already read so polling
          // resumes at their cursor and the user can still read that part of the transcript.
          if (valid())
            patchRoom(id, (previous) => ({
              ...previous,
              events: events.length ? mergeEvents(previous.events, events) : previous.events,
              cursor: Math.max(previous.cursor, cursor),
              historyReady: logLoaded || previous.historyReady,
              errors: { ...previous.errors, log: logError },
            }));
        })(),
      ]);
      if (valid()) {
        if (logLoaded) {
          const snapshot = snapshotsRef.current[id];
          // Send receipts can be ahead of unread log pages; they must not advance
          // the goal observer past terminal events on those earlier pages.
          observeGoalTurns(
            id,
            snapshot?.events.filter((event) => event.seq <= snapshot.cursor) ?? []
          );
        }
        patchRoom(id, (previous) => ({
          ...previous,
          loading: false,
          convergenceReady: logLoaded && stateLoaded,
          observedToolSourceId:
            (logLoaded && stateLoaded
              ? observedGroupToolSource(previous.state, previous.events)
              : undefined) ?? previous.observedToolSourceId,
        }));
      }
    },
    [api, current, observeGoalTurns, patchRoom, roomError, upsertRoom]
  );

  useEffect(() => {
    mounted.current = true;
    lifetime.current += 1;
    void loadList();
    void loadCapabilities();
    return () => {
      mounted.current = false;
      lifetime.current += 1;
      listVersion.current += 1;
    };
  }, [loadCapabilities, loadList]);

  useEffect(() => {
    if (!api?.listGroups) return;
    const sync = () => {
      void loadList(true);
      void loadCapabilities();
    };
    const unsubscribeProfiles = runtime?.onProfilesChanged?.(sync);
    const subscribe = runtime?.onEvent ?? conversationApi?.onEvent;
    const unsubscribeTurns = subscribe?.((event) => {
      if (event.type === 'message.complete') sync();
    });
    if (!listLoading) window.addEventListener('focus', sync);
    return () => {
      unsubscribeProfiles?.();
      unsubscribeTurns?.();
      window.removeEventListener('focus', sync);
    };
  }, [api, conversationApi, listLoading, loadCapabilities, loadList, runtime]);

  useEffect(() => {
    if (!available || !activeGroupId) return;
    const id = activeGroupId;
    const epoch = lifetime.current;
    const selection = selectionVersion.current;
    const pollingResumers = resumePolling.current;
    let stopped = false;
    let cycle = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const valid = () =>
      !stopped &&
      current(epoch) &&
      selected.current === id &&
      selectionVersion.current === selection;
    const schedule = () => {
      clearTimeout(timer);
      if (valid())
        timer = setTimeout(
          () => {
            void poll();
          },
          snapshotsRef.current[id]?.state?.driver_status?.working ? 1200 : 4000
        );
    };
    const poll = async () => {
      const ownCycle = ++cycle;
      await loadRoom(id);
      if (ownCycle === cycle) schedule();
    };
    const resume = () => {
      if (!valid()) return;
      // A superseded network request must not hold the polling loop open forever.
      cycle += 1;
      schedule();
    };
    pollingResumers.set(id, resume);
    void poll();
    return () => {
      stopped = true;
      clearTimeout(timer);
      if (pollingResumers.get(id) === resume) pollingResumers.delete(id);
    };
  }, [activeGroupId, available, current, loadRoom]);

  const backgroundRoomsKey = JSON.stringify(
    [...new Set([...Object.keys(snapshots), ...actions.current.keys(), watchedRoomId])]
      .filter(
        (id) =>
          id !== null &&
          id !== activeGroupId &&
          !disbanded.current.has(id) &&
          (id === watchedRoomId ||
            actions.current.has(id) ||
            roomIsRunning(snapshots[id]?.state) ||
            (!snapshots[id]?.errors.action &&
              groupSupervisorIsOpen(snapshots[id]?.state ?? null, snapshots[id]?.events ?? [])))
      )
      .sort()
  );
  useEffect(() => {
    if (!available) return;
    const epoch = lifetime.current;
    const pollingResumers = resumePolling.current;
    const cleanups = (JSON.parse(backgroundRoomsKey) as string[]).map((id) => {
      let stopped = false;
      let cycle = 0;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const valid = () =>
        !stopped && current(epoch) && selected.current !== id && !disbanded.current.has(id);
      const schedule = () => {
        clearTimeout(timer);
        if (valid())
          timer = setTimeout(
            () => void poll(),
            id === watchedRoomId && !roomIsRunning(snapshotsRef.current[id]?.state) ? 4000 : 1200
          );
      };
      const poll = async () => {
        const ownCycle = ++cycle;
        await loadRoom(id);
        if (ownCycle === cycle) schedule();
      };
      const resume = () => {
        if (!valid()) return;
        cycle += 1;
        schedule();
      };
      pollingResumers.set(id, resume);
      if (id === watchedRoomId) void poll();
      else schedule();
      return () => {
        stopped = true;
        clearTimeout(timer);
        if (pollingResumers.get(id) === resume) pollingResumers.delete(id);
      };
    });
    return () => cleanups.forEach((stop) => stop());
  }, [available, backgroundRoomsKey, current, loadRoom, watchedRoomId]);

  const refresh = useCallback(async () => {
    const id = selected.current;
    await Promise.all([hydrateGroupGoalsFromHost(), loadList(), ...(id ? [loadRoom(id)] : [])]);
  }, [loadList, loadRoom]);

  const runAction = useCallback(
    async (
      id: string,
      kind: string,
      execute: () => Promise<void>,
      refreshRoom = true
    ): Promise<boolean> => {
      if (
        !api?.listGroups ||
        !listReady.current ||
        !mounted.current ||
        activeCreateCountRef.current > 0 ||
        actions.current.has(id) ||
        disbanded.current.has(id)
      )
        return false;
      const epoch = lifetime.current;
      const token = Symbol(kind);
      actions.current.set(id, { kind, token });
      roomVersions.current[id] = (roomVersions.current[id] ?? 0) + 1;
      listVersion.current += 1;
      setListLoading(false);
      setActionRevision((value) => value + 1);
      patchRoom(id, (previous) => ({
        ...previous,
        convergenceReady: false,
        errors: { ...previous.errors, action: undefined },
      }));
      try {
        await execute();
        if (!current(epoch)) return false;
        await Promise.all([loadList(), ...(refreshRoom ? [loadRoom(id, true)] : [])]);
        return true;
      } catch (cause) {
        if (current(epoch)) roomError(id, 'action', formatBotUserError(cause, languageRef.current));
        return false;
      } finally {
        if (actions.current.get(id)?.token === token) actions.current.delete(id);
        if (current(epoch)) {
          patchRoom(id, (previous) => ({ ...previous, loading: false }));
          setActionRevision((value) => value + 1);
          resumePolling.current.get(id)?.();
        }
      }
    },
    [api, current, loadList, loadRoom, patchRoom, roomError]
  );

  useEffect(() => {
    if (!api?.sendGroupMessage) return;
    const epoch = lifetime.current;
    for (const [id, snapshot] of Object.entries(snapshots)) {
      if (
        !snapshot.convergenceReady ||
        snapshotsRef.current[id] !== snapshot ||
        snapshot.errors.action ||
        actions.current.has(id) ||
        (snapshot.state?.room.latest_seq ?? 0) > snapshot.cursor ||
        (snapshot.events.at(-1)?.seq ?? 0) > snapshot.cursor
      )
        continue;
      const dispatch = nextGroupSupervisorDispatch(
        snapshot.state,
        snapshot.events,
        snapshot.observedToolSourceId
      );
      if (!dispatch) continue;
      void runAction(id, 'supervisor', async () => {
        const result = await api.sendGroupMessage!(dispatch);
        if (!result.accepted) throw new Error(strings.current.rpcErrors.messageRejected);
        if (current(epoch) && result.event.room_id === id)
          patchRoom(id, (previous) => ({
            ...previous,
            events: mergeEvents(previous.events, [result.event]),
          }));
      });
    }
  }, [api, current, patchRoom, runAction, snapshots]);

  const createGroupRoom = useCallback(
    async (
      input: BotGroupCreateInput,
      options?: { select?: boolean; onCreated?: (room: BotGroupRoom) => void }
    ): Promise<boolean> => {
      if (
        !api?.createGroup ||
        !listReady.current ||
        !mounted.current ||
        !input.name.trim() ||
        !input.members.length
      )
        return false;
      const epoch = lifetime.current;
      const selection = selectionVersion.current;
      const previous = createQueueRef.current;
      const finished = Promise.withResolvers<void>();
      createQueueRef.current = finished.promise;
      activeCreateCountRef.current += 1;
      setCreatingEpoch(epoch);
      try {
        if (previous) await previous;
        if (!current(epoch)) return false;
        setListError(null);
        listVersion.current += 1;
        setListLoading(false);
        const { room } = await api.createGroup({
          room_id: newId(),
          name: input.name.trim(),
          members: input.members,
        });
        if (!current(epoch)) return false;
        upsertRoom(room, true);
        // A user can navigate away while creation is in flight.
        if (options?.select !== false && selectionVersion.current === selection)
          selectGroup(room.room_id);
        try {
          if (!api.updateGroupContext)
            throw new Error(strings.current.rpcErrors.contextUnavailable);
          await api.updateGroupContext({
            room_id: room.room_id,
            event_id: newId(),
            purpose: input.purpose ?? '',
            notes: '',
            routing: input.routing ?? 'lead',
            lead_member_id:
              input.routing === 'everyone'
                ? ''
                : (input.lead_member_id ?? input.members[0].member_id),
          });
          if (current(epoch)) roomError(room.room_id, 'context', null);
        } catch (cause) {
          if (current(epoch))
            roomError(room.room_id, 'context', formatBotUserError(cause, languageRef.current));
        }
        if (!current(epoch)) return false;
        await Promise.all([
          loadList(),
          ...(selected.current === room.room_id ? [loadRoom(room.room_id)] : []),
        ]);
        if (!current(epoch)) return false;
        options?.onCreated?.(room);
        // Creation succeeded even if context setup failed; retrying must not duplicate the room.
        return true;
      } catch (cause) {
        if (current(epoch)) setListError(formatBotUserError(cause, languageRef.current));
        return false;
      } finally {
        activeCreateCountRef.current -= 1;
        const creating = activeCreateCountRef.current > 0;
        if (!creating) createQueueRef.current = null;
        finished.resolve();
        if (current(epoch)) setCreatingEpoch(creating ? epoch : null);
      }
    },
    [api, current, loadList, loadRoom, roomError, selectGroup, upsertRoom]
  );

  const sendMessage = useCallback(
    async (text: string, threadId?: string, id = selected.current, eventId?: string) => {
      if (!id || !api?.sendGroupMessage || !text.trim()) return false;
      const epoch = lifetime.current;
      return runAction(id, 'send', async () => {
        const goal = getGoal(id);
        const startRevision = goal?.logProgress?.stageRevision;
        const result = await api.sendGroupMessage!({
          room_id: id,
          event_id: eventId ?? newId(),
          payload: {
            text: eventId ? text : groupConvergencePrompt(text, snapshotsRef.current[id]?.state),
            thread_id: threadId || eventId || newId(),
          },
        });
        if (!result.accepted) throw new Error(strings.current.rpcErrors.messageRejected);
        if (current(epoch) && result.event.room_id === id) {
          if (goal && startRevision !== undefined && getGoal(id)?.goalId === goal.goalId) {
            updateGoal(
              id,
              (latest) =>
                latest?.logProgress
                  ? {
                      ...latest,
                      logProgress: {
                        ...latest.logProgress,
                        attemptStageRevisions: {
                          ...latest.logProgress.attemptStageRevisions,
                          [result.event.event_id]: startRevision,
                        },
                      },
                    }
                  : latest,
              goal.goalId
            );
          }
          // A send acknowledgement can precede a replicated log page. Its sequence is
          // visible immediately, but only contiguous log reads advance the cursor.
          patchRoom(id, (previous) => ({
            ...previous,
            events: mergeEvents(previous.events, [result.event]),
          }));
        }
      });
    },
    [api, current, getGoal, patchRoom, runAction, updateGoal]
  );
  const stopRoom = useCallback(
    async (id = selected.current) => {
      if (!id || !api?.stopGroup) return false;
      return runAction(id, 'stop', async () => {
        await api.stopGroup!({ room_id: id, cancel_id: newId() });
      });
    },
    [api, runAction]
  );
  const retryTask = useCallback(
    async (task: BotGroupTask) => {
      if (selected.current !== task.room_id || !api?.retryGroupTask) return false;
      return runAction(task.room_id, 'retry', async () => {
        const result = await api.retryGroupTask!({ ...task });
        if (!result.retried) throw new Error(strings.current.rpcErrors.retryRejected);
      });
    },
    [api, runAction]
  );
  const discardTask = useCallback(
    async (task: BotGroupTask) => {
      if (selected.current !== task.room_id || !api?.discardGroupTask) return false;
      return runAction(task.room_id, 'discard', async () => {
        const result = await api.discardGroupTask!({ ...task });
        if (!result.discarded) throw new Error(strings.current.rpcErrors.discardRejected);
      });
    },
    [api, runAction]
  );
  const approveTask = useCallback(
    async (task: BotGroupTask & { request_id: string }, choice: 'once' | 'deny') => {
      if (selected.current !== task.room_id || !api?.approveGroupTask) return false;
      return runAction(task.room_id, 'approve', async () => {
        const result = await api.approveGroupTask!({ ...task, choice });
        if (!result.approved) throw new Error(strings.current.rpcErrors.approvalRejected);
      });
    },
    [api, runAction]
  );
  const renameRoom = useCallback(
    async (name: string) => {
      const id = selected.current;
      if (!id || !api?.renameGroup || !name.trim()) return false;
      const epoch = lifetime.current;
      return runAction(id, 'rename', async () => {
        const result = await api.renameGroup!({
          room_id: id,
          event_id: newId(),
          name: name.trim(),
        });
        if (current(epoch)) upsertRoom(result.room, true);
      });
    },
    [api, current, runAction, upsertRoom]
  );
  const updateContext = useCallback(
    async (context: Pick<BotGroupContext, 'purpose' | 'notes' | 'routing' | 'lead_member_id'>) => {
      const id = selected.current;
      if (!id || !api?.updateGroupContext) return false;
      const epoch = lifetime.current;
      return runAction(id, 'context', async () => {
        await api.updateGroupContext!({
          room_id: id,
          event_id: newId(),
          purpose: context.purpose,
          notes: context.notes,
          routing: context.routing,
          lead_member_id: context.lead_member_id,
        });
        if (current(epoch)) roomError(id, 'context', null);
      });
    },
    [api, current, roomError, runAction]
  );
  const updateGroupMembers = useCallback(
    async (
      roomId: string,
      patch: { add_members?: string[]; remove_members?: string[]; lead?: string | null }
    ) =>
      runAction(roomId, 'members', async () => {
        const bridge = api as
          | {
              updateGroupMembers?: (input: Record<string, unknown>) => Promise<unknown>;
            }
          | undefined;
        if (!bridge?.updateGroupMembers)
          throw new Error(
            language === 'zh' ? '群成员更新不可用' : 'Group member updates are unavailable'
          );
        const listed = groupsRef.current.find((room) => room.room_id === roomId);
        const loaded = snapshotsRef.current[roomId]?.state?.room;
        const room = loaded ? latestRoom(listed, loaded) : listed;
        if (!room) throw new Error(language === 'zh' ? '找不到群组' : 'Group room was not found');
        const epoch = lifetime.current;
        const response = await bridge.updateGroupMembers?.({
          room_id: roomId,
          ...patch,
          expected_version: room.revision,
        });
        // Hosts may return the new room immediately, before list replicas catch up.
        const updated =
          response && typeof response === 'object' && 'room' in response ? response.room : null;
        if (
          current(epoch) &&
          updated &&
          typeof updated === 'object' &&
          'room_id' in updated &&
          updated.room_id === roomId &&
          'revision' in updated &&
          typeof updated.revision === 'number'
        )
          upsertRoom(updated as BotGroupRoom, true);
      }),
    [api, current, language, runAction, upsertRoom]
  );
  const disbandRoom = useCallback(
    async (roomId?: string) => {
      const id = roomId ?? selected.current;
      if (!id || !api?.disbandGroup) return false;
      const epoch = lifetime.current;
      return runAction(
        id,
        'disband',
        async () => {
          await api.disbandGroup!({ room_id: id, cancel_id: newId() });
          if (!current(epoch)) return;
          disbanded.current.add(id);
          localRooms.current.delete(id);
          publishGroups(groupsRef.current.filter((room) => room.room_id !== id));
          if (selected.current === id) selectGroup(null);
        },
        false
      );
    },
    [api, current, publishGroups, runAction, selectGroup]
  );

  const snapshot = activeGroupId ? snapshots[activeGroupId] : undefined;
  const activeRoom =
    groups.find((room) => room.room_id === activeGroupId) ?? snapshot?.state?.room ?? null;
  const goalMembers = (activeRoom?.members ?? [])
    .map(
      (member) => member.display_name || member.handle || member.profile || member.member_id || ''
    )
    .filter(Boolean);
  const editGoal = (edit: (goal: GroupGoalRecord) => GroupGoalRecord) => {
    if (
      !activeGroupId ||
      selected.current !== activeGroupId ||
      !mounted.current ||
      disbanded.current.has(activeGroupId)
    )
      return;
    const goal = getGoal(activeGroupId);
    if (goal) updateGoal(activeGroupId, (latest) => (latest ? edit(latest) : latest), goal.goalId);
  };
  const setStageStatus: GroupGoalActions['setStageStatus'] = (stageId, status, note) => {
    editGoal((goal) => setGroupGoalStageStatus(goal, stageId, status, note));
  };
  const goalController: GroupGoalActions = {
    goal: activeGroupId ? getGoal(activeGroupId) : null,
    conflict: !!activeGroupId && goalConflicts.current.has(activeGroupId),
    createGoal: (input) => {
      if (
        !activeGroupId ||
        selected.current !== activeGroupId ||
        !mounted.current ||
        disbanded.current.has(activeGroupId)
      )
        throw new Error('Select a group before creating a goal');
      const goal = createGroupGoal(activeGroupId, input);
      const snapshot = snapshotsRef.current[activeGroupId];
      const boundary = Math.max(
        snapshot?.cursor ?? 0,
        ...(snapshot?.events.map((event) => event.seq) ?? [])
      );
      goal.logProgress = {
        ...goal.logProgress!,
        goalBoundarySeq: boundary,
        lastConsumedSeq: boundary,
      };
      return updateGoal(activeGroupId, () => goal, getGoal(activeGroupId)?.goalId ?? null) ?? goal;
    },
    setCriteria: (criteria) =>
      editGoal((goal) => ({
        ...goal,
        criteria: criteria.map((criterion) => criterion.trim()).filter(Boolean),
        updatedAt: Date.now(),
      })),
    addStage: (title, ownerBot) => {
      if (!title.trim()) return;
      editGoal((goal) => ({
        ...goal,
        ...(goal.logProgress
          ? {
              logProgress: {
                ...goal.logProgress,
                stageRevision: goal.logProgress.stageRevision + 1,
              },
            }
          : {}),
        status: ['aligning', 'completed'].includes(goal.status) ? 'active' : goal.status,
        stages: [
          ...goal.stages,
          {
            id: newId(),
            title: title.trim(),
            ownerBot,
            status: 'pending',
            updatedAt: Date.now(),
          },
        ],
        updatedAt: Date.now(),
      }));
    },
    cycleStageStatus: (stageId) =>
      editGoal((goal) => {
        const stage = goal.stages.find((item) => item.id === stageId);
        if (!stage) return goal;
        const cycle: GroupGoalStageStatus[] = ['pending', 'in_progress', 'done', 'blocked'];
        return setGroupGoalStageStatus(
          goal,
          stageId,
          cycle[(cycle.indexOf(stage.status) + 1) % cycle.length]
        );
      }),
    setStageStatus,
    removeStage: (stageId) =>
      editGoal((goal) => {
        if (!goal.stages.some((stage) => stage.id === stageId)) return goal;
        const stages = goal.stages.filter((stage) => stage.id !== stageId);
        goal = {
          ...goal,
          ...(goal.logProgress
            ? {
                logProgress: {
                  ...goal.logProgress,
                  stageRevision: goal.logProgress.stageRevision + 1,
                },
              }
            : {}),
          updatedAt: Date.now(),
        };
        return stages.length
          ? evaluateGroupStagnation({ ...goal, stages }, {})
          : {
              ...goal,
              stages,
              status: 'aligning',
              stagnationCount: 0,
              stagnationReason: undefined,
              updatedAt: Date.now(),
            };
      }),
    clearGoal: () => {
      if (activeGroupId && selected.current === activeGroupId && mounted.current)
        updateGoal(activeGroupId, () => null, getGoal(activeGroupId)?.goalId ?? null);
    },
    buildGoalGrillPrompt: (promptLanguage) =>
      buildGoalGrillPrompt(
        activeGroupId ? getGoal(activeGroupId) : null,
        activeRoom?.name ?? '',
        goalMembers,
        promptLanguage
      ),
    buildStrategyPivotPrompt: (promptLanguage) => {
      const goal = activeGroupId ? getGoal(activeGroupId) : null;
      return goal ? buildStrategyPivotPrompt(goal, goalMembers, promptLanguage) : '';
    },
    dismissStagnation: () =>
      editGoal((goal) =>
        goal.status === 'stagnated'
          ? {
              ...goal,
              status: 'active',
              stagnationCount: 0,
              stagnationReason: undefined,
              updatedAt: Date.now(),
            }
          : goal
      ),
  };
  const action = activeGroupId ? actions.current.get(activeGroupId) : undefined;
  const errors = [listError, ...Object.values(snapshot?.errors ?? {})].filter(Boolean);
  const roomStates = Object.fromEntries(
    [...new Set([...groups.map((room) => room.room_id), ...Object.keys(snapshots)])]
      .filter((id) => !disbanded.current.has(id))
      .map((id) => {
        const roomSnapshot = snapshots[id];
        const roomAction = actions.current.get(id);
        const sending = roomAction?.kind === 'send';
        const roomErrors = Object.values(roomSnapshot?.errors ?? {}).filter(Boolean);
        return [
          id,
          {
            state: roomSnapshot?.state ?? null,
            events: roomSnapshot?.events,
            sending,
            running: sending || roomIsRunning(roomSnapshot?.state),
            busy: !!roomAction,
            error: roomErrors.length ? roomErrors.join('\n') : null,
          },
        ];
      })
  );
  return {
    available,
    capabilities,
    groups,
    roomStates,
    activeGroupId,
    activeGroup: activeRoom,
    state: snapshot?.state ?? null,
    events: snapshot?.events ?? [],
    historyStatus: snapshot?.historyReady ? 'ready' : snapshot?.errors.log ? 'error' : 'loading',
    loading: activeGroupId ? (snapshot?.loading ?? true) : listLoading,
    creating,
    sending: action?.kind === 'send',
    busy: creating || !!action,
    error: errors.length ? errors.join('\n') : null,
    selectGroup,
    watchRoom,
    refresh,
    createGroupRoom,
    sendMessage,
    stopRoom,
    retryTask,
    discardTask,
    approveTask,
    renameRoom,
    updateContext,
    updateGroupMembers,
    goalController,
    disbandRoom,
  };
}
