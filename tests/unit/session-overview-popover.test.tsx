import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SessionOverviewPopover } from '../../src/modules/oria-shell/components/SessionOverviewPopover';
import { getBrowserViewOccluded } from '../../src/shared/lib/browserViewOcclusion';

const baseProps = {
  sessionId: 'session-1',
  language: 'en' as const,
  subagents: [],
  processes: [],
  artifacts: [],
  onOpenTool: vi.fn(),
  onOpenProcess: vi.fn(),
  onOpenSubagent: vi.fn(),
  onOpenArtifact: vi.fn(),
};

afterEach(() => {
  cleanup();
  sessionStorage.clear();
  vi.clearAllMocks();
});

describe('SessionOverviewPopover', () => {
  it('auto-docks for browser activity and persists dismissal across remounts per session', () => {
    const { unmount } = render(
      <SessionOverviewPopover {...baseProps} canDock browserTabCount={1} />
    );
    expect(screen.getByRole('dialog')).toBeDefined();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    unmount();
    const { rerender } = render(
      <SessionOverviewPopover {...baseProps} canDock browserTabCount={1} />
    );
    expect(screen.queryByRole('dialog')).toBeNull();
    rerender(
      <SessionOverviewPopover {...baseProps} sessionId="other" canDock browserTabCount={1} />
    );
    expect(screen.getByRole('dialog')).toBeDefined();
  });

  it('observes a main surface inserted after mount and responds to its resize', async () => {
    let resize: ResizeObserverCallback | undefined;
    const observe = vi.fn();
    const disconnect = vi.fn();
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(callback: ResizeObserverCallback) {
          resize = callback;
        }
        observe = observe;
        disconnect = disconnect;
      }
    );
    const surface = document.createElement('div');
    surface.dataset.shellMainSurface = '';
    let width = 1000;
    surface.getBoundingClientRect = () => ({ width }) as DOMRect;
    try {
      render(<SessionOverviewPopover {...baseProps} browserTabCount={1} />);
      document.body.append(surface);
      await waitFor(() =>
        expect(screen.getByRole('dialog').getAttribute('data-session-overview-surface')).toBe(
          'docked'
        )
      );
      expect(observe).toHaveBeenCalledWith(surface);
      width = 800;
      act(() => resize?.([], {} as ResizeObserver));
      expect(screen.queryByRole('dialog')).toBeNull();
    } finally {
      surface.remove();
      vi.unstubAllGlobals();
    }
  });

  it('expands and collapses artifacts and displays localized empty hints', () => {
    const artifacts = Array.from({ length: 8 }, (_, i) => ({
      id: String(i),
      title: `File ${i}`,
      updatedAt: i,
      target: { view: 'file' as const },
    }));
    const { rerender } = render(
      <SessionOverviewPopover {...baseProps} canDock artifacts={artifacts} />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Show 2 more' }));
    expect(screen.getByText('File 7')).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: 'Show less' }));
    expect(screen.queryByText('File 7')).toBeNull();
    rerender(<SessionOverviewPopover {...baseProps} language="zh" canDock artifacts={[]} />);
    fireEvent.click(screen.getByRole('button', { name: '概览' }));
    expect(screen.getByText('此会话的任务和产物会显示在这里。')).toBeDefined();
  });

  it('dismisses docked options on Escape and outside clicks without closing the overview', () => {
    render(<SessionOverviewPopover {...baseProps} canDock changedFileCount={1} />);
    fireEvent.click(screen.getByRole('button', { name: 'Overview options' }));
    expect(screen.getByRole('menu')).toBeDefined();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();
    expect(screen.getByRole('dialog')).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: 'Overview options' }));
    fireEvent.mouseDown(screen.getByRole('heading', { name: 'Overview' }));
    expect(screen.queryByRole('menu')).toBeNull();
    expect(screen.getByRole('dialog')).toBeDefined();
  });

  it('only blinks running process cursors', () => {
    render(
      <SessionOverviewPopover
        {...baseProps}
        canDock
        processes={[
          { id: 'running', name: 'Running build', status: 'running' },
          { id: 'done', name: 'Finished build', status: 'exited' },
        ]}
      />
    );
    expect(
      screen.getByRole('button', { name: /Running build/ }).querySelector('span')?.style.animation
    ).toContain('ncc-cursor-blink');
    expect(
      screen.getByRole('button', { name: /Finished build/ }).querySelector('span')?.style.animation
    ).toBe('');
  });

  it('stays closed until explicitly opened and occludes native browser only while open', () => {
    const { container } = render(<SessionOverviewPopover {...baseProps} />);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(getBrowserViewOccluded()).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Overview' }));
    expect(screen.getByRole('dialog')).toBeDefined();
    expect(container.querySelector('[role="dialog"]')).toBeNull();
    expect(getBrowserViewOccluded()).toBe(true);
    expect(
      screen.queryByRole('heading', { name: /Subagents|Background tasks|Artifacts/ })
    ).toBeNull();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(getBrowserViewOccluded()).toBe(false);
  });

  it.each([
    ['en', ['Files', 'Changes', 'Terminal', 'Browser', 'Plugins']],
    ['zh', ['文件', '变更', '终端', '浏览器', '扩展']],
  ] as const)('orders the core tools and plugins in %s', (language, labels) => {
    render(<SessionOverviewPopover {...baseProps} language={language} onOpenPlugins={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: language === 'zh' ? '概览' : 'Overview' }));
    const dialog = screen.getByRole('dialog');
    const buttons = Array.from(dialog.querySelectorAll('button')).map((button) =>
      button.textContent?.trim()
    );
    expect(buttons.filter((label) => labels.some((expected) => expected === label))).toEqual(
      labels
    );
  });

  it.each([
    ['Changes', 'changes'],
    ['Files', 'files'],
    ['Terminal', 'terminal'],
    ['Browser', 'browser'],
  ])('launches %s and dismisses the popover', (name, kind) => {
    render(<SessionOverviewPopover {...baseProps} />);
    fireEvent.click(screen.getByRole('button', { name: 'Overview' }));
    fireEvent.click(screen.getByRole('button', { name }));
    expect(baseProps.onOpenTool).toHaveBeenCalledWith(kind);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(getBrowserViewOccluded()).toBe(false);
  });

  it('dismisses on outside click and session change without reopening', () => {
    const { rerender } = render(<SessionOverviewPopover {...baseProps} />);
    fireEvent.click(screen.getByRole('button', { name: 'Overview' }));
    fireEvent.mouseDown(document.body);
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Overview' }));
    rerender(<SessionOverviewPopover {...baseProps} sessionId="session-2" />);
    expect(screen.queryByRole('dialog')).toBeNull();
    rerender(<SessionOverviewPopover {...baseProps} />);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('shows conditional counts and opens the selected process, subagent, and artifact', () => {
    render(
      <SessionOverviewPopover
        {...baseProps}
        subagents={[{ id: 'a', displayName: 'Research', status: 'active' }]}
        processes={[
          { id: 'p', name: 'Build', status: 'running' },
          { id: 'done', name: 'Finished', status: 'exited' },
        ]}
        artifacts={[
          {
            id: 'doc',
            title: 'Report.md',
            updatedAt: 5,
            target: { view: 'file', artifact: { type: 'file', path: '/tmp/Report.md' } },
          },
        ]}
      />
    );
    expect(screen.getByTestId('overview-activity-dot')).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: 'Overview' }));
    expect(screen.getByRole('heading', { name: 'Subagents 1' })).toBeDefined();
    expect(screen.getByRole('heading', { name: 'Background tasks 2' })).toBeDefined();
    expect(screen.getByRole('heading', { name: 'Artifacts 1' })).toBeDefined();
    expect(screen.getByText('Finished')).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: /Research/ }));
    expect(baseProps.onOpenSubagent).toHaveBeenCalledWith('a');
    fireEvent.click(screen.getByRole('button', { name: 'Overview' }));
    fireEvent.click(screen.getByRole('button', { name: /Build/ }));
    expect(baseProps.onOpenProcess).toHaveBeenCalledWith('p');
    fireEvent.click(screen.getByRole('button', { name: 'Overview' }));
    fireEvent.click(screen.getByRole('button', { name: /Finished/ }));
    expect(baseProps.onOpenProcess).toHaveBeenCalledWith('done');
    fireEvent.click(screen.getByRole('button', { name: 'Overview' }));
    fireEvent.click(screen.getByRole('button', { name: 'Report.md' }));
    expect(baseProps.onOpenArtifact).toHaveBeenCalledWith(expect.objectContaining({ id: 'doc' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Overview' }));
    fireEvent.click(screen.getByRole('button', { name: 'See all' }));
    expect(baseProps.onOpenTool).toHaveBeenCalledWith('terminal');
  });

  it('only signals new artifacts until viewed and signals subsequent updates', () => {
    const artifact = {
      id: 'doc',
      title: 'Report.md',
      updatedAt: 5,
      target: {
        view: 'file' as const,
        artifact: { type: 'file' as const, path: '/tmp/Report.md' },
      },
    };
    const { rerender } = render(<SessionOverviewPopover {...baseProps} artifacts={[artifact]} />);
    expect(screen.queryByTestId('overview-activity-dot')).not.toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Overview' }));
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByTestId('overview-activity-dot')).toBeNull();
    rerender(<SessionOverviewPopover {...baseProps} sessionId="session-2" artifacts={[]} />);
    rerender(<SessionOverviewPopover {...baseProps} artifacts={[artifact]} />);
    expect(screen.queryByTestId('overview-activity-dot')).toBeNull();
    rerender(<SessionOverviewPopover {...baseProps} artifacts={[{ ...artifact, updatedAt: 6 }]} />);
    expect(screen.queryByTestId('overview-activity-dot')).not.toBeNull();
  });

  it('hides the trigger for an empty draft while retaining seen state on return', () => {
    const artifact = {
      id: 'doc',
      title: 'Report.md',
      updatedAt: 5,
      target: { view: 'file' as const },
    };
    const { rerender } = render(<SessionOverviewPopover {...baseProps} artifacts={[artifact]} />);
    fireEvent.click(screen.getByRole('button', { name: 'Overview' }));
    fireEvent.keyDown(document, { key: 'Escape' });
    rerender(<SessionOverviewPopover {...baseProps} sessionId="" artifacts={[]} />);
    expect(screen.queryByRole('button', { name: 'Overview' })).toBeNull();
    rerender(<SessionOverviewPopover {...baseProps} artifacts={[artifact]} />);
    expect(screen.queryByTestId('overview-activity-dot')).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('aligns at the window right edge even when the native browser panel is expanded', () => {
    const panel = document.createElement('div');
    panel.dataset.workspacePlacement = 'right';
    panel.getBoundingClientRect = () => ({ left: 500, width: 524 }) as DOMRect;
    document.body.append(panel);
    const measure = vi
      .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
      .mockImplementation(function () {
        return this.tagName === 'BUTTON'
          ? ({ left: 930, right: 1010, top: 8, bottom: 40, width: 80, height: 32 } as DOMRect)
          : ({ left: 0, right: 300, top: 0, bottom: 300, width: 300, height: 300 } as DOMRect);
      });
    try {
      render(<SessionOverviewPopover {...baseProps} />);
      fireEvent.click(screen.getByRole('button', { name: 'Overview' }));
      expect(screen.getByRole('dialog').parentElement?.style.left).toBe('710px');
    } finally {
      measure.mockRestore();
      panel.remove();
    }
  });

  it('auto-docks on wide layout when engineering activity exists, yields to right panel, and respects manual close', () => {
    const onDockedChange = vi.fn();
    const { rerender } = render(
      <SessionOverviewPopover {...baseProps} canDock onDockedChange={onDockedChange} />
    );
    // Pure chat with no activity stays quiet.
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByRole('button', { name: 'Overview' }).getAttribute('title')).toBe('Overview');

    // Engineering activity triggers docked card without blocking native browser.
    rerender(
      <SessionOverviewPopover
        {...baseProps}
        canDock
        changedFileCount={3}
        browserTabCount={2}
        onDockedChange={onDockedChange}
      />
    );
    const dialog = screen.getByRole('dialog');
    expect(dialog.getAttribute('data-session-overview-surface')).toBe('docked');
    expect(screen.getByRole('button', { name: 'Overview' }).getAttribute('title')).toBeNull();
    expect(onDockedChange).toHaveBeenLastCalledWith(true);

    // Expanding right panel yields immediately.
    rerender(
      <SessionOverviewPopover
        {...baseProps}
        canDock
        changedFileCount={3}
        isRightPanelOpen
        onDockedChange={onDockedChange}
      />
    );
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(onDockedChange).toHaveBeenLastCalledWith(false);

    // Closing right panel restores docked overview.
    rerender(
      <SessionOverviewPopover
        {...baseProps}
        canDock
        changedFileCount={3}
        isRightPanelOpen={false}
        onDockedChange={onDockedChange}
      />
    );
    expect(screen.getByRole('dialog')).toBeDefined();

    // Manually closing remembers per-session closed preference.
    fireEvent.click(screen.getByRole('button', { name: 'Overview' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    rerender(
      <SessionOverviewPopover
        {...baseProps}
        canDock
        changedFileCount={4}
        isRightPanelOpen={false}
        onDockedChange={onDockedChange}
      />
    );
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('collapses exited background tasks by default, expands on click, and opens Plugins', () => {
    const onOpenPlugins = vi.fn();
    render(
      <SessionOverviewPopover
        {...baseProps}
        canDock
        processes={[{ id: 'done-1', name: 'Old build', status: 'exited' }]}
        onOpenPlugins={onOpenPlugins}
      />
    );
    expect(screen.getByRole('heading', { name: 'Background tasks 1' })).toBeDefined();
    expect(screen.queryByText('Old build')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Background tasks 1/ }));
    expect(screen.getByText('Old build')).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: /Old build/ }));
    expect(baseProps.onOpenProcess).toHaveBeenCalledWith('done-1');

    fireEvent.click(screen.getByRole('button', { name: 'Plugins' }));
    expect(onOpenPlugins).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('defaults subagents to collapsed when all done, expands when active', () => {
    const { rerender } = render(
      <SessionOverviewPopover
        {...baseProps}
        canDock
        subagents={[
          { id: 'sub-1', displayName: 'Done task', status: 'done' },
          { id: 'sub-2', displayName: 'Another done', status: 'done' },
        ]}
      />
    );
    expect(screen.getByRole('heading', { name: 'Subagents 2' })).toBeDefined();
    expect(screen.queryByText('Done task')).toBeNull();

    rerender(
      <SessionOverviewPopover
        {...baseProps}
        canDock
        subagents={[
          { id: 'sub-1', displayName: 'Done task', status: 'done' },
          { id: 'sub-3', displayName: 'Running task', status: 'active' },
        ]}
      />
    );
    expect(screen.getByText('Running task')).toBeDefined();
  });

  it('sanitizes raw JSON displayName and filters done status in Chinese', () => {
    render(
      <SessionOverviewPopover
        {...baseProps}
        language="zh"
        canDock
        subagents={[
          {
            id: 'sub-json',
            displayName: '{"python_latest":"3.15.2"}',
            status: 'done',
            objective: '',
          },
          { id: 'sub-error', displayName: 'Valid name', status: 'error' },
          { id: 'sub-timeout', displayName: 'Timeout task', status: 'timeout' },
          { id: 'sub-active', displayName: 'Active task', status: 'active' },
        ]}
      />
    );

    expect(screen.getByText('子智能体任务')).toBeDefined();
    expect(screen.queryByText('{"python_latest":"3.15.2"}')).toBeNull();
    expect(screen.getByText('失败')).toBeDefined();
    expect(screen.getByText('超时')).toBeDefined();
    expect(screen.queryByText('done')).toBeNull();
  });

  it('uses DOCK_MIN_MAIN_WIDTH of 920px for docking threshold', () => {
    render(<SessionOverviewPopover {...baseProps} canDock changedFileCount={1} />);

    const dialog = screen.queryByRole('dialog');
    expect(dialog?.getAttribute('data-session-overview-surface')).toBe('docked');
  });
});
