import { create } from 'zustand';
import type { ThreadTodoItem, ThreadTodoList, ThreadTodoStatus } from '../../agent/types';
import { extractPlanTodos, mergePlanTodosForRenderer } from '../todo-sync/plan-todo-sync';

interface TodoState {
  activeThreadTodos: ThreadTodoList | null;
  setActiveThreadTodoStatus: (todoId: string, status: ThreadTodoStatus) => Promise<boolean>;
  setActiveThreadTodos: (todos: ThreadTodoList | null) => void;
  clearActiveThreadTodos: () => Promise<boolean>;
  syncPlanTodosFromMarkdown: (options: {
    threadId: string;
    markdown: string;
    planId: string;
    relativePath: string;
  }) => ThreadTodoList;
}

function nextUpdateTime(): string {
  return new Date().toISOString();
}

function persistableItems(items: ThreadTodoItem[]) {
  return items.map(({ id, content, status }) => ({ id, content, status }));
}

export const useTodoStore = create<TodoState>((set, get) => ({
  activeThreadTodos: null,

  setActiveThreadTodoStatus: async (todoId: string, status: ThreadTodoStatus): Promise<boolean> => {
    const current = get().activeThreadTodos;
    if (!current) return false;

    const items = current.items.map((item): ThreadTodoItem => {
      if (item.id !== todoId) return item;
      return { ...item, status, updatedAt: nextUpdateTime() };
    });

    const api = window.electronAPI?.agent?.replaceThreadTodos;
    if (!api) return false;
    try {
      await api(current.threadId, persistableItems(items));
    } catch {
      return false;
    }

    set({
      activeThreadTodos: {
        ...current,
        items,
        updatedAt: nextUpdateTime(),
      },
    });
    return true;
  },

  setActiveThreadTodos: (todos: ThreadTodoList | null) => {
    set({ activeThreadTodos: todos });
  },

  clearActiveThreadTodos: async (): Promise<boolean> => {
    const current = get().activeThreadTodos;
    if (!current) return true;
    const api = window.electronAPI?.agent?.replaceThreadTodos;
    if (!api) return false;
    try {
      await api(current.threadId, []);
    } catch {
      return false;
    }
    set({ activeThreadTodos: null });
    return true;
  },

  syncPlanTodosFromMarkdown: (options): ThreadTodoList => {
    const now = nextUpdateTime();
    const planItems = extractPlanTodos({
      markdown: options.markdown,
      threadId: options.threadId,
      planId: options.planId,
      relativePath: options.relativePath,
      now,
    });
    const existing = get().activeThreadTodos;
    const todos = mergePlanTodosForRenderer({
      threadId: options.threadId,
      existing,
      planItems,
      now,
    });
    set({ activeThreadTodos: todos });
    return todos;
  },
}));
