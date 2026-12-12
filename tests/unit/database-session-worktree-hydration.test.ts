import React from 'react';
import { renderToString } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChatSession } from '../../src/entities/session';

const BINDING_ID = '6d36f582-a575-42e8-a322-e95dbdf50f8d';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

function databaseRow(id: string, kind: 'root' | 'subagent') {
  return {
    id,
    title: id,
    description: '',
    updated_at: '2026-07-29T00:00:00.000Z',
    mode: 'code',
    project_id: 'project-one',
    workspace_root: '/managed/worktree',
    workspace_kind: 'project',
    worktree_binding_id: BINDING_ID,
    session_kind: kind,
    parent_session_id: kind === 'subagent' ? 'root-task' : null,
    archived_at: null,
  };
}

async function renderDatabaseHook(database: Record<string, unknown>) {
  vi.stubGlobal('window', { electronAPI: { database } });
  const { useDatabase } = await import('../../src/hooks/useDatabase');
  let controller: ReturnType<typeof useDatabase> | undefined;
  function Probe() {
    controller = useDatabase();
    return null;
  }
  renderToString(React.createElement(Probe));
  if (!controller) throw new Error('Database hook did not render.');
  return controller;
}

describe('session worktree binding renderer round-trip', () => {
  it('hydrates ownership only for a root task while retaining project workspace semantics', async () => {
    const controller = await renderDatabaseHook({
      getAllSessions: async () => [
        databaseRow('root-task', 'root'),
        databaseRow('child', 'subagent'),
      ],
    });

    const sessions = await controller.getAllSessions();

    expect(sessions[0]).toMatchObject({
      id: 'root-task',
      workspaceKind: 'project',
      workspaceRoot: '/managed/worktree',
      worktreeBindingId: BINDING_ID,
      kind: 'root',
    });
    expect(sessions[1]).toMatchObject({
      id: 'child',
      workspaceKind: 'project',
      workspaceRoot: '/managed/worktree',
      worktreeBindingId: undefined,
      kind: 'subagent',
      parentSessionId: 'root-task',
    });
  });

  it('passes root ownership through the database preload create contract', async () => {
    const createSession = vi.fn(async () => true);
    const controller = await renderDatabaseHook({ createSession });
    const session = {
      id: 'root-task',
      title: 'Root task',
      description: '',
      mode: 'auto',
      projectId: 'project-one',
      workspaceRoot: '/managed/worktree',
      workspaceKind: 'project',
      worktreeBindingId: BINDING_ID,
      kind: 'root',
    } satisfies Omit<ChatSession, 'updatedAt' | 'messages'>;

    await expect(controller.createSession(session)).resolves.toBe(true);
    expect(createSession).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceKind: 'project',
        worktreeBindingId: BINDING_ID,
        kind: 'root',
      })
    );
  });
});
