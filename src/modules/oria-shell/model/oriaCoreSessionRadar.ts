import type { ChatMessage } from '../../../entities/session';
import type { AgentRunEvent } from '../../../entities/run';

/** Session-wide history remains inspectable while a later turn is streaming. */
export function buildOriaCoreSessionRadarEvents(
  sessionId: string,
  messages: readonly ChatMessage[],
  liveEvents: readonly AgentRunEvent[]
): AgentRunEvent[] {
  const events = new Map<string, AgentRunEvent>();
  for (const message of messages) {
    for (const block of message.runBlocks ?? []) {
      events.set(block.id, {
        id: `history:${message.id}:${block.id}`,
        sessionId,
        runId: `history:${message.id}`,
        stepId: block.id,
        kind: block.kind,
        title: block.title,
        detail: block.detail,
        summary: block.summary,
        input: block.input,
        result: block.result,
        toolName: block.toolName,
        error: block.error,
        diffSummary: block.diffSummary,
        status: block.status === 'pending' ? 'running' : block.status,
        timestamp: block.timestamp ?? message.timestamp,
      });
    }
  }
  // Live events update an existing tool identity rather than duplicating it.
  for (const event of liveEvents) events.set(event.stepId ?? event.id, event);
  return [...events.values()].map((event, order) => ({ ...event, order }));
}
