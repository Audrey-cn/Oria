import { Children, isValidElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import {
  changeMatchesScope,
  ChangesReadStatusBanner,
  ChangesScopeControls,
  ChangesTab,
  mergeLiveGitStatus,
  type ChangesScopeFilter,
} from '../../src/widgets/detail-panel/ui/tabs/ChangesTab';
import type { AgentRunEvent } from '../../src/entities/run';

const baseDiffEvent = {
  id: 'diff-1',
  sessionId: 'session-1',
  runId: 'run-1',
  stepId: 'diff-step',
  order: 1,
  kind: 'diff',
  title: 'Workspace changes',
  status: 'complete',
  timestamp: new Date('2026-06-01T00:00:00.000Z'),
} satisfies Partial<AgentRunEvent>;

describe('ChangesTab review status', () => {
  it('shows a retryable stale-read warning without hiding the last known changes', () => {
    const html = renderToStaticMarkup(
      <div>
        <ChangesReadStatusBanner
          state="stale"
          error="Change tracker temporarily unavailable"
          language="en"
          onRetry={vi.fn()}
        />
        <span>src/app.ts</span>
      </div>
    );

    expect(html).toContain('data-changes-read-state="stale"');
    expect(html).toContain('Change tracker temporarily unavailable');
    expect(html).toContain('Retry');
    expect(html).toContain('src/app.ts');
  });

  it('keeps scope controls mounted when the selected scope has no results', () => {
    const liveFiles = mergeLiveGitStatus({
      branch: 'main',
      stagedFiles: [{ status: 'modified', filePath: 'src/staged-only.ts' }],
      changedFiles: [],
    });
    let selectedScope: ChangesScopeFilter = 'all';
    const renderControls = () =>
      ChangesScopeControls({
        language: 'en',
        labels: { scopeCurrent: 'Current', scopeAll: 'All' },
        scope: selectedScope,
        onChange: (scope) => {
          selectedScope = scope;
        },
      });
    const clickScope = (tree: ReturnType<typeof renderControls>, scope: ChangesScopeFilter) => {
      const button = Children.toArray(tree.props.children).find(
        (child) =>
          isValidElement(child) &&
          (child as ReactElement<Record<string, unknown>>).props['data-changes-scope'] === scope
      ) as ReactElement<{ onClick: () => void }>;
      button.props.onClick();
    };

    clickScope(renderControls(), 'untracked');
    expect(selectedScope).toBe('untracked');
    expect(
      liveFiles.filter((file) => changeMatchesScope(file.filePath, liveFiles, selectedScope))
    ).toHaveLength(0);

    const emptyScopeControls = renderControls();
    const html = renderToStaticMarkup(emptyScopeControls);

    expect(html).toContain('data-changes-scope="all"');
    expect(html).toContain('data-changes-scope="staged"');
    expect(html).toContain('data-changes-scope="unstaged"');
    expect(html).toContain('data-changes-scope="untracked"');

    clickScope(emptyScopeControls, 'all');
    expect(selectedScope).toBe('all');
    expect(
      liveFiles.filter((file) => changeMatchesScope(file.filePath, liveFiles, selectedScope))
    ).toHaveLength(1);
  });

  it('merges live staged unstaged and untracked Git state without run events', () => {
    const files = mergeLiveGitStatus({
      branch: 'main',
      stagedFiles: [{ status: 'modified', filePath: 'src/staged.ts' }],
      changedFiles: [
        { status: 'modified', filePath: 'src/unstaged.ts' },
        { status: 'untracked', filePath: 'src/new.ts' },
      ],
    });

    expect(files).toEqual([
      expect.objectContaining({ filePath: 'src/new.ts', kind: 'untracked', scopes: ['untracked'] }),
      expect.objectContaining({ filePath: 'src/staged.ts', kind: 'modified', scopes: ['staged'] }),
      expect.objectContaining({
        filePath: 'src/unstaged.ts',
        kind: 'modified',
        scopes: ['unstaged'],
      }),
    ]);
  });

  it('treats non-reviewable structured diffs as already handled', () => {
    const html = renderToStaticMarkup(
      <ChangesTab
        taskSessionId="task-1"
        language="en"
        selectedChangeFile="src/app.ts"
        runEvents={[
          {
            ...baseDiffEvent,
            diffSummary: {
              hasChanges: true,
              reviewRequired: false,
              reviewStatus: 'accepted',
              fileCount: 1,
              additions: 2,
              deletions: 0,
              files: [{ path: 'src/app.ts', kind: 'modified', additions: 2, deletions: 0 }],
            },
          } as AgentRunEvent,
        ]}
        onSelectChangeFile={vi.fn()}
      />
    );

    expect(html).toContain('No manual action needed');
    expect(html).toContain('0 remaining');
    expect(html).toContain('Accepted 1');
    expect(html).not.toContain('1 remaining');
  });
});
