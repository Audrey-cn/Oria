import { redactVaultOutput, type VaultOutputRedactor } from './vault-output';
import { parseAnchoredHistory, parseHistoryTimeline } from './history-pages';
import { OriaCoreOwnerReleasedError } from './owner-release';
import { OriaCoreShutdownError } from './shutdown-error';
import { object, runtimeProfile, historyMessage } from './service-parsers';
import type {
  OriaCoreHistoryMessage,
  OriaCoreRuntimeService,
  OriaCoreSupervisorPort,
} from './service-types';
import type { OriaCoreDurableSessionTarget } from './service-session-targets';
import type { OriaCoreHubRestRequest } from './service-rest';

type OriaCoreHistoryService = Pick<
  OriaCoreRuntimeService,
  | 'getHistoryTimeline'
  | 'getAnchoredHistory'
  | 'getHistoryWindow'
  | 'prefetchHistoryWindow'
  | 'getHistory'
>;

const HISTORY_PAGE_LIMIT = 100;

function isHistoryCancellation(error: unknown): boolean {
  return error instanceof OriaCoreShutdownError || error instanceof OriaCoreOwnerReleasedError;
}

function isHistoryPageBoundaryError(error: unknown): boolean {
  const { code, message } = object(error);
  return (
    code === 4008 ||
    /\b4008\b|page boundary|history cursor/i.test(
      typeof message === 'string' ? message : String(error)
    )
  );
}

export function createOriaCoreHistoryService({
  supervisor,
  vault,
  hubRest,
  ownedDurableSessionTarget,
  ownerGeneration,
  requireOwnerGeneration,
  requireOwner,
  hasLiveSession,
  liveSessionId,
  liveSessionProfileParams,
}: {
  supervisor: Pick<OriaCoreSupervisorPort, 'request'>;
  vault?: VaultOutputRedactor;
  hubRest: OriaCoreHubRestRequest;
  ownedDurableSessionTarget: (ownerId: number, sessionId: string) => OriaCoreDurableSessionTarget;
  ownerGeneration: (ownerId: number) => number;
  requireOwnerGeneration: (ownerId: number, generation: number) => void;
  requireOwner: (ownerId: number, sessionId: string) => void;
  hasLiveSession: (sessionId: string) => boolean;
  liveSessionId: (sessionId: string) => string;
  liveSessionProfileParams: (sessionId: string) => { profile?: string };
}): OriaCoreHistoryService {
  const scrub = (value: unknown) => (vault ? redactVaultOutput(value, vault) : value);
  const parseMessages = (messages: unknown[]) =>
    messages
      .map((item) => historyMessage(scrub(item)))
      .filter((message): message is OriaCoreHistoryMessage => message !== null);
  const readUnpagedHistory = async (sessionId: string) => {
    const response = object(
      await supervisor.request('session.history', {
        session_id: liveSessionId(sessionId),
        ...liveSessionProfileParams(sessionId),
      })
    );
    return parseMessages(Array.isArray(response.messages) ? response.messages : []);
  };
  const readHistoryWindow = async (sessionId: string, beforeRowId?: number) => {
    const response = object(
      await supervisor.request('session.history', {
        session_id: liveSessionId(sessionId),
        page_limit: HISTORY_PAGE_LIMIT,
        ...liveSessionProfileParams(sessionId),
        ...(beforeRowId === undefined ? {} : { before_row_id: beforeRowId }),
      })
    );
    const cursor = response.previous_cursor;
    if (
      !Array.isArray(response.messages) ||
      response.messages.length > HISTORY_PAGE_LIMIT ||
      (cursor !== null &&
        (typeof cursor !== 'number' ||
          !Number.isSafeInteger(cursor) ||
          cursor <= 0 ||
          object(response.messages[0]).row_id !== cursor ||
          cursor === beforeRowId))
    ) {
      throw new Error('Oria Core returned an invalid history window');
    }
    return {
      messages: parseMessages(response.messages),
      previousCursor: cursor,
    };
  };
  const readLiveHistoryWindow = async (
    ownerId: number,
    generation: number,
    sessionId: string,
    beforeRowId?: number
  ) => {
    try {
      return await readHistoryWindow(sessionId, beforeRowId);
    } catch (error) {
      if (isHistoryCancellation(error) || !isHistoryPageBoundaryError(error)) throw error;
      requireOwnerGeneration(ownerId, generation);
      const allMessages = await readUnpagedHistory(sessionId);
      if (beforeRowId === undefined) return { messages: allMessages, previousCursor: null };
      const olderMessages = allMessages.filter(
        (message) => message.rowId !== undefined && message.rowId < beforeRowId
      );
      return { messages: olderMessages, previousCursor: null };
    }
  };

  return {
    async getHistoryTimeline(ownerId, { sessionId, afterRowId }) {
      const { storedSessionId, profile } = ownedDurableSessionTarget(ownerId, sessionId);
      const path = `/api/sessions/${encodeURIComponent(storedSessionId)}/timeline?limit=100&after_row_id=${afterRowId}`;
      return parseHistoryTimeline(
        scrub(await hubRest(path, { profile: runtimeProfile(profile) })),
        profile,
        afterRowId
      );
    },
    async getAnchoredHistory(ownerId, { sessionId, rowId }) {
      const { storedSessionId, profile } = ownedDurableSessionTarget(ownerId, sessionId);
      const path = `/api/sessions/${encodeURIComponent(storedSessionId)}/messages/around?limit=100&row_id=${rowId}`;
      return parseAnchoredHistory(
        scrub(await hubRest(path, { profile: runtimeProfile(profile) })),
        profile,
        rowId
      );
    },
    async getHistoryWindow(ownerId, { sessionId, beforeRowId }) {
      requireOwner(ownerId, sessionId);
      return readLiveHistoryWindow(ownerId, ownerGeneration(ownerId), sessionId, beforeRowId);
    },
    async prefetchHistoryWindow(ownerId, { sessionId }) {
      if (hasLiveSession(sessionId)) {
        const generation = ownerGeneration(ownerId);
        try {
          return await readLiveHistoryWindow(ownerId, generation, sessionId);
        } catch (error) {
          if (isHistoryCancellation(error)) throw error;
          // A closed live handle can fall back, but never with a replacement owner's authority.
          requireOwnerGeneration(ownerId, generation);
        }
      }
      // Listed sessions route to the stored transcript in their authoritative profile.
      const { storedSessionId, profile } = ownedDurableSessionTarget(ownerId, sessionId);
      const path = `/api/sessions/${encodeURIComponent(storedSessionId)}/messages?order=latest&limit=${HISTORY_PAGE_LIMIT + 1}`;
      const response = object(await hubRest(path, { profile: runtimeProfile(profile) }));
      if (
        response.profile !== runtimeProfile(profile) ||
        !Array.isArray(response.messages) ||
        response.messages.length > HISTORY_PAGE_LIMIT + 1
      ) {
        throw new Error('Oria Core returned an invalid durable history window');
      }
      const rows = response.messages.slice(-HISTORY_PAGE_LIMIT).map(object);
      const messages = rows.flatMap((row) => {
        if (row.display_kind === 'hidden') return [];
        const message = historyMessage(
          scrub({
            ...row,
            row_id: row.id,
            content: row.display_content ?? row.content,
            name: row.tool_name ?? row.name,
          })
        );
        return message ? [message] : [];
      });
      const firstVisibleId = messages[0]?.rowId;
      return {
        messages,
        previousCursor:
          response.messages.length > HISTORY_PAGE_LIMIT &&
          typeof firstVisibleId === 'number' &&
          Number.isSafeInteger(firstVisibleId) &&
          firstVisibleId > 0
            ? firstVisibleId
            : null,
      };
    },
    async getHistory(ownerId, sessionId) {
      requireOwner(ownerId, sessionId);
      return readUnpagedHistory(sessionId);
    },
  };
}
