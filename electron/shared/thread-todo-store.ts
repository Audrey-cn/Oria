/**
 * Thread-level TODO list store.
 *
 * Original New CC implementation. A per-thread task list the agent maintains for
 * multi-step work: read with the `todoList` tool, full-replaced with `todoWrite`.
 * Persisted via `database.ts` (`thread_todos` table). No external/derived code.
 */

import { databaseService } from '../services/database';

export type ThreadTodoStatus = 'pending' | 'in_progress' | 'completed';

export interface ThreadTodoItem {
  id: string;
  content: string;
  status: ThreadTodoStatus;
}

export interface ThreadTodoList {
  items: ThreadTodoItem[];
  /** ISO timestamp of the last write; empty string when never written. */
  updatedAt: string;
}

const STATUSES: ReadonlySet<ThreadTodoStatus> = new Set(['pending', 'in_progress', 'completed']);

function coerceStatus(value: unknown): ThreadTodoStatus {
  return typeof value === 'string' && STATUSES.has(value as ThreadTodoStatus)
    ? (value as ThreadTodoStatus)
    : 'pending';
}

/** Coerce arbitrary tool input into a clean, well-typed item list. */
export function normalizeTodoItems(raw: unknown): ThreadTodoItem[] {
  if (!Array.isArray(raw)) return [];
  const items: ThreadTodoItem[] = [];
  raw.forEach((entry, index) => {
    if (!entry || typeof entry !== 'object') return;
    const record = entry as Record<string, unknown>;
    const rawContent =
      typeof record.content === 'string'
        ? record.content
        : typeof record.title === 'string'
          ? record.title
          : '';
    const content = rawContent.trim();
    if (!content) return;
    const id = typeof record.id === 'string' && record.id ? record.id : `todo-${index + 1}`;
    items.push({ id, content, status: coerceStatus(record.status) });
  });
  return items;
}

class ThreadTodoStore {
  async get(threadId: string): Promise<ThreadTodoList> {
    const row = await databaseService.getThreadTodos(threadId);
    if (!row) return { items: [], updatedAt: '' };
    try {
      return { items: normalizeTodoItems(JSON.parse(row.todos_json)), updatedAt: row.updated_at };
    } catch {
      return { items: [], updatedAt: row.updated_at };
    }
  }

  async replace(threadId: string, rawItems: unknown): Promise<ThreadTodoList> {
    const items = normalizeTodoItems(rawItems);
    const updatedAt = new Date().toISOString();
    await databaseService.upsertThreadTodos(threadId, JSON.stringify(items), updatedAt);
    return { items, updatedAt };
  }
}

export const threadTodoStore = new ThreadTodoStore();

export function summarizeTodos(items: ThreadTodoItem[]): {
  total: number;
  completed: number;
  inProgress: number;
} {
  let completed = 0;
  let inProgress = 0;
  for (const item of items) {
    if (item.status === 'completed') completed += 1;
    else if (item.status === 'in_progress') inProgress += 1;
  }
  return { total: items.length, completed, inProgress };
}

/** Render the list as a compact checklist for the model to read back. */
export function renderTodoList(list: ThreadTodoList): string {
  if (list.items.length === 0) return 'The todo list is empty.';
  const mark = (status: ThreadTodoStatus): string =>
    status === 'completed' ? '[x]' : status === 'in_progress' ? '[~]' : '[ ]';
  return list.items.map((item) => `${mark(item.status)} ${item.content}`).join('\n');
}
