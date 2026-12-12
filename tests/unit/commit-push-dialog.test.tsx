import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useAppStore } from '../../src/stores/useAppStore';
import { cleanup, render as renderDom } from '@testing-library/react';
import { CommitPushDialog } from '../../src/widgets/codex-shell/ui/CommitPushDialog';
import type { EnvironmentSummarySnapshot } from '../../src/widgets/codex-shell/ui/EnvironmentSummarySection';

function snapshotWith(overrides: Partial<EnvironmentSummarySnapshot>): EnvironmentSummarySnapshot {
  return {
    state: 'ready',
    isRepository: true,
    branch: 'main',
    defaultBranch: 'main',
    originUrl: null,
    compareUrl: null,
    fileCount: 5,
    stagedFileCount: 2,
    additions: 0,
    deletions: 0,
    ghReady: true,
    pullRequest: null,
    ...overrides,
  };
}

function render(props: {
  snapshot?: EnvironmentSummarySnapshot;
  language?: 'zh' | 'en';
  pending?: boolean;
}) {
  return renderToStaticMarkup(
    <CommitPushDialog
      isOpen
      onClose={vi.fn()}
      language={props.language ?? 'zh'}
      snapshot={props.snapshot ?? snapshotWith({})}
      pending={props.pending}
      onCommit={vi.fn()}
      onPush={vi.fn()}
    />
  );
}

describe('CommitPushDialog', () => {
  const initialSettings = useAppStore.getState().settings;
  afterEach(() => {
    cleanup();
    useAppStore.setState({ settings: initialSettings });
  });

  it('shows saved commit guidance beside an empty message without treating it as commit text', () => {
    useAppStore.setState({
      settings: { ...initialSettings, gitCommitInstructions: 'Use an imperative subject.' },
    });
    renderDom(
      <CommitPushDialog
        isOpen
        onClose={vi.fn()}
        language="en"
        snapshot={snapshotWith({})}
        onCommit={vi.fn()}
        onPush={vi.fn()}
      />
    );
    expect(document.body.textContent).toContain('Use an imperative subject.');
    const textarea = document.querySelector('textarea')!;
    expect(textarea.value).toBe('');
    expect(document.getElementById(textarea.getAttribute('aria-describedby')!)?.textContent).toBe(
      'Use an imperative subject.'
    );
  });

  it('states the commit-or-push title, branch, and file count', () => {
    const html = render({});
    expect(html).toContain('提交或推送');
    expect(html).toContain('main');
    expect(html).toContain('提交 5 个文件中的更改');
    expect(html).toContain('提交说明');
  });

  it('mirrors the labels in English', () => {
    const html = render({ language: 'en' });
    expect(html).toContain('Commit or push');
    expect(html).toContain('Commit changes in 5 files');
    expect(html).toContain('Commit message');
  });

  it('keeps the commit action disabled until the message is non-empty', () => {
    const html = render({});
    expect(html).toMatch(/提交已暂存内容<\/button>/);
    const commitButton = /<button[^>]*disabled=""[^>]*>[^<]*提交已暂存内容<\/button>/.exec(html);
    expect(commitButton).not.toBeNull();
  });

  it('keeps the push action disabled when the branch is unavailable', () => {
    const html = render({ snapshot: snapshotWith({ branch: '' }) });
    const pushButton = /<button[^>]*disabled=""[^>]*>[^<]*推送当前分支<\/button>/.exec(html);
    expect(pushButton).not.toBeNull();
    expect(html).toContain('分支信息不可用');
  });

  it('hints about staging when nothing is staged', () => {
    const html = render({ snapshot: snapshotWith({ stagedFileCount: 0 }) });
    expect(html).toContain('请先在“变更”中暂存要提交的文件。');
  });
});
