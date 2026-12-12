import { EventEmitter } from 'node:events';
import type { IpcRenderer } from 'electron';
import { act, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { createHarnessProgressApi } from '../../electron/preload-api/harness-progress';
import { useHarnessProgress } from '../../src/modules/harness-ui/useHarnessProgress';

afterEach(() => vi.unstubAllGlobals());

it('clears all progress on session changes and ignores events from other sessions', () => {
  const ipc = new EventEmitter();
  vi.stubGlobal('electronAPI', {
    harnessProgress: createHarnessProgressApi(ipc as unknown as IpcRenderer),
  });
  const focus = { focus: 'Checking files', updatedAt: '2026-12-06T00:00:00Z' };
  const steps = {
    steps: [],
    totalCount: 0,
    completedCount: 0,
    inProgressCount: 0,
    failedCount: 0,
    percent: 0,
    updatedAt: focus.updatedAt,
  };
  const question = {
    questions: [{ question: 'Which file?', options: ['README'], isMultiSelect: false }],
    createdAt: focus.updatedAt,
  };
  const emitProgress = (sessionId: string) => {
    act(() => {
      ipc.emit('oria:progress-focus', {}, focus, sessionId);
      ipc.emit('oria:progress-steps', {}, steps, sessionId);
      ipc.emit('oria:progress-question', {}, question, sessionId);
    });
  };
  const empty = { focus: null, steps: null, pendingQuestion: null };
  const { result, rerender } = renderHook(
    ({ sessionId }: { sessionId: string | null }) => useHarnessProgress(sessionId),
    { initialProps: { sessionId: 'session-a' } }
  );

  emitProgress('session-a');
  expect(result.current).toMatchObject({ focus, steps, pendingQuestion: question });
  rerender({ sessionId: 'session-b' });
  expect(result.current).toMatchObject(empty);
  emitProgress('session-a');
  expect(result.current).toMatchObject(empty);
  emitProgress('session-b');
  expect(result.current).toMatchObject({ focus, steps, pendingQuestion: question });
  rerender({ sessionId: null });
  emitProgress('session-b');
  expect(result.current).toMatchObject(empty);
  rerender({ sessionId: 'session-a' });
  expect(result.current).toMatchObject(empty);
});
