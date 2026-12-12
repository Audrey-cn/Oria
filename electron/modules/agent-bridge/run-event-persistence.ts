import type { RunEventDB } from '../../services/database-types';
import type { AgentRunEventPayload } from './types';

export type RendererRunEvent = AgentRunEventPayload & {
  id: string;
  sessionId: string;
  timestamp: string;
};

export async function persistRunEventBeforeBroadcast({
  sessionId,
  event,
  record,
  appendRunEvents,
  broadcast,
}: {
  sessionId: string;
  event: RendererRunEvent;
  record: RunEventDB;
  appendRunEvents: (sessionId: string, events: readonly RunEventDB[]) => Promise<void>;
  broadcast: (event: RendererRunEvent) => void;
}): Promise<void> {
  try {
    await appendRunEvents(sessionId, [record]);
    broadcast({ ...event, mainPersistence: 'persisted' });
  } catch {
    broadcast({ ...event, mainPersistence: 'fallback' });
  }
}
