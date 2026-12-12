import { useState } from 'react';
import { InputArea } from '../../src/widgets/composer/ui/InputArea';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChangesTab } from '../../src/widgets/detail-panel/ui/tabs/ChangesTab';
import { useChangeReviewStore } from '../../src/features/change-review';
import { COMPOSER_DIAGNOSTIC_EVENT } from '../../src/shared/events/workbenchEvents';
import type { AgentRunEvent } from '../../src/entities/run';

const patch =
  'diff --git a/app.ts b/app.ts\nindex 1234567..abcdef0 100644\n--- a/app.ts\n+++ b/app.ts\n@@ -1 +1 @@\n-old\n+new\n';
const summary = {
  isRepository: true,
  branch: 'main',
  defaultBranch: 'main',
  originUrl: null,
  compareUrl: null,
  fileCount: 1,
  stagedFileCount: 1,
  additions: 1,
  deletions: 1,
};
const event = {
  id: 'oria-core-changes:s:1',
  sessionId: 's',
  kind: 'diff',
  title: 'Changes',
  status: 'complete',
  timestamp: new Date(0),
  diffSummary: { hasChanges: true, fileCount: 1, files: [{ path: 'app.ts', kind: 'modified' }] },
} as AgentRunEvent;
let refresh: ReturnType<typeof vi.fn>;
let api: Record<string, ReturnType<typeof vi.fn>>;
function tab(sessionId = 's') {
  return (
    <ChangesTab
      workspaceChanges
      taskSessionId={sessionId}
      language="en"
      selectedChangeFile="app.ts"
      runEvents={[{ ...event, sessionId, id: `oria-core-changes:${sessionId}:1` }]}
      onRefreshChanges={refresh}
      onSelectChangeFile={vi.fn()}
    />
  );
}
function Composer() {
  const [input, setInput] = useState('Existing draft');
  return (
    <InputArea
      sessionId="s"
      input={input}
      onInputChange={setInput}
      isResponding={false}
      modelProvider="openai"
      modelName="codex"
      mode="agent"
      runMode="standard"
      language="en"
      hasMessages
      agentStatus="configured"
      onSend={() => true}
      onOpenSettings={() => undefined}
      onStop={() => true}
      onSteer={() => true}
    />
  );
}
beforeEach(() => {
  refresh = vi.fn(async () => {});
  api = {
    getStatus: vi.fn(async () => ({
      branch: 'main',
      stagedFiles: [],
      changedFiles: [{ filePath: 'app.ts', status: 'modified' }],
    })),
    getSummary: vi.fn(async () => summary),
    listBranches: vi.fn(async () => ({
      ok: true,
      branches: [
        { name: 'main', current: true },
        { name: 'feature', current: false },
      ],
    })),
    switchBranch: vi.fn(async () => ({ ok: true })),
    stage: vi.fn(async () => ({ ok: true })),
    unstage: vi.fn(async () => ({ ok: true })),
    revert: vi.fn(async () => ({ ok: true })),
    commit: vi.fn(async () => ({ ok: true })),
    push: vi.fn(async () => ({ ok: true })),
    getDiff: vi.fn(async () => ({ ok: true, diff: patch })),
    applyHunkPatch: vi.fn(async () => ({ ok: true })),
  };
  vi.stubGlobal('electronAPI', { gitPanel: api });
  useChangeReviewStore.getState().setScope(null, null);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
async function ready() {
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'Refresh changes' }).hasAttribute('disabled')).toBe(
      false
    )
  );
}

describe('Round 4B workspace Git integration', () => {
  it('replaces legacy acceptance with Stage All / Unstage All and refreshes Git plus snapshot', async () => {
    render(tab());
    await ready();
    expect(screen.queryByRole('button', { name: 'Accept All' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Keep' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Stage All' }));
    expect(api.stage).not.toHaveBeenCalled();
    fireEvent.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Stage these 1 file' })
    );
    await waitFor(() =>
      expect(api.stage).toHaveBeenCalledWith({ sessionId: 's', filePaths: ['app.ts'] })
    );
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
    expect(api.getStatus.mock.calls.length).toBeGreaterThan(1);
  });
  it('unstages all through Git and discards exact file only after confirmation without a project', async () => {
    api.getStatus.mockResolvedValue({
      branch: 'main',
      stagedFiles: [{ filePath: 'app.ts', status: 'modified' }],
      changedFiles: [],
    });
    render(tab());
    await ready();
    fireEvent.click(screen.getByRole('button', { name: 'Unstage All' }));
    expect(api.unstage).not.toHaveBeenCalled();
    fireEvent.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Unstage these 1 file' })
    );
    await waitFor(() =>
      expect(api.unstage).toHaveBeenCalledWith({ sessionId: 's', filePaths: ['app.ts'] })
    );
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    expect(api.revert).not.toHaveBeenCalled();
    fireEvent.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Discard' })
    );
    await waitFor(() =>
      expect(api.revert).toHaveBeenCalledWith({ sessionId: 's', filePath: 'app.ts' })
    );
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(2));
  });
  it('stages the displayed hunk and confirms before reverting it, with preview refresh', async () => {
    render(tab());
    await ready();
    fireEvent.click(await screen.findByRole('button', { name: 'Stage Hunk' }));
    await waitFor(() =>
      expect(api.applyHunkPatch).toHaveBeenCalledWith({ sessionId: 's', patch, action: 'stage' })
    );
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
    fireEvent.click(await screen.findByRole('button', { name: 'Revert Hunk' }));
    expect(api.applyHunkPatch).toHaveBeenCalledTimes(1);
    fireEvent.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Discard' })
    );
    await waitFor(() =>
      expect(api.applyHunkPatch).toHaveBeenLastCalledWith({
        sessionId: 's',
        patch,
        action: 'revert',
      })
    );
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(2));
    expect(api.getDiff.mock.calls.length).toBeGreaterThan(1);
  });
  it('commits inline with Ctrl+Enter and switches branches through the popover', async () => {
    render(tab());
    await ready();
    const input = await screen.findByRole('textbox', { name: 'Inline commit message' });
    fireEvent.change(input, { target: { value: 'Ship changes' } });
    fireEvent.keyDown(input, { key: 'Enter', ctrlKey: true });
    await waitFor(() =>
      expect(api.commit).toHaveBeenCalledWith({ sessionId: 's', message: 'Ship changes' })
    );
    await waitFor(() => expect((input as HTMLTextAreaElement).value).toBe(''));
    fireEvent.click(screen.getByRole('button', { name: 'Switch branch' }));
    fireEvent.click(await screen.findByRole('menuitemradio', { name: 'feature' }));
    await waitFor(() =>
      expect(api.switchBranch).toHaveBeenCalledWith({ sessionId: 's', branchName: 'feature' })
    );
  });
  it('commits before pushing and never pushes a failed commit', async () => {
    render(tab());
    await ready();
    const input = await screen.findByRole('textbox', { name: 'Inline commit message' });
    fireEvent.change(input, { target: { value: 'Ship it' } });
    api.commit.mockResolvedValueOnce({ ok: false, error: 'Commit blocked' });
    fireEvent.click(screen.getByRole('button', { name: 'Commit and push staged changes' }));
    expect(await screen.findByText('Commit blocked')).toBeTruthy();
    expect(api.push).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Commit and push staged changes' }));
    await waitFor(() => expect(api.push).toHaveBeenCalledWith({ sessionId: 's' }));
    expect(api.commit.mock.invocationCallOrder.at(-1)!).toBeLessThan(
      api.push.mock.invocationCallOrder[0]
    );
  });

  it('exposes only unstaging for index hunks and reads the index patch', async () => {
    api.getStatus.mockResolvedValue({
      branch: 'main',
      stagedFiles: [{ filePath: 'app.ts', status: 'modified' }],
      changedFiles: [],
    });
    render(tab());
    await ready();
    await waitFor(() =>
      expect(api.getDiff).toHaveBeenLastCalledWith({
        sessionId: 's',
        filePath: 'app.ts',
        staged: true,
        patch: true,
      })
    );
    expect(await screen.findByRole('button', { name: 'Unstage hunk' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Stage Hunk' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Revert Hunk' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Unstage' })).toBeTruthy();
  });

  it('preserves the full untracked preview while still offering file staging', async () => {
    api.getStatus.mockResolvedValue({
      branch: 'main',
      stagedFiles: [],
      changedFiles: [{ filePath: 'app.ts', status: 'untracked' }],
    });
    api.getDiff.mockResolvedValue({ ok: true, diff: '' });
    render(tab());
    await ready();
    act(() =>
      useChangeReviewStore.setState({
        diffPreviews: {
          'app.ts': { filePath: 'app.ts', source: 'preview', content: 'entire untracked content' },
        },
      })
    );
    expect(screen.getByText('entire untracked content')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Stage in git' }));
    await waitFor(() =>
      expect(api.stage).toHaveBeenCalledWith({ sessionId: 's', filePaths: ['app.ts'] })
    );
  });

  it('does not push after the user switches sessions during commit', async () => {
    let resolveCommit!: (result: { ok: boolean }) => void;
    api.commit.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveCommit = resolve;
        })
    );
    const view = render(tab());
    await ready();
    fireEvent.change(await screen.findByRole('textbox', { name: 'Inline commit message' }), {
      target: { value: 'Only session s' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Commit and push staged changes' }));
    await waitFor(() => expect(api.commit).toHaveBeenCalledTimes(1));
    view.rerender(tab('new-session'));
    await act(async () => {
      resolveCommit({ ok: true });
    });
    expect(api.push).not.toHaveBeenCalled();
    expect(
      (screen.getByRole('textbox', { name: 'Inline commit message' }) as HTMLTextAreaElement).value
    ).toBe('');
  });

  it('rechecks staged state before commit and ignores IME submit keystrokes', async () => {
    render(tab());
    await ready();
    const input = await screen.findByRole('textbox', { name: 'Inline commit message' });
    fireEvent.change(input, { target: { value: 'Validate staging' } });
    fireEvent.keyDown(input, { key: 'Enter', metaKey: true, isComposing: true });
    expect(api.commit).not.toHaveBeenCalled();
    api.getSummary.mockResolvedValue({ ...summary, stagedFileCount: 0 });
    fireEvent.keyDown(input, { key: 'Enter', metaKey: true });
    expect(
      await screen.findByText(
        'The staged files changed. You can stage all and commit once the view refreshes.'
      )
    ).toBeTruthy();
    expect(api.commit).not.toHaveBeenCalled();
  });

  it('releases the inline ship bar after a post-commit refresh fails', async () => {
    refresh.mockRejectedValueOnce(new Error('Refresh failed after commit'));
    render(tab());
    await ready();
    const input = await screen.findByRole('textbox', { name: 'Inline commit message' });
    fireEvent.change(input, { target: { value: 'Commit then refresh' } });
    fireEvent.click(screen.getByRole('button', { name: 'Commit' }));
    await waitFor(() => expect(api.commit).toHaveBeenCalledTimes(1));
    expect(await screen.findByText('Refresh failed after commit')).toBeTruthy();
    await waitFor(() => expect((input as HTMLTextAreaElement).disabled).toBe(false));
  });

  it('sends a line comment with file path and context through the real composer bridge', async () => {
    const receive = vi.fn();
    window.addEventListener(COMPOSER_DIAGNOSTIC_EVENT, receive);
    try {
      render(
        <>
          <Composer />
          {tab()}
        </>
      );
      await ready();
      fireEvent.click(await screen.findByRole('button', { name: 'Add comment on line 1' }));
      const input = screen.getByRole('textbox', { name: /comment/i });
      fireEvent.change(input, { target: { value: 'Handle empty input' } });
      fireEvent.click(screen.getByRole('button', { name: 'Send to AI' }));
      await waitFor(() => expect(receive).toHaveBeenCalledTimes(1));
      const detail = (receive.mock.calls[0][0] as CustomEvent).detail;
      expect(detail.sessionId).toBe('s');
      expect(detail.summary).toContain('app.ts:1');
      expect(detail.summary).toContain('Handle empty input');
      expect(detail.summary).toContain('new');
      const composer = document.querySelector<HTMLTextAreaElement>('[data-composer-input]')!;
      expect(composer.value).toBe(`Existing draft\n\n${detail.summary}`);
      expect(document.activeElement).toBe(composer);
    } finally {
      window.removeEventListener(COMPOSER_DIAGNOSTIC_EVENT, receive);
    }
    await act(async () => {});
  });
});
