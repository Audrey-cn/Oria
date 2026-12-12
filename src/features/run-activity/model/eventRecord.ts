import type { AgentRunEvent } from '../../../entities/run';

export interface RunEventRecord {
  id: string;
  event_json: string;
  timestamp: string;
  created_at?: string;
  session_id?: string;
}

export function eventRetentionKey(event: AgentRunEvent): string {
  const isStreamingTextEvent =
    event.eventType === 'run:step:update' &&
    (event.turnItem?.type === 'assistant-message' || event.turnItem?.type === 'reasoning') &&
    Boolean(event.turnItem?.itemId || event.stepId);
  if (isStreamingTextEvent) {
    return `stream:${event.runId ?? 'run'}:${event.turnItem?.itemId ?? event.stepId}`;
  }
  return `event:${event.id}`;
}

export function serializeRunEvent(event: AgentRunEvent): RunEventRecord {
  const timestamp = event.timestamp instanceof Date ? event.timestamp : new Date(event.timestamp);
  const timestampIso = Number.isFinite(timestamp.getTime())
    ? timestamp.toISOString()
    : new Date().toISOString();

  return {
    id: eventRetentionKey(event),
    event_json: JSON.stringify({
      ...event,
      timestamp: timestampIso,
    }),
    timestamp: timestampIso,
    created_at: timestampIso,
  };
}

export async function appendRunEventRecords(
  sessionId: string,
  records: RunEventRecord[],
  appendRunEvents: (sessionId: string, records: RunEventRecord[]) => Promise<unknown>
): Promise<boolean> {
  if (!sessionId || records.length === 0) return false;

  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      await appendRunEvents(sessionId, records);
      return true;
    } catch {
      if (attempt === 0) {
        await new Promise<void>((resolve) => setTimeout(resolve, 100));
      }
    }
  }
  return false;
}

export async function hydrateTaskRunEvents(
  sessions: readonly { id: string }[],
  database: { getRunEvents: (sessionId: string) => Promise<AgentRunEvent[]> }
): Promise<Record<string, AgentRunEvent[]>> {
  const entries = await Promise.all(
    sessions.map(async (session) => [session.id, await database.getRunEvents(session.id)] as const)
  );
  return Object.fromEntries(entries);
}

export function planTaskRunEventHydration(
  loadedSessionIds: ReadonlySet<string>,
  activeSessionIds: readonly string[]
): { sessionIdsToLoad: string[]; activeSessionIds: string[] } {
  const uniqueActiveSessionIds = Array.from(new Set(activeSessionIds));
  return {
    sessionIdsToLoad: uniqueActiveSessionIds.filter(
      (sessionId) => !loadedSessionIds.has(sessionId)
    ),
    activeSessionIds: uniqueActiveSessionIds,
  };
}
