import type { SessionStore, TurnItem, RuntimeEvent } from '@oria/agent-core';
import { randomUUID } from 'node:crypto';
import { databaseService } from '../../services/database';
import type { RunEventDB } from '../../services/database-types';

/**
 * SessionStore adapter — persists the core item/event log to New CC's SQLite
 * `database.ts`:
 *   - user_message / assistant_text items  → `messages`
 *   - all runtime events                   → `runtime_events` (raw audit journal)
 * tool_call / tool_result items are captured in the run-event journal (M1 does
 * not re-derive them into `messages`). Runtime-event bursts are appended in one
 * database transaction, and the journal is pruned to the same 240-row window used by the renderer.
 */
export class DbSessionStore implements SessionStore {
  async loadItems(threadId: string): Promise<TurnItem[]> {
    const messages = await databaseService.getMessagesBySessionId(threadId);
    const items: TurnItem[] = [];
    for (const message of messages) {
      if (message.role === 'user') {
        items.push({ type: 'user_message', id: message.id, text: message.content });
      } else if (message.role === 'assistant') {
        items.push({ type: 'assistant_text', id: message.id, text: message.content });
      }
    }
    return items;
  }

  async appendItem(threadId: string, item: TurnItem): Promise<void> {
    if (item.type === 'user_message') {
      await databaseService.createMessage({
        id: item.id,
        session_id: threadId,
        role: 'user',
        content: item.text,
      });
    } else if (item.type === 'assistant_text') {
      // Intermediate model steps often contain reasoning or tool calls but no
      // user-visible text. Their reasoning is retained in runtime/run events;
      // writing them as messages creates blank assistant bubbles on reload.
      if (!item.text.trim()) return;
      await databaseService.createMessage({
        id: item.id,
        session_id: threadId,
        role: 'assistant',
        content: item.text,
      });
    }
    // tool_call / tool_result / error live in the run-event journal only (M1).
  }

  async appendEvent(threadId: string, event: RuntimeEvent): Promise<void> {
    await this.appendEvents(threadId, [event]);
  }

  async appendEvents(threadId: string, events: readonly RuntimeEvent[]): Promise<void> {
    if (events.length === 0) return;
    const now = new Date().toISOString();
    const records: RunEventDB[] = events.map((event) => ({
      id: `evt_${randomUUID()}`,
      session_id: threadId,
      event_json: JSON.stringify(event),
      timestamp: now,
      created_at: now,
    }));
    await databaseService.appendRuntimeEvents(threadId, records);
  }
}
