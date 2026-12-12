import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useTodoStore } from '../../src/shared/stores/useTodoStore';

const replaceThreadTodos = vi.fn();

describe('Todo renderer persistence', () => {
  beforeEach(() => {
    replaceThreadTodos.mockReset().mockResolvedValue({ ok: true });
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: { electronAPI: { agent: { replaceThreadTodos } } },
    });
    useTodoStore.setState({
      activeThreadTodos: {
        threadId: 'thread-1',
        updatedAt: '2026-07-28T00:00:00.000Z',
        items: [
          {
            id: 'todo-1',
            content: 'Verify settings',
            status: 'pending',
            createdAt: '2026-07-28T00:00:00.000Z',
            updatedAt: '2026-07-28T00:00:00.000Z',
          },
        ],
      },
    });
  });

  it('persists a status change before updating the visible list', async () => {
    await expect(
      useTodoStore.getState().setActiveThreadTodoStatus('todo-1', 'completed')
    ).resolves.toBe(true);

    expect(replaceThreadTodos).toHaveBeenCalledWith('thread-1', [
      { id: 'todo-1', content: 'Verify settings', status: 'completed' },
    ]);
    expect(useTodoStore.getState().activeThreadTodos?.items[0]?.status).toBe('completed');
  });

  it('persists an empty list when clearing todos', async () => {
    await expect(useTodoStore.getState().clearActiveThreadTodos()).resolves.toBe(true);

    expect(replaceThreadTodos).toHaveBeenCalledWith('thread-1', []);
    expect(useTodoStore.getState().activeThreadTodos).toBeNull();
  });
});
