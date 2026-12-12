import { act, renderHook } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useOriaCoreMessageEditing } from '../../src/modules/oria-shell/hooks/useOriaCoreMessageEditing';
import { useOriaCorePromptSubmission } from '../../src/modules/oria-shell/hooks/useOriaCorePromptActions';
import { emptyOriaCoreChatProjection } from '../../src/modules/oria-shell/model/projectOriaCoreEvent';
import type { OriaCoreHistoryMessageView } from '../../src/modules/oria-shell/model/types';

const history: OriaCoreHistoryMessageView[] = [
  { role: 'system', content: 'internal', rowId: 1 },
  { role: 'user', content: 'First question', rowId: 2 },
  { role: 'assistant', content: 'First answer', rowId: 3 },
  { role: 'user', content: 'Original question', rowId: 4 },
  { role: 'assistant', content: 'Old answer', rowId: 5 },
];

afterEach(() => vi.unstubAllGlobals());

function setup(rows = history) {
  const activeSessionRef = { current: 'source' as string | null };
  const userIntentGenerationRef = { current: 0 };
  const setError = vi.fn();
  const getHistory = vi.fn(async () => rows);
  const branchSession = vi.fn(async () => {
    activeSessionRef.current = 'branch';
    return true;
  });
  const createSession = vi.fn(async () => {
    activeSessionRef.current = 'fresh';
    return 'fresh';
  });
  const submitPrompt = vi.fn(async () => true);
  vi.stubGlobal('electronAPI', { oriaCore: { getHistory } });
  const projection = {
    ...emptyOriaCoreChatProjection({ state: 'ready', version: '', commit: '' }),
    activeSessionId: 'source',
    sessions: [
      {
        sessionId: 'source',
        storedSessionId: 'stored',
        parentSessionId: null,
        title: 'Source',
        workspaceKind: 'project' as const,
        projectId: 'project',
        cwd: '/repo',
        profile: 'writer',
        updatedAt: null,
        pinned: false,
        semanticArchive: null,
      },
    ],
    messages: history
      .filter((row) => row.role !== 'system')
      .map((row) => ({
        id: `message-${row.rowId}`,
        role: row.role,
        content: String(row.content),
        rowId: row.rowId,
      })),
  };
  const hook = renderHook(() =>
    useOriaCoreMessageEditing({
      projection,
      activeSessionRef,
      userIntentGenerationRef,
      setError,
      branchSession,
      createSession,
      submitPrompt,
      language: 'en',
    })
  );
  return {
    ...hook,
    projection,
    activeSessionRef,
    userIntentGenerationRef,
    branchSession,
    createSession,
    submitPrompt,
    getHistory,
    setError,
  };
}

describe('Workbench native edit and resend', () => {
  it('keeps historical tool cards available while submitting and streaming another turn', async () => {
    vi.stubGlobal('electronAPI', {
      oriaCore: { submitPrompt: vi.fn(async () => ({ accepted: true })) },
    });
    const initial = {
      ...emptyOriaCoreChatProjection({ state: 'ready', version: '', commit: '' }),
      activeSessionId: 'source',
      tools: [
        {
          id: 'saved-tool',
          name: 'read_file',
          status: 'complete' as const,
          order: 0,
          receivedAt: 1,
          payload: {},
          result: 'saved output',
        },
      ],
    };
    const hook = renderHook(() => {
      const [projection, setProjection] = useState(initial);
      const submit = useOriaCorePromptSubmission({
        activeSessionRef: { current: 'source' },
        setProjection,
        setError: vi.fn(),
      });
      return { projection, submit };
    });
    await act(async () => expect(await hook.result.current.submit('Next question')).toBe(true));
    expect(hook.result.current.projection.tools).toEqual(initial.tools);
    expect(hook.result.current.projection.activeTurnStatus).toBe('running');
    expect(hook.result.current.projection.messages.at(-1)?.content).toBe('Next question');
  });
  it('branches before the edited turn and streams a clean replacement prompt', async () => {
    const test = setup();
    await act(async () =>
      expect(await test.result.current('message-4', '  Revised question  ')).toBe(true)
    );
    expect(test.branchSession).toHaveBeenCalledWith('source', 3);
    expect(test.submitPrompt).toHaveBeenCalledWith('Revised question', [], 'branch');
    expect(test.createSession).not.toHaveBeenCalled();
    expect(history[3].content).toBe('Original question');
  });

  it('locates the durable branch anchor for an optimistic prompt with an expanded attachment', async () => {
    const content =
      'Original question\n\nUser-provided attachment contents:\nFile "notes.txt":\nPrivate content';
    const test = setup(history.map((row) => (row.rowId === 4 ? { ...row, content } : row)));
    test.projection.messages.find((row) => row.id === 'message-4')!.rowId = undefined;
    await act(async () =>
      expect(await test.result.current('message-4', 'Revised question')).toBe(true)
    );
    expect(test.branchSession).toHaveBeenCalledWith('source', 3);
    expect(test.submitPrompt).toHaveBeenCalledWith('Revised question', [], 'branch');
  });

  it('restarts the first turn in the same workspace and profile without copying the old answer', async () => {
    const test = setup();
    await act(async () =>
      expect(await test.result.current('message-2', 'Replacement first question')).toBe(true)
    );
    expect(test.branchSession).not.toHaveBeenCalled();
    expect(test.createSession).toHaveBeenCalledWith({
      workspaceKind: 'project',
      projectId: 'project',
      cwd: '/repo',
      profile: 'writer',
    });
    expect(test.submitPrompt).toHaveBeenCalledWith('Replacement first question', [], 'fresh');
  });

  it('resolves a live message without a durable row id against the saved user suffix', async () => {
    const test = setup();
    test.projection.messages[2] = { id: 'optimistic', role: 'user', content: 'Original question' };
    test.rerender();
    await act(async () => expect(await test.result.current('optimistic', 'Edited')).toBe(true));
    expect(test.branchSession).toHaveBeenCalledWith('source', 3);
  });

  it('refuses an unresolved anchor instead of branching from the conversation tail', async () => {
    const test = setup(history.filter((row) => row.rowId !== 3));
    // A preceding user is a valid native anchor too; missing row IDs are not.
    test.getHistory.mockResolvedValue(history.map((row) => ({ ...row, rowId: undefined })));
    await act(async () => expect(await test.result.current('message-4', 'Edited')).toBe(false));
    expect(test.branchSession).not.toHaveBeenCalled();
    expect(test.submitPrompt).not.toHaveBeenCalled();
    expect(test.setError).toHaveBeenLastCalledWith(expect.stringContaining('history'));
  });

  it('does not navigate or submit if the user switches sessions during the history read', async () => {
    const test = setup();
    test.getHistory.mockImplementation(async () => {
      test.activeSessionRef.current = 'another';
      test.userIntentGenerationRef.current += 1;
      return history;
    });
    await act(async () => expect(await test.result.current('message-4', 'Edited')).toBe(false));
    expect(test.branchSession).not.toHaveBeenCalled();
    expect(test.submitPrompt).not.toHaveBeenCalled();
  });

  it('does not resend after a branch failed', async () => {
    const test = setup();
    test.branchSession.mockResolvedValue(false);
    await act(async () => expect(await test.result.current('message-4', 'Edited')).toBe(false));
    expect(test.submitPrompt).not.toHaveBeenCalled();
  });
});
