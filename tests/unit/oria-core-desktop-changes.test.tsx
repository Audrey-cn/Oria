import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useOriaCoreNewTabSignals } from '../../src/modules/oria-shell/hooks/useOriaCoreNewTabSignals';
import { useOriaCoreDesktopChanges } from '../../src/modules/oria-shell/hooks/useOriaCoreDesktopChanges';
import { useChangeReviewStore } from '../../src/features/change-review';
import type { AgentRunEvent } from '../../src/entities/run';
import { oriaCoreInvalidationBus } from '../../src/modules/oria-shell/model/oriaCoreInvalidationBus';

const snapshot = (paths = ['app.ts']) => ({
  rootPath: '/repo',
  changedFiles: paths.map((path) => ({ path, kind: 'modified' as const })),
});
const tool = (id: string, sessionId = 'session-1', status = 'complete') =>
  ({
    id,
    sessionId,
    kind: 'tool',
    toolName: 'replace_text',
    title: 'replace_text',
    status,
    timestamp: new Date(0),
  }) as AgentRunEvent;
let read: ReturnType<typeof vi.fn>;
let readDiff: ReturnType<typeof vi.fn>;
beforeEach(() => {
  read = vi.fn(async () => snapshot());
  readDiff = vi.fn(async ({ filePath }) => ({ filePath, content: 'new diff', source: 'git' }));
  vi.stubGlobal('electronAPI', {
    oriaCore: { readWorkspaceChanges: read, readWorkspaceFileDiff: readDiff },
    gitPanel: { revert: vi.fn(async () => ({ ok: true })) },
  });
  useChangeReviewStore.getState().setScope('session-1', '/repo');
});
afterEach(() => {
  cleanup();
  oriaCoreInvalidationBus.resetForTests();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('Hermes workspace changes', () => {
  it('keeps the badge live outside Changes and emits an authoritative empty snapshot after refresh', async () => {
    const { result } = renderHook(() => useOriaCoreDesktopChanges('session-1', false, []));
    await waitFor(() => expect(result.current.changedFileCount).toBe(1));
    read.mockResolvedValue(snapshot([]));
    await act(async () => {
      await result.current.refreshChanges();
    });
    expect(result.current.changedFileCount).toBe(0);
    expect(result.current.oriaCoreDiffEvents.at(-1)?.diffSummary).toMatchObject({
      fileCount: 0,
      files: [],
      hasChanges: false,
    });
  });

  it('updates the launcher badge from the same snapshot without a second read', async () => {
    const { result } = renderHook(() => {
      const changes = useOriaCoreDesktopChanges('session-1', false, []);
      const signals = useOriaCoreNewTabSignals({
        sessionId: 'session-1',
        language: 'en',
        runEvents: [],
        changedFileCount: changes.changedFileCount,
        terminalSessions: { sessions: [] } as unknown as Parameters<
          typeof useOriaCoreNewTabSignals
        >[0]['terminalSessions'],
        agentTerminals: [],
        previewTabs: [],
      });
      return { changes, signals };
    });
    await waitFor(() => expect(result.current.signals.launcherMeta.changes?.badge).toBe('1'));
    expect(read).toHaveBeenCalledTimes(1);
    read.mockResolvedValue(snapshot([]));
    await act(async () => {
      await result.current.changes.refreshChanges();
    });
    expect(result.current.signals.launcherMeta.changes).toBeUndefined();
  });

  it('ignores a stale read after a newer refresh in the same session', async () => {
    const { result } = renderHook(() => useOriaCoreDesktopChanges('session-1', false, []));
    await waitFor(() => expect(result.current.changedFileCount).toBe(1));
    let complete!: (value: ReturnType<typeof snapshot>) => void;
    read.mockImplementationOnce(
      () =>
        new Promise((r) => {
          complete = r;
        })
    );
    let older!: Promise<void>;
    act(() => {
      older = result.current.refreshChanges();
    });
    read.mockResolvedValue(snapshot(['new-one.ts', 'new-two.ts']));
    await act(async () => {
      await result.current.refreshChanges();
    });
    await act(async () => {
      complete(snapshot(['old.ts']));
      await older;
    });
    expect(result.current.changedFileCount).toBe(2);
  });

  it('coalesces same-session tool completions and refreshes the selected preview', async () => {
    const { result, rerender } = renderHook(
      ({ events }) => useOriaCoreDesktopChanges('session-1', true, events),
      { initialProps: { events: [] as AgentRunEvent[] } }
    );
    await waitFor(() => expect(result.current.changedFileCount).toBe(1));
    act(() => result.current.handleSelectChangeFile('app.ts'));
    await waitFor(() =>
      expect(useChangeReviewStore.getState().diffPreviews['app.ts']?.content).toBe('new diff')
    );
    vi.useFakeTimers();
    readDiff.mockResolvedValue({ filePath: 'app.ts', content: 'edited again', source: 'git' });
    rerender({ events: [tool('one')] });
    rerender({ events: [tool('one'), tool('two')] });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(250);
    });
    expect(read).toHaveBeenCalledTimes(2);
    expect(useChangeReviewStore.getState().diffPreviews['app.ts']?.content).toBe('edited again');
    rerender({ events: [tool('one'), tool('two'), tool('foreign', 'other-session')] });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(250);
    });
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('uses the session-bound Git discard IPC and normalizes failures', async () => {
    const listener = vi.fn();
    const unsubscribe = oriaCoreInvalidationBus.subscribe(['workspace'], listener);
    const { result } = renderHook(() => useOriaCoreDesktopChanges('session-1', true, []));
    await waitFor(() => expect(result.current.changedFileCount).toBe(1));
    vi.useFakeTimers();
    expect(await result.current.discardChangeFile('app.ts')).toEqual({ ok: true });
    expect(window.electronAPI.gitPanel!.revert).toHaveBeenCalledWith({
      sessionId: 'session-1',
      filePath: 'app.ts',
    });
    await act(async () => vi.advanceTimersByTimeAsync(200));
    expect(listener).toHaveBeenCalledTimes(1);
    vi.mocked(window.electronAPI.gitPanel!.revert).mockRejectedValue(new Error('Access denied'));
    expect(await result.current.discardChangeFile('app.ts')).toEqual({
      ok: false,
      error: 'Access denied',
    });
    await act(async () => vi.advanceTimersByTimeAsync(200));
    expect(listener).toHaveBeenCalledTimes(1);
    unsubscribe();
  });

  it('ignores a late snapshot from a previous session', async () => {
    let resolve!: (value: ReturnType<typeof snapshot>) => void;
    read.mockImplementationOnce(
      () =>
        new Promise((r) => {
          resolve = r;
        })
    );
    const { result, rerender } = renderHook(({ id }) => useOriaCoreDesktopChanges(id, false, []), {
      initialProps: { id: 'session-1' },
    });
    read.mockResolvedValue(snapshot(['other.ts']));
    rerender({ id: 'session-2' });
    await waitFor(() =>
      expect(result.current.oriaCoreDiffEvents.at(-1)?.diffSummary?.files?.[0]?.path).toBe(
        'other.ts'
      )
    );
    await act(async () => resolve(snapshot(['stale.ts'])));
    expect(result.current.oriaCoreDiffEvents.at(-1)?.diffSummary?.files?.[0]?.path).toBe(
      'other.ts'
    );
  });

  it('clears a removed file preview and reports read failures without erasing the last snapshot', async () => {
    const { result } = renderHook(() => useOriaCoreDesktopChanges('session-1', true, []));
    await waitFor(() => expect(result.current.changedFileCount).toBe(1));
    act(() => result.current.handleSelectChangeFile('app.ts'));
    await waitFor(() => expect(readDiff).toHaveBeenCalled());
    read.mockRejectedValueOnce(new Error('Git read failed'));
    await act(async () => {
      await result.current.refreshChanges();
    });
    expect(result.current.changesRead).toMatchObject({ stale: true, error: 'Git read failed' });
    expect(result.current.changedFileCount).toBe(1);
    read.mockResolvedValue(snapshot([]));
    await act(async () => {
      await result.current.refreshChanges();
    });
    expect(result.current.selectedChangeFile).toBeUndefined();
    expect(useChangeReviewStore.getState().diffPreviews['app.ts']).toBeUndefined();
  });
});
