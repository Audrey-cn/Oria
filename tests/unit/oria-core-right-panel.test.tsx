import { readFileSync } from 'node:fs';
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  useOriaCoreRightPanel,
  useOriaCoreRightPanelWidth,
} from '../../src/modules/oria-shell/hooks/useOriaCoreRightPanel';
import {
  ORIA_CORE_RIGHT_PANEL_WIDTH_STORAGE_KEY,
  type OriaCoreWorkspaceTabKind,
} from '../../src/modules/oria-shell/model/oria-core-workspace-topology';
import { OriaCoreDesktopWorkspace } from '../../src/modules/oria-shell/components/OriaCoreDesktopWorkspace';

function DividerHarness({ kind }: { kind: OriaCoreWorkspaceTabKind }) {
  const width = useOriaCoreRightPanelWidth(kind);
  return (
    <OriaCoreDesktopWorkspace
      sessionId="divider-test"
      cwd={null}
      language="en"
      state={{
        activeView: 'chat',
        previewTabs: [],
        activePreviewId: null,
        agentTerminals: [],
        activeTerminalId: null,
      }}
      tabs={[]}
      activeTabId={null}
      width={width.oriaCoreRightWidth}
      minWidth={360}
      maxWidth={width.oriaCoreRightMaxWidth}
      closeThreshold={240}
      isFullWidth={false}
      workspaceAvailable={false}
      workspaceReady={false}
      onWidthChange={width.updateOriaCoreRightWidth}
      onWidthReset={width.resetOriaCoreRightWidth}
      onRequestClose={vi.fn()}
      onActivateTab={vi.fn()}
      onCloseTab={vi.fn()}
      onSelectTerminal={vi.fn()}
      onCloseTerminal={vi.fn()}
      onOpenPreview={vi.fn(async () => undefined)}
    />
  );
}

describe('Hermes right-panel width reset', () => {
  beforeEach(() => {
    vi.stubGlobal('innerWidth', 1440);
    localStorage.removeItem(ORIA_CORE_RIGHT_PANEL_WIDTH_STORAGE_KEY);
  });

  afterEach(() => {
    cleanup();
    localStorage.removeItem(ORIA_CORE_RIGHT_PANEL_WIDTH_STORAGE_KEY);
    localStorage.removeItem('new-cc:right-panel-open:v1');
    vi.unstubAllGlobals();
  });

  it.each([
    { kind: 'files', defaultWidth: 576, nextKind: 'preview', nextWidth: 691 },
    { kind: 'terminal', defaultWidth: 576, nextKind: 'changes', nextWidth: 691 },
    { kind: 'preview', defaultWidth: 691, nextKind: 'files', nextWidth: 576 },
    { kind: 'changes', defaultWidth: 691, nextKind: 'terminal', nextWidth: 576 },
  ] as const)(
    'clears the saved custom ratio and restores the $kind default through switches and remounts',
    ({ kind, defaultWidth, nextKind, nextWidth }) => {
      localStorage.setItem(ORIA_CORE_RIGHT_PANEL_WIDTH_STORAGE_KEY, '0.35');
      const hook = renderHook(({ activeKind }) => useOriaCoreRightPanelWidth(activeKind), {
        initialProps: { activeKind: kind as OriaCoreWorkspaceTabKind },
      });
      expect(hook.result.current.oriaCoreRightWidth).toBe(504);

      act(() => hook.result.current.resetOriaCoreRightWidth());

      expect(hook.result.current.oriaCoreRightWidth).toBe(defaultWidth);
      expect(localStorage.getItem(ORIA_CORE_RIGHT_PANEL_WIDTH_STORAGE_KEY)).toBeNull();
      hook.rerender({ activeKind: nextKind });
      expect(hook.result.current.oriaCoreRightWidth).toBe(nextWidth);
      expect(localStorage.getItem(ORIA_CORE_RIGHT_PANEL_WIDTH_STORAGE_KEY)).toBeNull();
      hook.unmount();

      const restored = renderHook(() => useOriaCoreRightPanelWidth(nextKind));
      expect(restored.result.current.oriaCoreRightWidth).toBe(nextWidth);
      expect(localStorage.getItem(ORIA_CORE_RIGHT_PANEL_WIDTH_STORAGE_KEY)).toBeNull();
    }
  );

  it('resets against the latest active content and viewport width', () => {
    localStorage.setItem(ORIA_CORE_RIGHT_PANEL_WIDTH_STORAGE_KEY, '0.35');
    const hook = renderHook(({ kind }) => useOriaCoreRightPanelWidth(kind), {
      initialProps: { kind: 'files' as OriaCoreWorkspaceTabKind },
    });
    hook.rerender({ kind: 'preview' });
    expect(hook.result.current.oriaCoreRightWidth).toBe(504);
    vi.stubGlobal('innerWidth', 1280);

    act(() => hook.result.current.resetOriaCoreRightWidth());

    expect(hook.result.current.oriaCoreRightWidth).toBe(614);
    expect(localStorage.getItem(ORIA_CORE_RIGHT_PANEL_WIDTH_STORAGE_KEY)).toBeNull();
  });

  it('persists a new custom width after reset and preserves it across content switches', () => {
    const hook = renderHook(({ kind }) => useOriaCoreRightPanelWidth(kind), {
      initialProps: { kind: 'files' as OriaCoreWorkspaceTabKind },
    });
    act(() => hook.result.current.resetOriaCoreRightWidth());
    act(() => hook.result.current.updateOriaCoreRightWidth(720));
    expect(hook.result.current.oriaCoreRightWidth).toBe(720);
    expect(localStorage.getItem(ORIA_CORE_RIGHT_PANEL_WIDTH_STORAGE_KEY)).toBe('0.5');

    hook.rerender({ kind: 'preview' });
    expect(hook.result.current.oriaCoreRightWidth).toBe(720);
    hook.unmount();
    const restored = renderHook(() => useOriaCoreRightPanelWidth('preview'));
    expect(restored.result.current.oriaCoreRightWidth).toBe(720);
  });

  it.each([360, 500, 640])(
    'preserves a %spx drag within physical bounds on a wide window',
    (width) => {
      vi.stubGlobal('innerWidth', 2560);
      const hook = renderHook(() => useOriaCoreRightPanelWidth('files', 640));
      act(() => hook.result.current.updateOriaCoreRightWidth(width));
      expect(hook.result.current.oriaCoreRightWidth).toBe(width);
      hook.unmount();
      const restored = renderHook(() => useOriaCoreRightPanelWidth('files', 640));
      expect(restored.result.current.oriaCoreRightWidth).toBe(width);
      act(() => restored.result.current.resetOriaCoreRightWidth());
      expect(restored.result.current.oriaCoreRightWidth).toBe(640);
      expect(localStorage.getItem(ORIA_CORE_RIGHT_PANEL_WIDTH_STORAGE_KEY)).toBeNull();
    }
  );

  it.each([
    { viewport: 1200, layoutMax: 848, actualMax: 780 },
    { viewport: 800, layoutMax: 448, actualMax: 380 },
  ])(
    'exposes the same effective divider limit at $viewport px',
    ({ viewport, layoutMax, actualMax }) => {
      vi.stubGlobal('innerWidth', viewport);
      const hook = renderHook(() => useOriaCoreRightPanelWidth('preview', layoutMax));
      expect(hook.result.current.oriaCoreRightMaxWidth).toBe(actualMax);
      act(() =>
        hook.result.current.updateOriaCoreRightWidth(hook.result.current.oriaCoreRightMaxWidth)
      );
      expect(hook.result.current.oriaCoreRightWidth).toBe(actualMax);
      expect(hook.result.current.oriaCoreRightWidth).toBeLessThanOrEqual(
        hook.result.current.oriaCoreRightMaxWidth
      );
    }
  );

  it('exposes the same width reset through the complete panel hook', () => {
    localStorage.setItem(ORIA_CORE_RIGHT_PANEL_WIDTH_STORAGE_KEY, '0.35');
    const { result } = renderHook(() => useOriaCoreRightPanel('changes'));
    expect(result.current.oriaCoreRightWidth).toBe(504);

    act(() => result.current.resetOriaCoreRightWidth());

    expect(result.current.oriaCoreRightWidth).toBe(691);
    expect(localStorage.getItem(ORIA_CORE_RIGHT_PANEL_WIDTH_STORAGE_KEY)).toBeNull();
  });

  it.each([
    { kind: 'files', width: 576 },
    { kind: 'terminal', width: 576 },
    { kind: 'preview', width: 691 },
    { kind: 'changes', width: 691 },
  ] as const)(
    'resets the persisted ratio by double-clicking the actual $kind divider',
    async ({ kind, width }) => {
      localStorage.setItem(ORIA_CORE_RIGHT_PANEL_WIDTH_STORAGE_KEY, '0.35');
      const { container } = render(<DividerHarness kind={kind} />);
      const separator = screen.getByRole('separator');
      expect(separator.getAttribute('aria-valuenow')).toBe('504');
      fireEvent.doubleClick(separator);
      expect(localStorage.getItem(ORIA_CORE_RIGHT_PANEL_WIDTH_STORAGE_KEY)).toBeNull();
      expect(separator.getAttribute('aria-valuenow')).toBe(String(width));
      expect(container.querySelector('aside')?.classList.contains('w-full')).toBe(true);
      expect(
        readFileSync('src/modules/oria-shell/components/renderOriaCoreShellFrame.tsx', 'utf8')
      ).toContain('calc(100% - ${oriaCoreRightWidth}px) ${oriaCoreRightWidth}px');
      await act(async () => {});
    }
  );
});
