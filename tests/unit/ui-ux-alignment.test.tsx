import { render, fireEvent, within } from '@testing-library/react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { PlanSteps } from '../../src/modules/chat-shell/components/PlanSteps';
import {
  createDefaultRightPanelState,
  resolveWorkspaceToggleState,
} from '../../src/modules/chat-shell/hooks/useWorkspaceController';
import { resolveWorkspaceTargetPlacement } from '../../src/modules/chat-shell/components/workspaceNavigation';
import {
  MIN_CENTER_CONTENT_WIDTH,
  MIN_RIGHT_PANEL_WIDTH,
  RIGHT_PANEL_CLOSE_THRESHOLD,
  normalizeWorkspaceState,
  resolveSizeFromRatio,
  shouldRenderChatShellHeader,
} from '../../src/modules/chat-shell/components/ChatShell.utils';
import { shouldShowHeaderInbox } from '../../src/widgets/codex-shell/ui/CodexHeader';
import { WorkspaceAddMenu } from '../../src/widgets/codex-shell/ui/WorkspaceAddMenu';
import { WorkspaceHome } from '../../src/widgets/codex-shell/ui/WorkspaceHome';
import { ChangesTab } from '../../src/widgets/detail-panel/ui/tabs/ChangesTab';
import { FilesTab } from '../../src/widgets/detail-panel/ui/tabs/FilesTab';
import {
  PreviewToolbar,
  PreviewToolsMenu,
} from '../../src/widgets/detail-panel/ui/tabs/PreviewTabChrome';
import { copy, viewportPresets } from '../../src/widgets/detail-panel/ui/tabs/PreviewTab.utils';
import { TerminalTab } from '../../src/widgets/detail-panel/ui/tabs/TerminalTab';
import type { DetailPanelView } from '../../src/entities/run';
import { shouldShowRunBlockInMainOutput } from '../../src/modules/chat-shell/components/runActivityPresentation';

describe('UI/UX alignment', () => {
  it('keeps refresh-only completed lifecycle blocks out of the main output stream', () => {
    expect(
      shouldShowRunBlockInMainOutput({
        id: 'tool:generic',
        kind: 'tool',
        status: 'complete',
        title: 'Tool complete',
        titleKey: 'tool.generic.complete',
      })
    ).toBe(false);

    expect(
      shouldShowRunBlockInMainOutput({
        id: 'tool:read-file',
        kind: 'tool',
        status: 'complete',
        title: 'File read complete',
        titleKey: 'tool.read.complete',
        result: 'package.json',
      })
    ).toBe(true);
  });

  it('treats the Codex plugins surface as a page-level route over the chat header', () => {
    expect(shouldRenderChatShellHeader({ isSkillsAndPluginsOpen: false })).toBe(true);
    expect(shouldRenderChatShellHeader({ isSkillsAndPluginsOpen: true })).toBe(false);
  });

  it('opens the right workspace to home when there is no actionable target', () => {
    const next = resolveWorkspaceToggleState(
      {
        isOpen: false,
        view: 'files',
        selectedChangeFile: '',
        openViews: [],
      },
      {
        preferredView: null,
        sideChatPlacement: null,
      }
    );

    expect(next.isOpen).toBe(true);
    expect(next.view).toBe('files');
    expect(next.openViews).toEqual([]);
  });

  it('opens the right workspace directly to an actionable preferred view', () => {
    const next = resolveWorkspaceToggleState(
      {
        isOpen: false,
        view: 'files',
        selectedChangeFile: '',
        openViews: [],
      },
      {
        preferredView: 'changes' satisfies DetailPanelView,
        sideChatPlacement: null,
      }
    );

    expect(next.isOpen).toBe(true);
    expect(next.view).toBe('changes');
    expect(next.openViews).toEqual(['changes']);
  });

  it('keeps workspace session state collapsed by default', () => {
    const normalized = normalizeWorkspaceState();

    expect(normalized.panelState.isOpen).toBe(false);
    expect(normalized.view).toBe('files');
    expect(normalized.openViews).toEqual(['files']);
  });

  it('builds the default right panel with a Files tab without opening it', () => {
    const panel = createDefaultRightPanelState();

    expect(panel.isOpen).toBe(false);
    expect(panel.activeTabId).toBe('files');
    expect(panel.tabs.map((tab) => tab.kind)).toEqual(['files']);
  });

  it('preserves an explicitly expanded workspace for the current session state', () => {
    const normalized = normalizeWorkspaceState({
      panelState: {
        isOpen: true,
        activeTabId: 'files',
        homeState: { isOpen: false },
        tabs: [
          {
            id: 'files',
            kind: 'files',
            title: 'Files',
            source: 'manual',
            closable: false,
            createdAt: 1,
            updatedAt: 1,
          },
        ],
      },
    });

    expect(normalized.panelState.isOpen).toBe(true);
    expect(normalized.view).toBe('files');
    expect(normalized.openViews).toEqual(['files']);
  });

  it('expands running plan steps with one row per step', () => {
    const view = render(
      <PlanSteps
        language="en"
        isExecuting
        steps={[
          { id: 'one', description: 'Collect context', completed: true },
          { id: 'two', description: 'Review UX', completed: true },
          { id: 'three', description: 'Polish surfaces', inProgress: true },
          { id: 'four', description: 'Verify changes' },
        ]}
      />
    );

    const toggle = within(view.container).getByRole('button', { name: /2\/4/ });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(toggle);
    const html = view.container.innerHTML;
    expect(html).toContain('2/4');
    expect(html).toContain('aria-expanded="true"');
    expect(html.match(/data-workbench-step-status=/g)).toHaveLength(4);
    expect(html).not.toContain('Step 3:');
    view.unmount();
  });

  it('renders stale in-progress plan flags as pending when no execution is active', () => {
    const html = renderToStaticMarkup(
      <PlanSteps
        language="en"
        steps={[
          { id: 'one', description: 'Collect context', completed: true },
          { id: 'two', description: 'Implement fix', inProgress: true },
        ]}
      />
    );

    expect(html).toContain('data-workbench-step-status="pending"');
    expect(html).toContain('Implement fix');
    expect(html).not.toContain('In progress');
    expect(html).not.toContain('animate-spin');
  });

  it('does not expose plan approval while the current response is still settling', () => {
    const pendingSteps = [{ id: 'one', description: 'Inspect the UI' }];
    const busyHtml = renderToStaticMarkup(
      <PlanSteps language="en" isExecuting steps={pendingSteps} onApply={() => undefined} />
    );
    const readyHtml = renderToStaticMarkup(
      <PlanSteps language="en" steps={pendingSteps} onApply={() => undefined} />
    );

    expect(busyHtml).not.toContain('data-plan-apply-button');
    expect(readyHtml).toContain('data-plan-apply-button');
  });

  it('keeps the header inbox available for unresolved work regardless of read state', () => {
    expect(shouldShowHeaderInbox({ unresolvedCount: 0, unreadCount: 0 })).toBe(false);
    expect(shouldShowHeaderInbox({ unresolvedCount: 0, unreadCount: 2 })).toBe(false);
    expect(shouldShowHeaderInbox({ unresolvedCount: 2, unreadCount: 0 })).toBe(true);
  });

  it('routes removed bottom workspace targets into the right workspace', () => {
    expect(resolveWorkspaceTargetPlacement()).toBe('right');
    expect(resolveWorkspaceTargetPlacement('right')).toBe('right');
    expect(resolveWorkspaceTargetPlacement('bottom')).toBe('right');
  });

  it('keeps the right workspace open in narrow in-app browser viewports', () => {
    const shellWidth = 599;
    const rightResizeMaxWidth = shellWidth - MIN_CENTER_CONTENT_WIDTH;
    const rightWidth = resolveSizeFromRatio(
      460 / 1280,
      shellWidth,
      MIN_RIGHT_PANEL_WIDTH,
      rightResizeMaxWidth,
      460
    );

    expect(rightResizeMaxWidth).toBeGreaterThan(RIGHT_PANEL_CLOSE_THRESHOLD);
    expect(rightWidth).toBeGreaterThan(0);
  });

  it('keeps the Changes review surface focused on navigation and reading', () => {
    const html = renderToStaticMarkup(
      <ChangesTab
        taskSessionId="task-1"
        language="en"
        selectedProject={undefined}
        selectedChangeFile="src/App.tsx"
        onSelectChangeFile={() => {}}
        runEvents={[
          {
            id: 'diff-1',
            kind: 'diff',
            at: Date.now(),
            summary: 'File changes detected',
            diffSummary: {
              hasChanges: true,
              files: [
                {
                  path: 'src/App.tsx',
                  kind: 'modified',
                  additions: 12,
                  deletions: 4,
                },
              ],
            },
          },
        ]}
      />
    );

    expect(html).toContain('data-changes-review-summary');
    expect(html).toContain('data-changes-file-navigator');
    expect(html).toContain('data-changes-diff-reader');
    expect(html).not.toContain('Local review only');
  });

  it('renders structured workspace cues before URL-only fallbacks', () => {
    const html = renderToStaticMarkup(
      <WorkspaceHome
        language="en"
        placement="right"
        selectedProject={undefined}
        suggestedPreviewUrl="https://fallback.example.com"
        suggestedPreviewUrls={[]}
        workspaceCues={[
          {
            id: 'artifact:docs/report.md',
            kind: 'file',
            title: 'report.md',
            description: 'docs/report.md',
            value: 'docs/report.md',
            source: 'artifact',
          },
        ]}
        changedFileCount={0}
        terminalStatus="idle"
        terminalSessionCount={0}
        onOpenView={() => {}}
        onCreatePreview={() => {}}
        onCreateTerminal={() => {}}
        onCreateProject={() => {}}
        onOpenSideChat={() => {}}
      />
    );

    expect(html).toContain('data-workspace-suggestion="artifact:docs/report.md"');
    expect(html).toContain('data-workspace-suggestion-kind="file"');
    expect(html).toContain('data-workspace-suggestion-source="artifact"');
    expect(html).toContain('data-workspace-suggestion-type="Document"');
    expect(html).toContain('Suggested');
    expect(html).toContain('docs/report.md');
    expect(html).not.toContain('data-workspace-suggestion-url="https://fallback.example.com"');
  });

  it('uses Codex-style new-tab actions instead of a dense control cluster', () => {
    const html = renderToStaticMarkup(
      <WorkspaceHome
        language="en"
        placement="right"
        selectedProject={{ id: 'p1', name: 'new cc', rootPath: '/repo/new cc' }}
        suggestedPreviewUrl="http://localhost:4188"
        suggestedPreviewUrls={['http://localhost:4188']}
        workspaceCues={[]}
        changedFileCount={3}
        terminalStatus="idle"
        terminalSessionCount={0}
        onOpenView={() => {}}
        onCreatePreview={() => {}}
        onCreateTerminal={() => {}}
        onCreateProject={() => {}}
        onOpenSideChat={() => {}}
      />
    );

    expect(html).toContain('data-thread-side-panel-new-tab-action-grid');
    expect(html).toContain('data-thread-side-panel-new-tab-action="preview"');
    expect(html).toContain('data-thread-side-panel-new-tab-action="files"');
    expect(html).toContain('data-thread-side-panel-new-tab-action="side-chat"');
    expect(html).toContain('data-thread-side-panel-new-tab-action="changes"');
    expect(html).toContain('data-thread-side-panel-new-tab-action="terminal"');
    expect(html).toContain('min-h-[116px]');
    expect(html).not.toContain('bg-panel/40 p-1');
    expect(html).toContain('data-workspace-suggestion-type="Website"');
  });

  it('reuses structured workspace cues in the add menu instead of URL-only hints', () => {
    const html = renderToStaticMarkup(
      <WorkspaceAddMenu
        isOpen
        isBottomPlacement={false}
        workspaceCues={[
          {
            id: 'artifact:docs/report.md',
            kind: 'file',
            title: 'report.md',
            description: 'docs/report.md',
            value: 'docs/report.md',
            source: 'artifact',
          },
        ]}
        suggestedPreviewUrls={['https://fallback.example.com']}
        labels={{
          addWorkspaceChanges: 'Changes',
          addWorkspaceFiles: 'Files',
          addWorkspaceSideChat: 'Side chat',
          newWorkspacePreview: 'Web',
          newWorkspaceTerminal: 'Terminal',
          workspaceMenuCreate: 'Create',
          workspaceMenuOpen: 'Open',
        }}
        onOpenView={() => {}}
        onCreatePreview={() => {}}
        onCreatePreviewUrl={() => {}}
        onCreateTerminal={() => {}}
        onOpenSideChat={() => {}}
      />
    );

    expect(html).toContain('data-workspace-add-cue="artifact:docs/report.md"');
    expect(html).toContain('data-workspace-add-cue-kind="file"');
    expect(html).toContain('report.md');
    expect(html).toContain('docs/report.md');
    expect(html).not.toContain('fallback.example.com');
  });

  it('keeps the Web launcher generic and leaves detected URLs to cues', () => {
    const html = renderToStaticMarkup(
      <WorkspaceHome
        language="en"
        placement="right"
        selectedProject={{ id: 'p1', name: 'new cc', rootPath: '/repo/new cc' }}
        suggestedPreviewUrl="https://example.com/very/long/path"
        suggestedPreviewUrls={['https://example.com/very/long/path']}
        workspaceCues={[]}
        changedFileCount={0}
        terminalStatus="idle"
        terminalSessionCount={0}
        onOpenView={() => {}}
        onCreatePreview={() => {}}
        onCreateTerminal={() => {}}
        onCreateProject={() => {}}
        onOpenSideChat={() => {}}
      />
    );

    const previewCardIndex = html.indexOf('data-workspace-home-card="preview"');
    const terminalCardIndex = html.indexOf('data-workspace-home-card="terminal"');
    const previewCardHtml = html.slice(previewCardIndex, terminalCardIndex);

    expect(previewCardHtml).toContain('Open website');
    expect(previewCardHtml).not.toContain('https://example.com/very/long/path');
    expect(html).toContain('data-workspace-suggestion-url="https://example.com/very/long/path"');
  });

  it('uses one project-files label for the workspace home file entry', () => {
    const html = renderToStaticMarkup(
      <WorkspaceHome
        language="en"
        placement="right"
        selectedProject={undefined}
        suggestedPreviewUrl=""
        suggestedPreviewUrls={[]}
        workspaceCues={[]}
        changedFileCount={0}
        terminalStatus="idle"
        terminalSessionCount={0}
        onOpenView={() => {}}
        onCreatePreview={() => {}}
        onCreateTerminal={() => {}}
        onCreateProject={() => {}}
        onOpenSideChat={() => {}}
      />
    );

    expect(html).toContain('Project files');
    expect(html).not.toContain('Project folder');
  });

  it('keeps project files inside the right workspace even before a project is selected', () => {
    const html = renderToStaticMarkup(
      <WorkspaceHome
        language="en"
        placement="right"
        selectedProject={undefined}
        suggestedPreviewUrl=""
        suggestedPreviewUrls={[]}
        workspaceCues={[]}
        changedFileCount={0}
        terminalStatus="idle"
        terminalSessionCount={0}
        onOpenView={() => {}}
        onCreatePreview={() => {}}
        onCreateTerminal={() => {}}
        onCreateProject={() => {}}
        onOpenSideChat={() => {}}
      />
    );

    expect(html).toContain('data-workspace-home-card="files"');
    expect(html).toContain('data-thread-side-panel-new-tab-action="files"');
    expect(html).not.toContain('data-workspace-home-card="workspace"');
  });

  it('passes a focused project file into the files workspace surface', () => {
    const html = renderToStaticMarkup(
      <FilesTab
        taskSessionId="task-1"
        language="en"
        selectedProject={{ id: 'p1', name: 'new cc', rootPath: '/repo/new cc' }}
        focusedPath="src/App.tsx"
        onCreateProject={() => {}}
      />
    );

    expect(html).toContain('data-files-focused-path="src/App.tsx"');
  });

  it('renders terminal sessions as lightweight pills with cwd-aware labels', () => {
    const html = renderToStaticMarkup(
      <TerminalTab
        language="en"
        terminalCwd="/Users/example/project-alpha"
        terminalLines={[]}
        terminalStatus="idle"
        terminalSessions={[
          { id: 'term-1', cwd: '/Users/example/project-alpha', lines: [], status: 'idle' },
          { id: 'term-2', cwd: '/tmp/build', lines: [], status: 'running' },
        ]}
        activeTerminalSessionId="term-2"
        onActivateTerminalSession={() => {}}
        onCloseTerminalSession={() => {}}
        onClearTerminal={() => {}}
        onRestartTerminal={() => {}}
        onTerminalCommand={() => {}}
      />
    );

    expect(html).toContain('data-terminal-session-pill="term-1"');
    expect(html).toContain('data-terminal-session-pill="term-2"');
    expect(html).toContain('project-alpha');
    expect(html).toContain('build');
    expect(html).not.toContain('<select');
  });

  it('mounts the xterm surface for the active Electron PTY session', () => {
    const html = renderToStaticMarkup(
      <TerminalTab
        language="en"
        terminalCwd="/tmp/newcc-terminal"
        terminalLines={[]}
        terminalStatus="running"
        terminalSessions={[
          {
            id: 'term-1',
            electronSessionId: 'pty-1',
            cwd: '/tmp/newcc-terminal',
            lines: [],
            status: 'running',
          },
        ]}
        activeTerminalSessionId="term-1"
        onClearTerminal={() => {}}
        onRestartTerminal={() => {}}
        onTerminalCommand={() => {}}
      />
    );

    expect(html).toContain('data-terminal-view="pty-1"');
    expect(html).not.toContain('Type a command to start the terminal.');
  });

  it('keeps the browser chrome aligned to Codex browse/comment and menu hierarchy', () => {
    const html = renderToStaticMarkup(
      <PreviewToolbar
        t={copy.en}
        address="http://localhost:4188"
        activePreview={{
          id: 'preview-1',
          title: 'Local preview',
          url: 'http://localhost:4188',
          history: ['http://localhost:4188'],
          historyIndex: 0,
          status: 'ready',
          reloadKey: 0,
        }}
        activeUrl="http://localhost:4188"
        canGoBack={false}
        canGoForward={false}
        viewport={viewportPresets[0]}
        isCommentMode={false}
        hasPendingComments={false}
        isToolsOpen={false}
        isViewportMenuOpen={false}
        isDeviceToolbarVisible
        isFloatingComposerVisible
        zoomLevel={1}
        browserCapabilities={{
          ok: true,
          capabilities: [
            { id: 'viewport', description: 'Viewport control' },
            { id: 'pageAssets', description: 'Page assets' },
          ],
        }}
        capabilitySummary="viewport / pageAssets"
        toolsButtonRef={{ current: null }}
        viewportButtonRef={{ current: null }}
        setAddress={() => {}}
        setIsToolsOpen={() => {}}
        setIsViewportMenuOpen={() => {}}
        onBackForward={() => {}}
        onReload={() => {}}
        onOpen={() => {}}
        onNavigate={() => {}}
        onViewport={() => {}}
        onCapture={() => {}}
        onCopyScreenshot={() => {}}
        onAnnotationToggle={() => {}}
        onClearComments={() => {}}
        onAssets={() => {}}
        onVisibility={() => {}}
        onOpenExternal={() => {}}
        onToggleDeviceToolbar={() => {}}
        onToggleFloatingComposer={() => {}}
        onZoom={() => {}}
      />
    );

    // 2026-08-28 工具栏 Codex 对齐：单一注释切换钮 + 地址栏悬停 ⋯ 菜单，
    // 分段控件/常驻视图钮/常驻工具钮退役（视图预设并入浏览器选项菜单）
    expect(html).not.toContain('data-preview-mode-toggle="browse"');
    expect(html).not.toContain('data-preview-mode-toggle="comment"');
    expect(html).toContain('data-preview-comment-toggle');
    expect(html).toContain('data-preview-address-menu-button');
    expect(html).toContain('data-preview-address-input');
    expect(html).not.toContain('data-preview-view-button');
    expect(html).not.toContain('data-preview-tools-button');
    expect(html).not.toContain('data-preview-capture-button');
  });

  it('groups browser tools into actions, products and zoom, with direct developer and find commands', () => {
    const html = renderToStaticMarkup(
      <PreviewToolsMenu
        t={copy.en}
        activeUrl="http://localhost:4188"
        isCommentMode={false}
        hasPendingComments
        isDeviceToolbarVisible
        isFloatingComposerVisible
        zoomLevel={1}
        onCapture={() => {}}
        onCopyScreenshot={() => {}}
        onAnnotationToggle={() => {}}
        onClearComments={() => {}}
        onAssets={() => {}}
        onVisibility={() => {}}
        onOpenExternal={() => {}}
        onDevTools={() => {}}
        onFind={() => {}}
        onZoom={() => {}}
      />
    );

    expect(html).toContain('data-preview-tools-section="actions"');
    expect(html).toContain('data-preview-tools-section="products"');
    expect(html).not.toContain('data-preview-tools-section="options"');
    expect(html).toContain('data-preview-tools-section="zoom"');
    expect(html).toContain('data-preview-copy-screenshot-button');
    expect(html).toContain('data-preview-clear-comments-button');
    expect(html).not.toContain('data-preview-annotation-button');
    expect(html).toContain('Developer tools');
    expect(html).not.toContain('data-preview-option="device-toolbar"');
    expect(html).toContain('Find in page');
    expect(html).not.toContain('data-preview-option="floating-composer"');
    expect(html).toContain('data-preview-zoom-item="1.25"');
  });

  it('offers Save image in the browser share menu and hides it without a handler', () => {
    const renderShareMenu = (onSaveImage?: () => void) =>
      renderToStaticMarkup(
        <PreviewToolbar
          t={copy.en}
          address="http://localhost:4188"
          activePreview={{
            id: 'preview-1',
            title: 'Local preview',
            url: 'http://localhost:4188',
            history: ['http://localhost:4188'],
            historyIndex: 0,
            status: 'ready',
            reloadKey: 0,
          }}
          activeUrl="http://localhost:4188"
          canGoBack={false}
          canGoForward={false}
          viewport={viewportPresets[0]}
          isCommentMode={false}
          hasPendingComments={false}
          zoomLevel={1}
          browserCapabilities={{ ok: true, capabilities: [] }}
          capabilitySummary=""
          setAddress={() => {}}
          onBackForward={() => {}}
          onReload={() => {}}
          onOpen={() => {}}
          onNavigate={() => {}}
          onViewport={() => {}}
          onCapture={() => {}}
          onCopyScreenshot={() => {}}
          onSaveImage={onSaveImage}
          onAnnotationToggle={() => {}}
          onClearComments={() => {}}
          onAssets={() => {}}
          onOpenExternal={() => {}}
          onSendToChat={() => {}}
          onZoom={() => {}}
          showBrowserControls
          browserActions={{
            popover: 'share',
            onPopoverChange: () => {},
            downloads: [],
            onDownloadAction: () => {},
            isPickingElement: false,
            onToggleElementPicker: () => {},
          }}
        />
      );

    const withHandler = renderShareMenu(() => {});
    expect(withHandler).toContain('data-browser-save-image-button');
    expect(withHandler).toContain('Save image');
    expect(withHandler).toContain('data-browser-copy-screenshot-button');

    // Without the handler (capability missing) the item never claims to exist.
    expect(renderShareMenu(undefined)).not.toContain('data-browser-save-image-button');
  });
});
