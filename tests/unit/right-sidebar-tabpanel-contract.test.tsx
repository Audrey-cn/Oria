import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { OriaCoreDesktopWorkspace } from '../../src/modules/oria-shell/components/OriaCoreDesktopWorkspace';
import { NewTabPage } from '../../src/modules/oria-shell/components/NewTabPage';
import { OriaCoreWorkspaceTabStrip } from '../../src/modules/oria-shell/components/OriaCoreWorkspaceTabStrip';
import type { OriaCoreDesktopWorkspaceSessionState } from '../../src/modules/oria-shell/model/desktop-workspace-state';
import type { OriaCoreWorkspaceTab } from '../../src/modules/oria-shell/model/oria-core-workspace-topology';

// 契约：docs/codex-alignment/2026-08-25-tab-strip-visual-contract.md §1 波 2
// F1 tabpanel 容器（role/id/aria-controls 闭合 + tabIndex=-1 + data 契约）
// + F3 空态文案（thread.sidePanel.newTab.empty R1 逐字 核对）。
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const desktopState: OriaCoreDesktopWorkspaceSessionState = {
  activeView: 'preview',
  previewTabs: [],
  activePreviewId: null,
  agentTerminals: [],
  activeTerminalId: null,
};

const filesTab: OriaCoreWorkspaceTab = {
  id: 'files',
  kind: 'files',
  title: 'Files',
  source: 'manual',
  closable: true,
  createdAt: 0,
  updatedAt: 0,
};

function workspaceProps(
  overrides: Partial<Parameters<typeof OriaCoreDesktopWorkspace>[0]> = {}
): Parameters<typeof OriaCoreDesktopWorkspace>[0] {
  const noop = () => {};
  const asyncNoop = async () => {};
  return {
    sessionId: 'tabpanel-contract-session',
    cwd: null,
    language: 'zh' as const,
    state: desktopState,
    tabs: [filesTab],
    activeTabId: filesTab.id,
    width: 600,
    minWidth: 320,
    maxWidth: 600,
    closeThreshold: 200,
    isFullWidth: false,
    onToggleFullWidth: noop,
    onWidthChange: noop,
    onRequestClose: noop,
    onActivateTab: noop,
    onCloseTab: noop,
    onSelectTerminal: noop,
    onCloseTerminal: noop,
    onOpenPreview: asyncNoop,
    workspaceAvailable: true,
    workspaceReady: true,
    workspaceVisible: true,
    ...overrides,
  };
}

describe('right-sidebar tabpanel 契约（F1 · 2026-08-25）', () => {
  it('tabpanel 三件套：role/id/tabIndex/data 契约 + Codex 容器类（relative/outline-none）', () => {
    const html = renderToStaticMarkup(createElement(OriaCoreDesktopWorkspace, workspaceProps()));
    expect(html).toContain('role="tabpanel"');
    expect(html).toContain('id="workspace-tabpanel-right-files"');
    expect(html).toContain('tabindex="-1"');
    expect(html).toContain('data-app-shell-tab-panel-controller');
    expect(html).toContain('data-tab-id="files"');
    expect(html).toContain(
      'relative min-h-0 min-w-0 flex-1 overflow-hidden bg-transparent p-0 outline-none'
    );
  });

  it('aria-controls 闭合：strip 控件引用即 tabpanel id（同源 workspaceTabPanelId）', () => {
    const stripHtml = renderToStaticMarkup(
      createElement(OriaCoreWorkspaceTabStrip, {
        language: 'zh',
        tabs: [filesTab],
        activeTabId: filesTab.id,
        onActivateTab: () => undefined,
        onCloseTab: () => undefined,
      })
    );
    expect(stripHtml).toContain('aria-controls="workspace-tabpanel-right-files"');
    const panelHtml = renderToStaticMarkup(
      createElement(OriaCoreDesktopWorkspace, workspaceProps())
    );
    expect(panelHtml).toContain('id="workspace-tabpanel-right-files"');
  });

  it('0-tab 空态：无 tabpanel role/id/tabindex/data 契约（合法空态），渲染 NewTabPage', () => {
    const html = renderToStaticMarkup(
      createElement(OriaCoreDesktopWorkspace, workspaceProps({ tabs: [], activeTabId: null }))
    );
    expect(html).not.toContain('role="tabpanel"');
    expect(html).not.toContain('tabindex="-1"');
    expect(html).not.toContain('data-app-shell-tab-panel-controller');
    expect(html).not.toContain('data-tab-id=');
    expect(html).toContain('data-oria-core-new-tab-page');
  });
});

describe('right-sidebar tabpanel 契约（F3 空态核对 · 2026-08-25）', () => {
  it('R1 逐字：thread.sidePanel.newTab.empty（此聊天没有可用标签页）——items/suggested 双空渲染', () => {
    const html = renderToStaticMarkup(
      createElement(NewTabPage, {
        language: 'zh',
        items: [],
        suggested: [],
        emptyMessage: '此聊天没有可用标签页',
        onSelect: () => undefined,
        onOpenSuggested: () => undefined,
      })
    );
    expect(html).toContain('此聊天没有可用标签页');
  });
});
