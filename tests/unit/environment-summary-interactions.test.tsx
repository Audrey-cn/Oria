/** @vitest-environment jsdom */

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EnvironmentSummarySectionView } from '../../src/widgets/codex-shell/ui/EnvironmentSummarySection';

describe('Codex environment summary interactions', () => {
  let root: Root;
  let host: HTMLDivElement;

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        disconnect() {}
      }
    );
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    document.body.replaceChildren();
    vi.unstubAllGlobals();
  });

  it('opens branch choices in an anchored menu outside the panel scroll container', async () => {
    await act(async () => {
      root.render(
        <EnvironmentSummarySectionView
          language="en"
          snapshot={{
            state: 'ready',
            isRepository: true,
            branch: 'feature/panel',
            defaultBranch: 'main',
            originUrl: 'git@github.com:openai/codex.git',
            compareUrl: null,
            fileCount: 0,
            stagedFileCount: 0,
            additions: 0,
            deletions: 0,
          }}
          branches={[
            { name: 'main', current: false },
            { name: 'feature/panel', current: true },
          ]}
          onRefresh={() => undefined}
          onSwitchBranch={() => undefined}
          onCommit={() => undefined}
          onPush={() => undefined}
          onOpenCompare={() => undefined}
          onCreatePullRequest={() => undefined}
        />
      );
    });

    const branchTrigger = Array.from(
      host.querySelectorAll<HTMLButtonElement>('[data-environment-summary-row]')
    ).find((button) => button.textContent?.includes('feature/panel'));
    expect(branchTrigger?.getAttribute('aria-haspopup')).toBe('menu');

    await act(async () => branchTrigger?.click());

    const menu = document.body.querySelector('[data-environment-branch-menu]');
    expect(menu).not.toBeNull();
    expect(menu?.getAttribute('role')).toBe('menu');
    expect(host.contains(menu)).toBe(false);
  });

  it('routes the Local environment menu to the real terminal action', async () => {
    const onOpenTerminal = vi.fn();
    await act(async () => {
      root.render(
        <EnvironmentSummarySectionView
          language="en"
          snapshot={{
            state: 'ready',
            isRepository: false,
            branch: '',
            defaultBranch: '',
            originUrl: null,
            compareUrl: null,
            fileCount: 0,
            stagedFileCount: 0,
            additions: 0,
            deletions: 0,
          }}
          branches={[]}
          onOpenTerminal={onOpenTerminal}
          onRefresh={() => undefined}
          onSwitchBranch={() => undefined}
          onCommit={() => undefined}
          onPush={() => undefined}
          onOpenCompare={() => undefined}
          onCreatePullRequest={() => undefined}
        />
      );
    });

    const localTrigger = Array.from(
      host.querySelectorAll<HTMLButtonElement>('[data-environment-summary-row]')
    ).find((button) => button.textContent?.trim() === 'Local');
    expect(localTrigger?.getAttribute('aria-haspopup')).toBe('menu');

    await act(async () => localTrigger?.click());
    const terminalAction = Array.from(
      document.body.querySelectorAll<HTMLButtonElement>('button')
    ).find((button) => button.textContent?.trim() === 'Open terminal');
    expect(terminalAction).toBeDefined();

    await act(async () => terminalAction?.click());
    expect(onOpenTerminal).toHaveBeenCalledOnce();
  });

  it('routes a PR row click to the detail handler instead of the browser', async () => {
    const onPullRequestDetail = vi.fn();
    await act(async () => {
      root.render(
        <EnvironmentSummarySectionView
          language="zh"
          snapshot={{
            state: 'ready',
            isRepository: true,
            branch: 'feature/checks',
            defaultBranch: 'main',
            originUrl: null,
            compareUrl: null,
            fileCount: 0,
            stagedFileCount: 0,
            additions: 0,
            deletions: 0,
            ghReady: true,
            pullRequest: {
              url: 'https://github.com/o/r/pull/9',
              state: 'OPEN',
              number: 9,
              checks: [],
              mergeable: null,
              commentCount: 0,
              comments: [],
            },
          }}
          branches={[]}
          onRefresh={() => undefined}
          onSwitchBranch={() => undefined}
          onCommit={() => undefined}
          onPush={() => undefined}
          onOpenCompare={() => undefined}
          onPullRequestDetail={onPullRequestDetail}
          onCreatePullRequest={() => undefined}
        />
      );
    });

    const prRow = Array.from(
      host.querySelectorAll<HTMLButtonElement>('[data-environment-summary-row]')
    ).find((button) => button.textContent?.includes('PR #9'));
    expect(prRow).toBeDefined();

    await act(async () => prRow?.click());
    expect(onPullRequestDetail).toHaveBeenCalledOnce();
    expect(onPullRequestDetail.mock.calls[0][0]).toMatchObject({
      url: 'https://github.com/o/r/pull/9',
      number: 9,
    });
  });

  it('falls back to the external URL when no detail handler is wired', async () => {
    const openExternalUrl = vi.fn();
    await act(async () => {
      root.render(
        <EnvironmentSummarySectionView
          language="zh"
          snapshot={{
            state: 'ready',
            isRepository: true,
            branch: 'feature/checks',
            defaultBranch: 'main',
            originUrl: null,
            compareUrl: null,
            fileCount: 0,
            stagedFileCount: 0,
            additions: 0,
            deletions: 0,
            ghReady: true,
            pullRequest: {
              url: 'https://github.com/o/r/pull/10',
              state: 'OPEN',
              number: 10,
              checks: null,
              mergeable: null,
              commentCount: 0,
              comments: [],
            },
          }}
          branches={[]}
          onRefresh={() => undefined}
          onSwitchBranch={() => undefined}
          onCommit={() => undefined}
          onPush={() => undefined}
          onOpenCompare={() => undefined}
          onCreatePullRequest={() => undefined}
        />
      );
      window.electronAPI = { openExternalUrl } as unknown as typeof window.electronAPI;
    });

    const prRow = Array.from(
      host.querySelectorAll<HTMLButtonElement>('[data-environment-summary-row]')
    ).find((button) => button.textContent?.includes('PR #10'));
    await act(async () => prRow?.click());
    expect(openExternalUrl).toHaveBeenCalledWith('https://github.com/o/r/pull/10');
  });
});
