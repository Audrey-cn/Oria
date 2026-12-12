import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { OriaCoreDesktopWorkspace } from '../../src/modules/oria-shell/components/OriaCoreDesktopWorkspace';
import { NewTabPage, sidePanelAddItems } from '../../src/modules/oria-shell/components/NewTabPage';
import { OriaCoreSidePanelAddMenu } from '../../src/modules/oria-shell/components/OriaCoreWorkspaceTabStrip';
import { PreviewLauncher } from '../../src/modules/oria-shell/components/PreviewLauncher';
import {
  createOriaCoreWorkspacePanelState,
  ensureOriaCoreEmptyPreviewTab,
  ensureOriaCoreFilePreviewTab,
  oriaCoreWorkspaceLauncherKind,
  oriaCoreWorkspaceTopology,
  hydrateOriaCoreWorkspaceTopology,
} from '../../src/modules/oria-shell/model/oria-core-workspace-topology';

afterEach(cleanup);

describe('W1 first-class Workbench launcher', () => {
  it('offers seven Workbench actions in both languages', () => {
    for (const language of ['en', 'zh'] as const) {
      expect(sidePanelAddItems(language).map((item) => item.kind)).toEqual([
        'files',
        'changes',
        'terminal',
        'browser',
        'preview',
        'plan',
        'ssh',
      ]);
    }
    expect(sidePanelAddItems('en').map((item) => item.title)).toEqual([
      'Files',
      'Changes',
      'Terminal',
      'Browser',
      'Preview',
      'Plan',
      'SSH Remote',
    ]);
    expect(sidePanelAddItems('zh').map((item) => item.title)).toEqual([
      '文件',
      '变更',
      '终端',
      '浏览器',
      '预览',
      '计划',
      'SSH 远程',
    ]);
  });

  it('dispatches distinct Preview and Browser actions from the home page', () => {
    const onSelect = vi.fn();
    render(
      <NewTabPage
        language="en"
        items={sidePanelAddItems('en')}
        suggested={[]}
        emptyMessage=""
        onSelect={onSelect}
        onOpenSuggested={vi.fn()}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: /^Preview/ }));
    expect(onSelect.mock.lastCall?.[0].kind).toBe('preview');
    fireEvent.click(screen.getByRole('button', { name: /^Browser/ }));
    expect(onSelect.mock.lastCall?.[0].kind).toBe('browser');
    expect(screen.queryByRole('button', { name: /Side chat/ })).toBeNull();
  });

  it('uses the same first-class actions in the add menu', () => {
    const onSelect = vi.fn();
    render(
      <OriaCoreSidePanelAddMenu
        language="en"
        items={sidePanelAddItems('en')}
        suggested={[]}
        emptyMessage=""
        selectedKind="browser"
        onSelect={onSelect}
        onOpenSuggested={vi.fn()}
      />
    );
    fireEvent.click(screen.getByRole('menuitem', { name: /^Browser/ }));
    expect(onSelect.mock.lastCall?.[0].kind).toBe('browser');
  });

  it('preserves distinct empty file preview and browser tabs across restore', () => {
    const state = ensureOriaCoreFilePreviewTab(
      ensureOriaCoreEmptyPreviewTab(createOriaCoreWorkspacePanelState())
    );
    expect(state.tabs.map(oriaCoreWorkspaceLauncherKind)).toEqual(['browser', 'preview']);
    const restored = hydrateOriaCoreWorkspaceTopology(oriaCoreWorkspaceTopology(state));
    expect(restored.tabs.map(oriaCoreWorkspaceLauncherKind)).toEqual(['browser', 'preview']);
    expect(ensureOriaCoreFilePreviewTab(state).tabs).toHaveLength(2);
  });

  it('opens an entered file internally or switches to project files', async () => {
    const onOpen = vi.fn(async () => undefined);
    const onShowFiles = vi.fn();
    render(<PreviewLauncher language="en" onOpen={onOpen} onShowFiles={onShowFiles} />);
    fireEvent.change(screen.getByRole('textbox', { name: 'File path' }), {
      target: { value: ' src/index.ts ' },
    });
    const open = screen.getByRole('button', { name: 'Open' });
    fireEvent.submit(open.closest('form')!);
    await waitFor(() => expect(open).toHaveProperty('disabled', false));
    expect(onOpen).toHaveBeenCalledWith('src/index.ts');
    fireEvent.click(screen.getByRole('button', { name: 'Browse project files' }));
    expect(onShowFiles).toHaveBeenCalledOnce();
  });

  it('renders the file launcher instead of a browser for the first-class Preview tab', () => {
    const state = ensureOriaCoreFilePreviewTab(createOriaCoreWorkspacePanelState());
    const markup = renderToStaticMarkup(
      <OriaCoreDesktopWorkspace
        sessionId="launcher-integration"
        cwd="/workspace"
        language="en"
        state={{
          activeView: 'preview',
          previewTabs: [],
          activePreviewId: null,
          agentTerminals: [],
          activeTerminalId: null,
        }}
        tabs={state.tabs}
        activeTabId={state.activeTabId}
        width={640}
        minWidth={320}
        maxWidth={920}
        closeThreshold={216}
        isFullWidth={false}
        onWidthChange={vi.fn()}
        onRequestClose={vi.fn()}
        onActivateTab={vi.fn()}
        onCloseTab={vi.fn()}
        onSelectTerminal={vi.fn()}
        onCloseTerminal={vi.fn()}
        onOpenPreview={vi.fn(async () => undefined)}
      />
    );
    expect(markup).toContain('data-oria-core-file-preview-launcher');
    expect(markup).toContain('Preview a workspace file');
    expect(markup).not.toContain('data-oria-core-browser-tab');
  });

  it('waits for the session workspace binding before listing the project while keeping session files', () => {
    const markup = renderToStaticMarkup(
      <OriaCoreDesktopWorkspace
        sessionId="binding-integration"
        cwd="/workspace"
        language="en"
        state={{
          activeView: 'files',
          previewTabs: [],
          activePreviewId: null,
          agentTerminals: [],
          activeTerminalId: null,
        }}
        tabs={[
          {
            id: 'files',
            kind: 'files',
            title: 'Files',
            source: 'manual',
            closable: true,
            createdAt: 0,
            updatedAt: 0,
          },
        ]}
        activeTabId="files"
        workspaceReady={false}
        workspaceAvailable
        width={640}
        minWidth={320}
        maxWidth={920}
        closeThreshold={216}
        isFullWidth={false}
        onWidthChange={vi.fn()}
        onRequestClose={vi.fn()}
        onActivateTab={vi.fn()}
        onCloseTab={vi.fn()}
        onSelectTerminal={vi.fn()}
        onCloseTerminal={vi.fn()}
        onOpenPreview={vi.fn(async () => undefined)}
      />
    );
    expect(markup).toContain('data-oria-core-workspace-binding');
    expect(markup).toContain('Session files');
    expect(markup).not.toContain('role="tree"');
  });

  it.each(['files', 'preview:file'])(
    'keeps file-open failures visible on %s so users can retry',
    (id) => {
      const markup = renderToStaticMarkup(
        <OriaCoreDesktopWorkspace
          sessionId="failed-open"
          cwd="/workspace"
          language="en"
          surfaceError="File access denied"
          state={{
            activeView: 'files',
            previewTabs: [],
            activePreviewId: null,
            agentTerminals: [],
            activeTerminalId: null,
          }}
          tabs={[
            {
              id,
              kind: id === 'files' ? 'files' : 'preview',
              title: id,
              source: 'manual',
              closable: true,
              createdAt: 0,
              updatedAt: 0,
            },
          ]}
          activeTabId={id}
          width={640}
          minWidth={320}
          maxWidth={920}
          closeThreshold={216}
          isFullWidth={false}
          onWidthChange={vi.fn()}
          onRequestClose={vi.fn()}
          onActivateTab={vi.fn()}
          onCloseTab={vi.fn()}
          onSelectTerminal={vi.fn()}
          onCloseTerminal={vi.fn()}
          onOpenPreview={vi.fn(async () => undefined)}
        />
      );
      expect(markup).toContain('File access denied');
      expect(markup).toContain('role="alert"');
    }
  );
});
