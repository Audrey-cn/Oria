import type { AgentRunEvent } from '../../../entities/run';
import { appendRunEventRecords, serializeRunEvent, type RunEventRecord } from './eventRecord';

export async function persistFallbackRunEventForActiveSession({
  activeSessionIds,
  event,
  mainPersistence,
  appendRunEvents,
}: {
  activeSessionIds: ReadonlySet<string>;
  event: AgentRunEvent;
  mainPersistence?: 'persisted' | 'fallback';
  appendRunEvents: (sessionId: string, records: RunEventRecord[]) => Promise<unknown>;
}): Promise<boolean> {
  if (mainPersistence !== 'fallback' || !activeSessionIds.has(event.sessionId)) return false;

  return appendRunEventRecords(
    event.sessionId,
    [{ ...serializeRunEvent(event), session_id: event.sessionId }],
    appendRunEvents
  );
}
