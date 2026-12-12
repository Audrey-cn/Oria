/** @vitest-environment jsdom */

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EnvironmentSummarySection } from '../../src/widgets/codex-shell/ui/EnvironmentSummarySection';

type GitPanelApi = {
  getSummary: ReturnType<typeof vi.fn>;
  listBranches: ReturnType<typeof vi.fn>;
  shipInfo: ReturnType<typeof vi.fn>;
};

const SUMMARY = {
  isRepository: true,
  branch: 'main',
  defaultBranch: 'main',
  originUrl: null,
  compareUrl: null,
  fileCount: 1,
  stagedFileCount: 0,
  additions: 2,
  deletions: 1,
};

function installGitPanelApi(overrides: Partial<GitPanelApi> = {}): GitPanelApi {
  const api: GitPanelApi = {
    getSummary: vi.fn(async () => SUMMARY),
    listBranches: vi.fn(async () => ({ ok: true, branches: [{ name: 'main', current: true }] })),
    shipInfo: vi.fn(async () => ({
      ghReady: true,
      pr: { url: 'https://example.test/pull/1', state: 'OPEN', number: 1 },
    })),
    ...overrides,
  };
  Object.defineProperty(window, 'electronAPI', {
    value: { gitPanel: api },
    configurable: true,
  });
  return api;
}

describe('EnvironmentSummarySection refresh cadence', () => {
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
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('shows the skeleton only for a session that has never loaded', async () => {
    installGitPanelApi({
      getSummary: vi.fn(() => new Promise<typeof SUMMARY>(() => {})),
      shipInfo: vi.fn(() => new Promise(() => {})),
    });

    await act(async () => {
      root.render(<EnvironmentSummarySection language="en" sessionId="sess-never-loaded" />);
    });

    // Still awaiting the first load: loading indicator, no data.
    expect(host.querySelector('.animate-spin')).not.toBeNull();
    expect(host.textContent).not.toContain('PR #1');
  });

  it('reopens a warmed session instantly with the old snapshot and refreshes behind it', async () => {
    const api = installGitPanelApi();
    await act(async () => {
      root.render(<EnvironmentSummarySection language="en" sessionId="sess-warm" />);
    });
    expect(host.textContent).toContain('PR #1');
    expect(host.textContent).toContain('main');

    act(() => root.unmount());

    // Reopen with every read deferred: the warmed snapshot must paint
    // immediately (no skeleton) and stay until the background refresh lands.
    // An unmounted root cannot be re-rendered, so mount a fresh one.
    root = createRoot(host);
    installGitPanelApi({
      getSummary: vi.fn(() => new Promise<typeof SUMMARY>(() => {})),
      listBranches: vi.fn(() => new Promise(() => {})),
      shipInfo: vi.fn(() => new Promise(() => {})),
    });
    await act(async () => {
      root.render(<EnvironmentSummarySection language="en" sessionId="sess-warm" />);
    });

    expect(host.querySelector('.animate-spin')).toBeNull();
    expect(host.textContent).toContain('PR #1');
    expect(host.textContent).toContain('main');
    expect(api.getSummary).toHaveBeenCalledWith({ sessionId: 'sess-warm' });
  });

  it('switching sessions warms per session and does not leak the previous snapshot', async () => {
    installGitPanelApi();
    await act(async () => {
      root.render(<EnvironmentSummarySection language="en" sessionId="sess-switch-a" />);
    });
    expect(host.textContent).toContain('PR #1');

    act(() => root.unmount());
    root = createRoot(host);
    installGitPanelApi({
      getSummary: vi.fn(() => new Promise<typeof SUMMARY>(() => {})),
      shipInfo: vi.fn(() => new Promise(() => {})),
    });
    await act(async () => {
      root.render(<EnvironmentSummarySection language="en" sessionId="sess-switch-b" />);
    });

    // Session B has no data yet — skeleton, not session A's pull request.
    expect(host.querySelector('.animate-spin')).not.toBeNull();
    expect(host.textContent).not.toContain('PR #1');
  });

  it('polls the git group every 2s but shipInfo only every 30s', async () => {
    vi.useFakeTimers();
    const api = installGitPanelApi();

    await act(async () => {
      root.render(<EnvironmentSummarySection language="en" sessionId="sess-cadence" />);
    });

    const gitCallsAfterMount = api.getSummary.mock.calls.length;
    const shipCallsAfterMount = api.shipInfo.mock.calls.length;
    expect(gitCallsAfterMount).toBe(1);
    expect(shipCallsAfterMount).toBe(1);

    await act(async () => {
      vi.advanceTimersByTime(2_000);
    });
    expect(api.getSummary.mock.calls.length).toBeGreaterThan(gitCallsAfterMount);
    expect(api.shipInfo.mock.calls.length).toBe(shipCallsAfterMount);

    await act(async () => {
      vi.advanceTimersByTime(28_000);
    });
    expect(api.shipInfo.mock.calls.length).toBeGreaterThan(shipCallsAfterMount);
  });
});
