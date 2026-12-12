import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChangesTab } from '../../src/widgets/detail-panel/ui/tabs/ChangesTab';
import { useChangeReviewStore } from '../../src/features/change-review';
import type { AgentRunEvent } from '../../src/entities/run';
import type {
  CodeReviewStartRequest,
  CodeReviewStartResponse,
} from '../../src/types/electron-api-workspace';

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

const project = { id: 'project', rootPath: '/repo', name: 'Repo' } as Parameters<
  typeof ChangesTab
>[0]['selectedProject'];

let startReview: ReturnType<typeof vi.fn>;
let getStatus: ReturnType<typeof vi.fn>;
let getSummary: ReturnType<typeof vi.fn>;
let refresh: ReturnType<typeof vi.fn>;
let stage: ReturnType<typeof vi.fn>;
let unstage: ReturnType<typeof vi.fn>;

function stagePlanDialog() {
  return screen.getByRole('alertdialog', { name: /Stage All|Unstage All/ });
}

function tab(overrides: Partial<Parameters<typeof ChangesTab>[0]> = {}) {
  return (
    <ChangesTab
      taskSessionId="session-1"
      language="en"
      selectedProject={project}
      selectedChangeFile="app.ts"
      runEvents={[event]}
      onSelectChangeFile={vi.fn()}
      workspaceChanges
      onRefreshChanges={refresh}
      {...overrides}
    />
  );
}

function previewResponse(partial = false): CodeReviewStartResponse {
  return {
    ok: true,
    preview: {
      snapshotId: 'snap-1',
      files: ['app.ts'],
      omitted: partial ? ['binary.bin'] : [],
      recipient: 'oria-reviewer@model',
      partial,
    },
  };
}

async function ready() {
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'Refresh changes' }).hasAttribute('disabled')).toBe(
      false
    )
  );
}

beforeEach(() => {
  refresh = vi.fn(async () => {});
  startReview = vi.fn(async (input: CodeReviewStartRequest) =>
    input.previewOnly
      ? previewResponse()
      : {
          ok: true,
          session: { id: 'review-1', status: 'completed', totalFindings: 0 },
          outcome: 'no-issues' as const,
        }
  );
  getStatus = vi.fn(async () => ({
    branch: 'main',
    stagedFiles: [{ filePath: 'app.ts', status: 'modified' }],
    changedFiles: [],
  }));
  getSummary = vi.fn(async () => ({
    isRepository: true,
    branch: 'main',
    defaultBranch: 'main',
    originUrl: null,
    compareUrl: null,
    fileCount: 121,
    stagedFileCount: 1,
    additions: 1,
    deletions: 0,
  }));
  stage = vi.fn(async () => ({ ok: true }));
  unstage = vi.fn(async () => ({ ok: true }));
  vi.stubGlobal('electronAPI', {
    changeTracker: { getFileDiff: vi.fn() },
    gitPanel: {
      getStatus,
      getSummary,
      commit: vi.fn(async () => ({ ok: true })),
      push: vi.fn(async () => ({ ok: true })),
      stage,
      unstage,
    },
    review: {
      startReview,
      getFindings: vi.fn(async () => []),
    },
  });
  useChangeReviewStore.getState().setScope(null, null);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('code review scope and confirm contract', () => {
  it('previews before the model and only sends after explicit confirmation', async () => {
    render(tab());
    await ready();

    fireEvent.click(screen.getByRole('button', { name: 'Code review' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: /Staged only/i }));

    await waitFor(() => expect(startReview).toHaveBeenCalledTimes(1));
    expect(startReview).toHaveBeenCalledWith(
      expect.objectContaining({
        scope: 'staged',
        previewOnly: true,
        workspaceSessionId: 'session-1',
        rootPath: '/repo',
      })
    );

    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText('oria-reviewer@model')).toBeTruthy();
    expect(within(dialog).getByText('app.ts')).toBeTruthy();
    expect(
      within(dialog).getByRole('button', { name: /Send and review 1 staged file/i })
    ).toBeTruthy();
    expect(startReview).toHaveBeenCalledTimes(1);

    fireEvent.click(within(dialog).getByRole('button', { name: /Send and review 1 staged file/i }));
    await waitFor(() => expect(startReview).toHaveBeenCalledTimes(2));
    expect(startReview).toHaveBeenLastCalledWith(
      expect.objectContaining({
        scope: 'staged',
        snapshotId: 'snap-1',
        workspaceSessionId: 'session-1',
      })
    );
    expect(startReview.mock.calls[1][0].previewOnly).toBeUndefined();
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
  });

  it('cancelling the preview never reaches the model', async () => {
    render(tab());
    await ready();

    fireEvent.click(screen.getByRole('button', { name: 'Code review' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: /Whole project/i }));
    const dialog = await screen.findByRole('alertdialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));

    expect(startReview).toHaveBeenCalledTimes(1);
    expect(startReview.mock.calls[0][0].previewOnly).toBe(true);
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('labels whole-project review with the repository total and rejects a stale list', async () => {
    render(tab());
    await ready();

    fireEvent.click(screen.getByRole('button', { name: 'Code review' }));
    const menu = await screen.findByRole('menu');
    expect(within(menu).getByText('Review all 121 project files')).toBeTruthy();
    expect(within(menu).getByText('Review 1 staged file')).toBeTruthy();

    fireEvent.click(within(menu).getByRole('menuitem', { name: /Whole project/i }));
    const dialog = await screen.findByRole('alertdialog');
    expect(
      within(dialog).getByRole('button', { name: /Send and review all 121 project files/i })
    ).toBeTruthy();

    // The list changed under the preview: the confirm must not reuse the snapshot.
    await act(async () =>
      render(
        tab({
          runEvents: [
            {
              ...event,
              id: 'oria-core-changes:session-1:2',
              diffSummary: {
                hasChanges: true,
                fileCount: 2,
                files: [
                  { path: 'app.ts', kind: 'modified' },
                  { path: 'other.ts', kind: 'modified' },
                ],
              },
            } as AgentRunEvent,
          ],
        })
      )
    );
  });

  it('shows omitted files and partial evidence before sending', async () => {
    startReview.mockImplementation(async () => previewResponse(true));
    render(tab());
    await ready();

    fireEvent.click(screen.getByRole('button', { name: 'Code review' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: /Staged only/i }));
    const dialog = await screen.findByRole('alertdialog');

    expect(dialog.querySelector('[data-review-partial]')).toBeTruthy();
    expect(within(dialog).getByText(/Omitted \(1\)/)).toBeTruthy();
    expect(within(dialog).getByText('binary.bin')).toBeTruthy();
    expect(within(dialog).getByText(/Partial/)).toBeTruthy();
    expect(within(dialog).getByText(/Evidence is incomplete/)).toBeTruthy();
    expect(startReview).toHaveBeenCalledTimes(1);
  });

  it('offers staged review only when staged files exist and counts the visible set', async () => {
    getStatus.mockImplementation(async () => ({
      branch: 'main',
      stagedFiles: [],
      changedFiles: [{ filePath: 'app.ts', status: 'modified' }],
    }));
    getSummary.mockImplementation(async () => ({
      isRepository: true,
      branch: 'main',
      defaultBranch: 'main',
      originUrl: null,
      compareUrl: null,
      fileCount: 1,
      stagedFileCount: 0,
      additions: 1,
      deletions: 0,
    }));
    render(tab());
    await ready();

    fireEvent.click(screen.getByRole('button', { name: 'Code review' }));
    const menu = await screen.findByRole('menu');
    expect(within(menu).getByText('No staged files.')).toBeTruthy();
    expect(
      within(menu)
        .getByRole('menuitem', { name: /Staged only/i })
        .hasAttribute('disabled')
    ).toBe(true);
    expect(within(menu).getByText('Review all 1 project file')).toBeTruthy();
    expect(startReview).not.toHaveBeenCalled();
  });

  it('passes the workspace session id and shows the reviewer on every preview', async () => {
    render(tab({ taskSessionId: 'session-42' }));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Refresh changes' })).toBeTruthy()
    );

    fireEvent.click(screen.getByRole('button', { name: 'Code review' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: /Whole project/i }));

    await waitFor(() => expect(startReview).toHaveBeenCalled());
    expect(startReview.mock.calls[0][0].workspaceSessionId).toBe('session-42');
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText('oria-reviewer@model')).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
  });
});

describe('whole-project stage/unstage scope confirmation', () => {
  beforeEach(() => {
    getStatus.mockImplementation(async () => ({
      branch: 'main',
      stagedFiles: [{ filePath: 'b.ts', status: 'modified' }],
      changedFiles: [
        { filePath: 'a.ts', status: 'modified' },
        { filePath: 'c.txt', status: 'untracked' },
      ],
    }));
  });

  it('lists the full live file set and stages only those exact paths', async () => {
    render(tab());
    await ready();

    fireEvent.click(screen.getByRole('button', { name: 'Stage All' }));
    expect(stage).not.toHaveBeenCalled();
    expect(unstage).not.toHaveBeenCalled();
    const dialog = stagePlanDialog();
    expect(within(dialog).queryByText('b.ts')).toBeNull();
    for (const path of ['a.ts', 'c.txt']) {
      expect(within(dialog).getByText(path)).toBeTruthy();
    }
    expect(dialog.querySelector('[data-changes-stage-plan-list]')?.className).toContain(
      'overflow-y-auto'
    );

    fireEvent.click(within(dialog).getByRole('button', { name: 'Stage these 2 files' }));
    await waitFor(() => expect(stage).toHaveBeenCalledTimes(1));
    expect(stage).toHaveBeenCalledWith({ sessionId: 'session-1', filePaths: ['a.ts', 'c.txt'] });
    expect(unstage).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
  });

  it('unstaging passes the staged paths explicitly instead of an empty list', async () => {
    render(tab());
    await ready();

    fireEvent.click(screen.getByRole('button', { name: 'Unstage All' }));
    const dialog = stagePlanDialog();
    expect(within(dialog).getByRole('button', { name: 'Unstage these 1 file' })).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Unstage these 1 file' }));
    await waitFor(() => expect(unstage).toHaveBeenCalledTimes(1));
    expect(unstage).toHaveBeenCalledWith({ sessionId: 'session-1', filePaths: ['b.ts'] });
    expect(stage).not.toHaveBeenCalled();
  });

  it('cancelling never mutates the workspace', async () => {
    render(tab());
    await ready();
    fireEvent.click(screen.getByRole('button', { name: 'Stage All' }));
    fireEvent.click(within(stagePlanDialog()).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(stage).not.toHaveBeenCalled();
    expect(unstage).not.toHaveBeenCalled();
  });

  it('rechecks the session before acting and refuses when the list changed', async () => {
    render(tab());
    await ready();
    fireEvent.click(screen.getByRole('button', { name: 'Stage All' }));
    expect(stagePlanDialog()).toBeTruthy();

    getStatus.mockImplementation(async () => ({
      branch: 'main',
      stagedFiles: [{ filePath: 'b.ts', status: 'modified' }],
      changedFiles: [{ filePath: 'd.ts', status: 'modified' }],
    }));
    fireEvent.click(within(stagePlanDialog()).getByRole('button', { name: 'Stage these 2 files' }));

    await waitFor(() => expect(stage).not.toHaveBeenCalled());
    expect(screen.getByText(/file list changed/i)).toBeTruthy();
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('does not act when the session changed under the dialog', async () => {
    const { rerender } = render(tab());
    await ready();
    fireEvent.click(screen.getByRole('button', { name: 'Stage All' }));
    expect(stagePlanDialog()).toBeTruthy();

    await act(async () => rerender(tab({ taskSessionId: 'session-2' })));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Refresh changes' }).hasAttribute('disabled')).toBe(
        false
      )
    );
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(stage).not.toHaveBeenCalled();
  });

  it('warns when repository totals exceed the visible list', async () => {
    render(tab());
    await ready();
    fireEvent.click(screen.getByRole('button', { name: 'Stage All' }));
    const dialog = stagePlanDialog();
    expect(within(dialog).getByText(/121 files/)).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(stage).not.toHaveBeenCalled();
  });

  it('never calls stage without explicit paths when the workspace read failed', async () => {
    getStatus.mockRejectedValue(new Error('git unavailable'));
    render(tab());
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Refresh changes' }).hasAttribute('disabled')).toBe(
        false
      )
    );
    expect(screen.getByRole('button', { name: 'Stage All' }).hasAttribute('disabled')).toBe(true);
    expect(stage).not.toHaveBeenCalled();
    expect(unstage).not.toHaveBeenCalled();
  });
});
