import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChangesTab } from '../../src/widgets/detail-panel/ui/tabs/ChangesTab';
import { useChangeReviewStore } from '../../src/features/change-review';
import type { AgentRunEvent } from '../../src/entities/run';

const event = {
  id: 'oria-core-changes:session-1:1',
  sessionId: 'session-1',
  kind: 'diff',
  title: 'Workspace changes',
  status: 'complete',
  timestamp: new Date(0),
  diffSummary: {
    hasChanges: true,
    fileCount: 1,
    additions: 1,
    deletions: 0,
    files: [{ path: 'app.ts', kind: 'modified', additions: 1 }],
  },
} as AgentRunEvent;
let discard: ReturnType<typeof vi.fn>;
let refresh: ReturnType<typeof vi.fn>;
let legacyDiff: ReturnType<typeof vi.fn>;
const project = { id: 'project', rootPath: '/repo', name: 'Repo' } as Parameters<
  typeof ChangesTab
>[0]['selectedProject'];
function tab(events = [event]) {
  return (
    <ChangesTab
      taskSessionId="session-1"
      language="en"
      selectedProject={project}
      selectedChangeFile="app.ts"
      runEvents={events}
      onSelectChangeFile={vi.fn()}
      workspaceChanges
      onRefreshChanges={refresh}
      onDiscardChangeFile={discard}
    />
  );
}
beforeEach(() => {
  discard = vi.fn(async () => ({ ok: true }));
  refresh = vi.fn(async () => {});
  legacyDiff = vi.fn();
  vi.stubGlobal('electronAPI', {
    changeTracker: { getFileDiff: legacyDiff },
    gitPanel: {
      getStatus: vi.fn(async () => ({
        branch: 'main',
        stagedFiles: [],
        changedFiles: [{ filePath: 'app.ts', status: 'modified' }],
      })),
      getSummary: vi.fn(async () => ({
        isRepository: true,
        branch: 'main',
        defaultBranch: 'main',
        originUrl: null,
        compareUrl: null,
        fileCount: 1,
        stagedFileCount: 1,
        additions: 1,
        deletions: 0,
      })),
      commit: vi.fn(async () => ({ ok: true })),
      push: vi.fn(async () => ({ ok: true })),
      stage: vi.fn(async () => ({ ok: true })),
    },
  });
  useChangeReviewStore.getState().setScope(null, null);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('workspace Changes actions', () => {
  it('does not present historical tool diffs as current workspace files before a snapshot arrives', async () => {
    render(tab([{ ...event, id: 'old-tool-diff' }]));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Refresh changes' }).hasAttribute('disabled')).toBe(
        false
      )
    );
    expect(screen.queryByText('app.ts')).toBeNull();
    expect(screen.getByText('No file changes yet')).toBeTruthy();
  });

  it('requires explicit confirmation and leaves the file untouched when cancelled', async () => {
    render(tab());
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Refresh changes' }).hasAttribute('disabled')).toBe(
        false
      )
    );
    fireEvent.click(screen.getByRole('button', { name: 'Discard app.ts' }));
    const dialog = screen.getByRole('alertdialog');
    expect(dialog.textContent).toContain('app.ts');
    expect(discard).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(discard).not.toHaveBeenCalled();
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(legacyDiff).not.toHaveBeenCalled();
  });

  it('discards the exact file after confirmation and refreshes list/badge', async () => {
    render(tab());
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Refresh changes' }).hasAttribute('disabled')).toBe(
        false
      )
    );
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    fireEvent.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Discard' })
    );
    await waitFor(() => expect(discard).toHaveBeenCalledWith('app.ts'));
    await waitFor(() => expect(refresh).toHaveBeenCalled());
  });

  it.each(['result', 'rejection'])(
    'keeps file visible and exposes a %s IPC failure',
    async (kind) => {
      if (kind === 'result') discard.mockResolvedValue({ ok: false, error: 'Permission denied' });
      else discard.mockRejectedValue(new Error('Permission denied'));
      render(tab());
      await waitFor(() =>
        expect(
          screen.getByRole('button', { name: 'Refresh changes' }).hasAttribute('disabled')
        ).toBe(false)
      );
      fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
      fireEvent.click(
        within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Discard' })
      );
      expect(await screen.findByText('Permission denied')).toBeTruthy();
      expect(screen.getAllByText('app.ts').length).toBeGreaterThan(0);
      expect(refresh).not.toHaveBeenCalled();
    }
  );

  it('refreshes on demand and removes historical rows after an empty workspace snapshot', async () => {
    const { rerender } = render(tab());
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Refresh changes' }).hasAttribute('disabled')).toBe(
        false
      )
    );
    fireEvent.click(screen.getByRole('button', { name: 'Refresh changes' }));
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
    await act(async () =>
      rerender(
        tab([
          {
            ...event,
            id: 'oria-core-changes:session-1:2',
            diffSummary: { ...event.diffSummary!, hasChanges: false, fileCount: 0, files: [] },
          },
        ])
      )
    );
    expect(screen.queryByText('app.ts')).toBeNull();
    expect(screen.getByText('No file changes yet')).toBeTruthy();
  });

  it('stages an untracked file preview through the workspace Git authority', async () => {
    vi.mocked(window.electronAPI.gitPanel!.getStatus).mockResolvedValue({
      branch: 'main',
      stagedFiles: [],
      changedFiles: [{ status: 'untracked', filePath: 'app.ts' }],
    });
    render(tab());
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Refresh changes' }).hasAttribute('disabled')).toBe(
        false
      )
    );
    act(() =>
      useChangeReviewStore.setState({
        diffPreviews: { 'app.ts': { filePath: 'app.ts', content: 'new file', source: 'preview' } },
      })
    );
    fireEvent.click(screen.getByRole('button', { name: 'Stage in git' }));
    await waitFor(() =>
      expect(window.electronAPI.gitPanel!.stage).toHaveBeenCalledWith({
        sessionId: 'session-1',
        filePaths: ['app.ts'],
      })
    );
    expect(refresh).toHaveBeenCalled();
  });

  it('commits staged files from the inline form and pushes through Git IPC', async () => {
    render(tab());
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Refresh changes' }).hasAttribute('disabled')).toBe(
        false
      )
    );
    const message = await screen.findByRole('textbox', { name: 'Inline commit message' });
    fireEvent.change(message, { target: { value: 'Fix app' } });
    fireEvent.click(screen.getByRole('button', { name: 'Commit and push staged changes' }));
    await waitFor(() =>
      expect(window.electronAPI.gitPanel!.commit).toHaveBeenCalledWith({
        sessionId: 'session-1',
        message: 'Fix app',
      })
    );
    expect(window.electronAPI.gitPanel!.stage).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(window.electronAPI.gitPanel!.push).toHaveBeenCalledWith({ sessionId: 'session-1' })
    );
    expect(vi.mocked(window.electronAPI.gitPanel!.commit).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(window.electronAPI.gitPanel!.push).mock.invocationCallOrder[0]
    );
    await act(async () => {});
  });
});
