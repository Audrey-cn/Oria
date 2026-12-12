import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

import {
  OriaCoreDesktopSurfaceController,
  type OriaCoreDesktopSurfacePorts,
} from '../../src/modules/oria-shell/model/desktop-surface-controller';
import { emptyOriaCoreDesktopWorkspaceState } from '../../src/modules/oria-shell/model/desktop-workspace-state';
import {
  oriaCoreDefaultTabTitle,
  type OriaCoreWorkspaceTab,
} from '../../src/modules/oria-shell/model/oria-core-workspace-topology';

function workspaceTab(id: string, kind: OriaCoreWorkspaceTab['kind']): OriaCoreWorkspaceTab {
  return {
    id,
    kind,
    title: oriaCoreDefaultTabTitle(kind),
    props: undefined,
    state: undefined,
    source: 'manual',
    closable: true,
    pinned: false,
    createdAt: 0,
    updatedAt: 0,
  };
}

const workspacePath = resolve(
  process.cwd(),
  'src/modules/oria-shell/components/OriaCoreDesktopWorkspace.tsx'
);
const filePreviewPath = resolve(process.cwd(), 'src/modules/oria-shell/components/FilePreview.tsx');
function installWindow() {
  const storage = {
    getItem: vi.fn(() => null),
    setItem: vi.fn(),
    removeItem: vi.fn(),
    clear: vi.fn(),
    key: vi.fn(() => null),
    length: 0,
  };
  // vitest 5 jsdom defines globalThis.localStorage as getter-only — assign via defineProperty.
  Object.defineProperty(globalThis, 'localStorage', {
    value: storage,
    configurable: true,
    writable: true,
  });
  Object.assign(window, {
    electronAPI: {
      terminal: undefined,
      filesystem: undefined,
      oriaCore: {
        readWorkspaceChanges: vi.fn(),
        readWorkspaceFileDiff: vi.fn(),
      },
      browserView: {
        open: vi.fn(async () => ({ ok: true })),
        close: vi.fn(async () => ({ ok: true })),
        setBounds: vi.fn(async () => ({ ok: true })),
      },
    },
    requestAnimationFrame: (callback: () => void) => {
      callback();
      return 1;
    },
    cancelAnimationFrame: vi.fn(),
  });
}

describe('Hermes desktop workspace', () => {
  it('closes an Agent terminal view without killing an interactive PTY', async () => {
    installWindow();
    const { closeOriaCoreWorkspaceTerminal } =
      await import('../../src/modules/oria-shell/components/OriaCoreDesktopWorkspace');
    const closeAgentTerminal = vi.fn();
    const killInteractiveTerminal = vi.fn();

    closeOriaCoreWorkspaceTerminal(
      'agent-proc-1',
      ['agent-proc-1'],
      closeAgentTerminal,
      killInteractiveTerminal
    );

    expect(closeAgentTerminal).toHaveBeenCalledOnce();
    expect(closeAgentTerminal).toHaveBeenCalledWith('agent-proc-1');
    expect(killInteractiveTerminal).not.toHaveBeenCalled();
  });

  it('provides the source-backed workspace components', () => {
    expect(existsSync(workspacePath)).toBe(true);
    expect(existsSync(filePreviewPath)).toBe(true);
  });

  it('renders the workspace strip with Files, Changes, Terminal, and Preview tabs', async () => {
    installWindow();
    const { OriaCoreDesktopWorkspace } =
      await import('../../src/modules/oria-shell/components/OriaCoreDesktopWorkspace');
    const markup = renderToStaticMarkup(
      <OriaCoreDesktopWorkspace
        sessionId="s1"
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
          workspaceTab('files', 'files'),
          workspaceTab('changes', 'changes'),
          workspaceTab('terminal', 'terminal'),
          workspaceTab('preview', 'preview'),
        ]}
        activeTabId="files"
        width={420}
        minWidth={240}
        maxWidth={720}
        closeThreshold={216}
        onWidthChange={vi.fn()}
        onRequestClose={vi.fn()}
        onActivateTab={vi.fn()}
        onCloseTab={vi.fn()}
        onSelectTerminal={vi.fn()}
        onCloseTerminal={vi.fn()}
        onOpenPreview={vi.fn(async () => undefined)}
      />
    );

    expect(markup).toContain('>Files<');
    expect(markup).toContain('>Changes<');
    expect(markup).toContain('>Terminal<');
    expect(markup).toContain('>New tab<');
    expect(markup).not.toMatch(/>Context<|>Timeline<|Side chat|>MCP<|Capabilities/);
  });

  it('routes a Files selection through the controller preview resolver', async () => {
    installWindow();
    const { selectOriaCoreWorkspaceFile } =
      await import('../../src/modules/oria-shell/components/OriaCoreDesktopWorkspace');
    const target = {
      kind: 'file' as const,
      source: 'src/App.tsx',
      label: 'App.tsx',
      path: '/workspace/src/App.tsx',
      previewKind: 'text' as const,
      language: 'typescript',
      content: 'export default App;',
      byteSize: 19,
      truncated: false,
    };
    const dispatch = vi.fn();
    const resolvePreviewTarget = vi.fn(async () => target);
    const ports: OriaCoreDesktopSurfacePorts = {
      activeSessionId: () => 's1',
      readTerminal: () => null,
      readPreview: async () => null,
      readWindowBelow: async () => null,
      resolvePreviewTarget,
      applyReaction: vi.fn(),
      respond: vi.fn(async () => undefined),
      dispatch,
      report: vi.fn(),
    };
    const controller = new OriaCoreDesktopSurfaceController(ports);

    await selectOriaCoreWorkspaceFile('src/App.tsx', (path) =>
      controller.openPreview('s1', path, { focus: true })
    );

    expect(resolvePreviewTarget).toHaveBeenCalledWith('s1', 'src/App.tsx');
    expect(dispatch).toHaveBeenCalledWith({
      type: 'preview.open',
      sessionId: 's1',
      target,
      focus: true,
    });
  });

  it('renders FilesTab content directly when files tab is active, even with binding error', async () => {
    installWindow();
    const { OriaCoreDesktopWorkspace } =
      await import('../../src/modules/oria-shell/components/OriaCoreDesktopWorkspace');
    const markup = renderToStaticMarkup(
      <OriaCoreDesktopWorkspace
        sessionId="s1"
        cwd="/workspace"
        language="en"
        state={{
          activeView: 'files',
          previewTabs: [],
          activePreviewId: null,
          agentTerminals: [],
          activeTerminalId: null,
        }}
        tabs={[workspaceTab('files', 'files')]}
        activeTabId="files"
        width={420}
        minWidth={240}
        maxWidth={720}
        closeThreshold={216}
        workspaceReady={false}
        bindingError="Hermes workspace s1: owner mismatch"
        onWidthChange={vi.fn()}
        onRequestClose={vi.fn()}
        onActivateTab={vi.fn()}
        onCloseTab={vi.fn()}
        onSelectTerminal={vi.fn()}
        onCloseTerminal={vi.fn()}
        onOpenPreview={vi.fn(async () => undefined)}
      />
    );

    // Files/Changes/Terminal render their own components before the workspace gate,
    // so binding errors no longer appear in authority-view panels.
    expect(markup).not.toContain('Binding Hermes workspace');
    expect(markup).toContain('data-app-shell-tab-panel-controller');
  });

  it('renders the new-tab empty state (never a silent first-tab fallback) for a dangling activeTabId', async () => {
    installWindow();
    const { OriaCoreDesktopWorkspace } =
      await import('../../src/modules/oria-shell/components/OriaCoreDesktopWorkspace');
    const markup = renderToStaticMarkup(
      <OriaCoreDesktopWorkspace
        sessionId="s1"
        cwd="/workspace"
        language="en"
        state={{
          activeView: 'preview',
          previewTabs: [
            {
              id: 'url:https://a.test',
              target: {
                kind: 'url',
                source: 'https://a.test',
                label: 'A',
                url: 'https://a.test',
              },
            },
          ],
          activePreviewId: 'url:https://a.test',
          agentTerminals: [],
          activeTerminalId: null,
        }}
        tabs={[workspaceTab('files', 'files')]}
        activeTabId="missing-tab"
        width={420}
        minWidth={240}
        maxWidth={720}
        closeThreshold={216}
        onWidthChange={vi.fn()}
        onRequestClose={vi.fn()}
        onActivateTab={vi.fn()}
        onCloseTab={vi.fn()}
        onSelectTerminal={vi.fn()}
        onCloseTerminal={vi.fn()}
        onOpenPreview={vi.fn(async () => undefined)}
      />
    );

    // 双轨扫描 F3：悬挂激活 id 不得静默换到 tabs[0]（那会显示 Files 却高亮 nothing），
    // 也不得借 at(-1)/[0] 兜底渲染其它 tab 的 payload —— 一律 0-tab 新标签页空态。
    expect(markup).not.toContain('data-app-shell-tab-panel-controller');
    expect(markup).toContain('data-oria-core-new-tab-page');
    // reducer 残留 payload 不得拉起浏览器宿主（aside 的 active-preview-id 诊断属性除外）
    expect(markup).not.toContain('data-oria-core-browser-view');
  });

  it('renders FilesTab content for projectless conversations instead of unavailable message', async () => {
    installWindow();
    const { OriaCoreDesktopWorkspace } =
      await import('../../src/modules/oria-shell/components/OriaCoreDesktopWorkspace');
    const markup = renderToStaticMarkup(
      <OriaCoreDesktopWorkspace
        sessionId="projectless"
        cwd={null}
        language="en"
        state={{
          activeView: 'files',
          previewTabs: [],
          activePreviewId: null,
          agentTerminals: [],
          activeTerminalId: null,
        }}
        tabs={[workspaceTab('files', 'files')]}
        activeTabId="files"
        width={420}
        minWidth={240}
        maxWidth={720}
        closeThreshold={216}
        workspaceAvailable={false}
        workspaceReady={false}
        onWidthChange={vi.fn()}
        onRequestClose={vi.fn()}
        onActivateTab={vi.fn()}
        onCloseTab={vi.fn()}
        onSelectTerminal={vi.fn()}
        onCloseTerminal={vi.fn()}
        onOpenPreview={vi.fn(async () => undefined)}
      />
    );

    // Files/Changes/Terminal render their own components before the workspace gate,
    // so the unavailable message is no longer shown for authority-view tabs.
    expect(markup).not.toContain('This conversation has no project workspace');
    expect(markup).not.toContain('Binding Hermes workspace');
  });

  it('mounts Terminal content even before the active Hermes owner is bound', async () => {
    installWindow();
    const { OriaCoreDesktopWorkspace } =
      await import('../../src/modules/oria-shell/components/OriaCoreDesktopWorkspace');
    const markup = renderToStaticMarkup(
      <OriaCoreDesktopWorkspace
        sessionId="s2"
        cwd="/workspace-b"
        language="en"
        state={{
          activeView: 'terminal',
          previewTabs: [],
          activePreviewId: null,
          agentTerminals: [],
          activeTerminalId: null,
        }}
        tabs={[workspaceTab('terminal', 'terminal')]}
        activeTabId="terminal"
        width={420}
        minWidth={240}
        maxWidth={720}
        closeThreshold={216}
        workspaceReady={false}
        onWidthChange={vi.fn()}
        onRequestClose={vi.fn()}
        onActivateTab={vi.fn()}
        onCloseTab={vi.fn()}
        onSelectTerminal={vi.fn()}
        onCloseTerminal={vi.fn()}
        onOpenPreview={vi.fn(async () => undefined)}
      />
    );

    // Terminal renders its own content before the workspace gate.
    expect(markup).not.toContain('Binding Hermes workspace');
    expect(markup).toContain('data-oria-core-new-terminal');
  });

  it('renders escaped file source and discloses truncation', async () => {
    const { FilePreview } = await import('../../src/modules/oria-shell/components/FilePreview');
    const markup = renderToStaticMarkup(
      <FilePreview
        language="en"
        target={{
          kind: 'file',
          source: './unsafe.md',
          label: 'unsafe.md',
          path: '/workspace/unsafe.md',
          previewKind: 'text',
          language: 'markdown',
          content: '<img src=x onerror="alert(1)">',
          byteSize: 50_000,
          truncated: true,
        }}
      />
    );

    expect(markup).toContain('/workspace/unsafe.md');
    expect(markup).toContain('&lt;img src=x onerror=&quot;alert(1)&quot;&gt;');
    expect(markup).toContain('truncated');
    expect(readFileSync(filePreviewPath, 'utf8')).not.toContain('dangerouslySetInnerHTML');
  });

  it('shows the single-file project-preview hint and an explicit entry for a rendered HTML file', async () => {
    const { FilePreview } = await import('../../src/modules/oria-shell/components/FilePreview');
    const markup = renderToStaticMarkup(
      <FilePreview
        language="en"
        target={{
          kind: 'file',
          source: './page.html',
          label: 'page.html',
          path: '/workspace/page.html',
          previewKind: 'text',
          language: 'html',
          content: '<html><body><img src="logo.png"></body></html>',
          byteSize: 40,
          truncated: false,
        }}
        workspaceRoot="/workspace"
        workspaceAvailable
        onOpenInProjectPreview={vi.fn()}
      />
    );

    // A clear, human-readable limitation notice plus the explicit entry.
    expect(markup).toContain('Some images and styles need the project preview');
    expect(markup).toContain('Open in Project Preview');
    expect(markup).toContain('data-oria-core-file-preview-project-hint');
    expect(markup).toContain('data-oria-core-file-preview-open-project');
  });

  it('keeps the single-file preview sandboxed and CSP-safe and never relaxes it for the project-preview entry', async () => {
    const source = readFileSync(filePreviewPath, 'utf8');
    // The limited render must keep its strict sandbox and never allow same-origin,
    // top navigation, or remote resource loading to show local images/styles.
    expect(source).toContain('sandbox="allow-scripts"');
    expect(source).not.toContain('allow-same-origin');
    expect(source).not.toMatch(/sandbox="[^"]*allow-top-navigation/);
    expect(source).not.toContain('dangerouslySetInnerHTML');
    // The project-preview entry is an explicit call-out to the existing built-in
    // browser; it must not widen file permissions or open remote resources inline.
    expect(source).toContain('onOpenInProjectPreview');
    expect(source).toContain('composeHtmlPreviewDocument(content)');
  });

  it('disables the project-preview entry and explains why when the workspace permission is unavailable', async () => {
    const { FilePreview } = await import('../../src/modules/oria-shell/components/FilePreview');
    const markup = renderToStaticMarkup(
      <FilePreview
        language="en"
        target={{
          kind: 'file',
          source: './page.html',
          label: 'page.html',
          path: '/workspace/page.html',
          previewKind: 'text',
          language: 'html',
          content: '<html></html>',
          byteSize: 13,
          truncated: false,
        }}
        workspaceRoot="/workspace"
        workspaceAvailable={false}
        onOpenInProjectPreview={vi.fn()}
      />
    );

    // Permission invalidation: the entry is replaced with an understandable
    // reason, instead of silently failing or opening anyway.
    expect(markup).toContain('data-oria-core-file-preview-project-unavailable');
    expect(markup).toContain('no authorized local project');
    expect(markup).not.toContain('data-oria-core-file-preview-open-project');
  });

  it('hides the project-preview hint for non-visual text files and virtual documents', async () => {
    const { FilePreview } = await import('../../src/modules/oria-shell/components/FilePreview');
    const textOnly = renderToStaticMarkup(
      <FilePreview
        language="en"
        target={{
          kind: 'file',
          source: './notes.md',
          label: 'notes.md',
          path: '/workspace/notes.md',
          previewKind: 'text',
          language: 'markdown',
          content: '# notes',
          byteSize: 7,
          truncated: false,
        }}
        workspaceRoot="/workspace"
        workspaceAvailable
        onOpenInProjectPreview={vi.fn()}
      />
    );
    const virtualDoc = renderToStaticMarkup(
      <FilePreview
        language="en"
        target={{
          kind: 'file',
          source: './page.html',
          label: 'page.html',
          path: '/workspace/page.html',
          previewKind: 'text',
          language: 'html',
          content: '<html></html>',
          byteSize: 13,
          truncated: false,
          virtual: true,
        }}
        workspaceRoot="/workspace"
        workspaceAvailable
        onOpenInProjectPreview={vi.fn()}
      />
    );

    // Markdown has no same-directory images/styles to lose, and virtual docs are
    // not project files — neither gets the project-preview hint or entry.
    expect(textOnly).not.toContain('data-oria-core-file-preview-project-hint');
    expect(virtualDoc).not.toContain('data-oria-core-file-preview-project-hint');
    expect(virtualDoc).not.toContain('data-oria-core-file-preview-open-project');
  });

  it('gives a clear moved-or-missing path message when the project preview cannot resolve', async () => {
    installWindow();
    // Mirror the promotion resolver contract: a missing file rejects with ENOENT
    // and the notice must tell the user to reopen from the file tree.
    const source = readFileSync(workspacePath, 'utf8');
    expect(source).toContain('preferBrowser: true');
    expect(source).toContain('ENOENT');
    expect(source).toContain('Reopen it from the file tree');
    expect(source).toContain('onOpenInProjectPreview');
    // The promotion path reuses the existing built-in browser (resolveBrowserPreview
    // + onOpenPreview) and never touches the Bot module or screenshot menu.
    const promoteBlock = source.slice(
      source.indexOf('async function promoteLocalHtml'),
      source.indexOf('const reloadSelectedFilePreview')
    );
    expect(promoteBlock).toContain('preferBrowser: true');
    expect(promoteBlock).toContain('onOpenPreview(resolved.url)');
    expect(promoteBlock).not.toContain('screenshot');
  });

  it('keeps the empty workspace state owned by the fixed Task 1-5 reducer', () => {
    expect(emptyOriaCoreDesktopWorkspaceState()).toEqual({});
  });

  it('stores background events without calling any visible focus callback', async () => {
    const { applyOriaCoreDesktopSurfaceAction } =
      await import('../../src/modules/oria-shell/hooks/useOriaCoreDesktopSurface');
    const onRevealSidebar = vi.fn();
    const onRevealChat = vi.fn();
    const onRevealWorkspace = vi.fn();
    const next = applyOriaCoreDesktopSurfaceAction(
      emptyOriaCoreDesktopWorkspaceState(),
      {
        type: 'preview.open',
        sessionId: 'background',
        target: {
          kind: 'url',
          source: 'https://example.com',
          label: 'Example',
          url: 'https://example.com',
        },
        focus: false,
      },
      { onRevealSidebar, onRevealChat, onRevealWorkspace }
    );

    expect(next.background.activePreviewId).toBe('url:https://example.com');
    expect(onRevealSidebar).not.toHaveBeenCalled();
    expect(onRevealChat).not.toHaveBeenCalled();
    expect(onRevealWorkspace).not.toHaveBeenCalled();
  });

  it('hides every per-tab native preview of the session when its surface is hidden（B1 宿主化）', async () => {
    installWindow();
    const { hideOriaCorePreviewViews } =
      await import('../../src/modules/oria-shell/hooks/useOriaCoreDesktopSurface');
    const setBounds = vi.fn(async () => ({ ok: true }));

    await hideOriaCorePreviewViews('s1', ['url:https://a.test', 'url:https://b.test'], {
      setBounds,
    });

    expect(setBounds).toHaveBeenCalledWith({
      scopeId: 'oria-core-preview:s1:preview',
      bounds: null,
    });
    expect(setBounds).toHaveBeenCalledWith({
      scopeId: 'oria-core-preview:s1:url:https://a.test',
      bounds: null,
    });
    expect(setBounds).toHaveBeenCalledWith({
      scopeId: 'oria-core-preview:s1:url:https://b.test',
      bounds: null,
    });
  });

  it('keeps a background resolver failure attached to its owning session', async () => {
    const { oriaCoreDesktopSurfaceErrorSessionId } =
      await import('../../src/modules/oria-shell/hooks/useOriaCoreDesktopSurface');

    expect(
      oriaCoreDesktopSurfaceErrorSessionId(
        'Hermes desktop surface (background): preview target failed: outside workspace',
        'visible'
      )
    ).toBe('background');
  });

  it('provides an identity-checked BrowserView preview reader', async () => {
    const module =
      (await import('../../src/modules/oria-shell/hooks/useOriaCoreDesktopSurface')) as unknown as Record<
        string,
        unknown
      >;

    expect(module.readMatchingBrowserPreview).toBeTypeOf('function');
  });

  it('never answers a background URL2 read with native URL1 content', async () => {
    const { readMatchingBrowserPreview } =
      (await import('../../src/modules/oria-shell/hooks/useOriaCoreDesktopSurface')) as unknown as {
        readMatchingBrowserPreview(
          api: {
            read(input: { scopeId: string; start?: number; count?: number }): Promise<{
              ok: boolean;
              value?: {
                kind: 'url';
                requested_url: string;
                current_url: string;
                url: string;
                title: string;
                text: string;
                start: number;
                end: number;
                total_chars: number;
              };
            }>;
          },
          scopeId: string,
          expectedUrl: string,
          options: { start?: number; count?: number }
        ): Promise<unknown>;
      };
    const urlOnePage = {
      kind: 'url' as const,
      requested_url: 'https://one.test/',
      current_url: 'https://one.test/',
      url: 'https://one.test/',
      title: 'One',
      text: 'wrong page',
      start: 0,
      end: 10,
      total_chars: 10,
    };
    const api = {
      read: vi.fn(async () => ({ ok: true, value: urlOnePage })),
    };

    await expect(
      readMatchingBrowserPreview(api, 'oria-core-preview:background', 'https://two.test', {})
    ).resolves.toBeNull();
  });

  it('allows a redirect when the committed request matches and page/current identities agree', async () => {
    const { readMatchingBrowserPreview } =
      (await import('../../src/modules/oria-shell/hooks/useOriaCoreDesktopSurface')) as unknown as {
        readMatchingBrowserPreview(
          api: {
            read(input: { scopeId: string }): Promise<{ ok: boolean; value?: unknown }>;
          },
          scopeId: string,
          expectedUrl: string,
          options: object
        ): Promise<unknown>;
      };
    const page = {
      kind: 'url' as const,
      requested_url: 'https://two.test/',
      current_url: 'https://three.test/canonical',
      url: 'https://three.test/canonical',
      title: 'Two',
      text: 'selected page',
      start: 0,
      end: 13,
      total_chars: 13,
    };
    const api = {
      read: vi.fn(async () => ({ ok: true, value: page })),
    };

    await expect(
      readMatchingBrowserPreview(api, 'oria-core-preview:background', 'https://two.test', {})
    ).resolves.toEqual(page);
  });

  it('rejects a preview read when page and read-time current identities disagree', async () => {
    const { readMatchingBrowserPreview } =
      await import('../../src/modules/oria-shell/hooks/useOriaCoreDesktopSurface');
    const page = {
      kind: 'url' as const,
      requested_url: 'https://two.test/',
      current_url: 'https://three.test/after-navigation',
      url: 'https://three.test/before-navigation',
      title: 'Changing',
      text: 'stale page',
      start: 0,
      end: 10,
      total_chars: 10,
    };

    await expect(
      readMatchingBrowserPreview(
        { read: vi.fn(async () => ({ ok: true, value: page })) },
        'oria-core-preview:background',
        'https://two.test',
        {}
      )
    ).resolves.toBeNull();
  });

  it('keeps Files usable and shows file-open surface errors in Files and Preview', async () => {
    installWindow();
    const { OriaCoreDesktopWorkspace } =
      await import('../../src/modules/oria-shell/components/OriaCoreDesktopWorkspace');
    const baseProps = {
      sessionId: 's1',
      cwd: '/workspace',
      language: 'en' as const,
      width: 420,
      minWidth: 240,
      maxWidth: 720,
      closeThreshold: 216,
      workspaceReady: true,
      onWidthChange: vi.fn(),
      onRequestClose: vi.fn(),
      onActivateTab: vi.fn(),
      onCloseTab: vi.fn(),
      onSelectTerminal: vi.fn(),
      onCloseTerminal: vi.fn(),
      onOpenPreview: vi.fn(async () => undefined),
    };
    const files = renderToStaticMarkup(
      <OriaCoreDesktopWorkspace
        {...baseProps}
        tabs={[workspaceTab('files', 'files')]}
        activeTabId="files"
        state={{
          activeView: 'files',
          previewTabs: [],
          activePreviewId: null,
          agentTerminals: [],
          activeTerminalId: null,
        }}
        bindingError="binding failed"
        surfaceError="preview failed"
      />
    );
    const preview = renderToStaticMarkup(
      <OriaCoreDesktopWorkspace
        {...baseProps}
        tabs={[workspaceTab('preview', 'preview')]}
        activeTabId="preview"
        state={{
          activeView: 'preview',
          previewTabs: [],
          activePreviewId: null,
          agentTerminals: [],
          activeTerminalId: null,
        }}
        surfaceError="preview failed"
      />
    );

    // Files renders its own content before the workspace gate; binding error is not visible.
    expect(files).not.toContain('binding failed');
    expect(files).toContain('preview failed');
    expect(files).toContain('role="alert"');
    expect(preview).toContain('preview failed');
  });

  it('exposes only the active preview identity and tab count for acceptance observation', async () => {
    installWindow();
    const { OriaCoreDesktopWorkspace } =
      await import('../../src/modules/oria-shell/components/OriaCoreDesktopWorkspace');
    const markup = renderToStaticMarkup(
      <OriaCoreDesktopWorkspace
        sessionId="s1"
        cwd="/workspace"
        language="en"
        state={{
          activeView: 'preview',
          previewTabs: [
            {
              id: 'file:/workspace/fixture-agent-preview.md',
              label: 'Agent markdown',
              target: {
                kind: 'file',
                source: './fixture-agent-preview.md',
                label: 'Agent markdown',
                path: '/workspace/fixture-agent-preview.md',
                previewKind: 'text',
                language: 'markdown',
                content: '# Agent markdown',
                byteSize: 16,
                truncated: false,
              },
            },
          ],
          activePreviewId: 'file:/workspace/fixture-agent-preview.md',
          agentTerminals: [],
          activeTerminalId: null,
        }}
        tabs={[workspaceTab('file:/workspace/fixture-agent-preview.md', 'preview')]}
        activeTabId="file:/workspace/fixture-agent-preview.md"
        width={420}
        minWidth={240}
        maxWidth={720}
        closeThreshold={216}
        onWidthChange={vi.fn()}
        onRequestClose={vi.fn()}
        onActivateTab={vi.fn()}
        onCloseTab={vi.fn()}
        onSelectTerminal={vi.fn()}
        onCloseTerminal={vi.fn()}
        onOpenPreview={vi.fn(async () => undefined)}
      />
    );

    expect(markup).toContain('data-oria-core-preview-tab-count="1"');
    expect(markup).toContain(
      'data-oria-core-active-preview-id="file:/workspace/fixture-agent-preview.md"'
    );
  });

  it('provides preview-error state cleanup and BrowserView open result handling', async () => {
    const module =
      (await import('../../src/modules/oria-shell/hooks/useOriaCoreDesktopSurface')) as unknown as Record<
        string,
        unknown
      >;
    const workspaceModule =
      (await import('../../src/modules/oria-shell/components/OriaCoreDesktopWorkspace')) as unknown as Record<
        string,
        unknown
      >;

    expect(module.reduceOriaCoreSurfaceErrors).toBeTypeOf('function');
    expect(workspaceModule.openOriaCoreUrlPreview).toBeTypeOf('function');
  });

  it('keeps observer bounds hidden while the current preview load is pending or failed', async () => {
    const { OriaCorePreviewBoundsGate } =
      await import('../../src/modules/oria-shell/components/OriaCoreDesktopWorkspace');
    const hide = vi.fn();
    const show = vi.fn();
    const gate = new OriaCorePreviewBoundsGate(hide, show);

    gate.setVisible(true);
    const first = gate.beginOpen();
    gate.reportBounds();
    expect(show).not.toHaveBeenCalled();

    gate.markReady(first);
    expect(show).toHaveBeenCalledOnce();
    const second = gate.beginOpen();
    gate.fail(second);
    gate.reportBounds();
    expect(show).toHaveBeenCalledOnce();
    expect(hide).toHaveBeenCalled();
  });

  it('never lets a collapsed preview observer expose the native view again', async () => {
    const { OriaCorePreviewBoundsGate } =
      await import('../../src/modules/oria-shell/components/OriaCoreDesktopWorkspace');
    const hide = vi.fn();
    const show = vi.fn();
    const gate = new OriaCorePreviewBoundsGate(hide, show);
    gate.setVisible(true);
    const generation = gate.beginOpen();
    gate.markReady(generation);
    expect(show).toHaveBeenCalledOnce();

    gate.setVisible(false);
    gate.reportBounds();
    expect(show).toHaveBeenCalledOnce();
    expect(hide).toHaveBeenCalledTimes(2);
  });

  it('clears an owning preview error on a new intent and on a successful preview.open', async () => {
    const { reduceOriaCoreSurfaceErrors } =
      (await import('../../src/modules/oria-shell/hooks/useOriaCoreDesktopSurface')) as unknown as {
        reduceOriaCoreSurfaceErrors(
          state: Readonly<Record<string, string>>,
          action:
            | { type: 'report'; sessionId: string; message: string }
            | { type: 'preview.intent' | 'preview.open'; sessionId: string }
        ): Readonly<Record<string, string>>;
      };
    const failed = reduceOriaCoreSurfaceErrors(
      { other: 'keep me' },
      { type: 'report', sessionId: 's1', message: 'preview failed' }
    );

    expect(failed).toEqual({ other: 'keep me', s1: 'preview failed' });
    expect(
      reduceOriaCoreSurfaceErrors(failed, { type: 'preview.intent', sessionId: 's1' })
    ).toEqual({
      other: 'keep me',
    });
    expect(reduceOriaCoreSurfaceErrors(failed, { type: 'preview.open', sessionId: 's1' })).toEqual({
      other: 'keep me',
    });
  });

  it('reports BrowserView open failures without exposing bounds and clears them on success', async () => {
    const { openOriaCoreUrlPreview } =
      (await import('../../src/modules/oria-shell/components/OriaCoreDesktopWorkspace')) as unknown as {
        openOriaCoreUrlPreview(
          api: {
            open(input: { scopeId: string; url: string }): Promise<{ ok: boolean; error?: string }>;
          },
          scopeId: string,
          url: string,
          reportBounds: () => void,
          setError: (message: string | null) => void
        ): Promise<boolean>;
      };
    const reportBounds = vi.fn();
    const errors: Array<string | null> = [];
    const failureApi = {
      open: vi.fn(async () => ({ ok: false, error: 'navigation denied' })),
    };

    await expect(
      openOriaCoreUrlPreview(
        failureApi,
        'oria-core-preview:s1',
        'https://blocked.test',
        reportBounds,
        (message) => errors.push(message)
      )
    ).resolves.toBe(false);
    expect(errors).toEqual(['navigation denied']);
    expect(reportBounds).not.toHaveBeenCalled();

    const rejectedApi = { open: vi.fn(async () => Promise.reject(new Error('open crashed'))) };
    await expect(
      openOriaCoreUrlPreview(
        rejectedApi,
        'oria-core-preview:s1',
        'https://crashed.test',
        reportBounds,
        (message) => errors.push(message)
      )
    ).resolves.toBe(false);
    expect(errors.at(-1)).toBe('open crashed');

    const successApi = { open: vi.fn(async () => ({ ok: true })) };
    await expect(
      openOriaCoreUrlPreview(
        successApi,
        'oria-core-preview:s1',
        'https://allowed.test',
        reportBounds,
        (message) => errors.push(message)
      )
    ).resolves.toBe(true);
    expect(errors.at(-1)).toBeNull();
    expect(reportBounds).toHaveBeenCalledOnce();
  });
});
