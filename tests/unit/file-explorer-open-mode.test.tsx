import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const harness = vi.hoisted(() => ({
  onSelectFile: null as null | ((path: string) => Promise<void>),
  readFile: vi.fn(),
}));

vi.mock('../../src/shared/hooks/useFilesystem', () => ({
  useFilesystem: () => ({
    isAvailable: true,
    workspacePath: '/workspace',
    fileTree: [{ name: 'App.tsx', path: 'src/App.tsx', isDirectory: false }],
    isLoading: false,
    selectedFile: null,
    expandedPaths: new Set<string>(),
    selectWorkspace: vi.fn(),
    toggleExpand: vi.fn(),
    refreshWorkspace: vi.fn(),
    readFile: harness.readFile,
    focusFile: vi.fn(),
  }),
}));

vi.mock('../../src/stores/useAppStore', () => ({
  useAppStore: (selector: (state: unknown) => unknown) =>
    selector({ settings: { language: 'en' } }),
}));

vi.mock('../../src/widgets/file-explorer/ui/FileTree', () => ({
  FileTree: (props: { onSelectFile(path: string): Promise<void> }) => {
    harness.onSelectFile = props.onSelectFile;
    return null;
  },
}));

describe('FileExplorer open modes', () => {
  beforeEach(() => {
    harness.onSelectFile = null;
    harness.readFile.mockReset();
  });

  it('routes an opted-in Hermes tree click directly without the legacy filesystem read', async () => {
    const onFileOpen = vi.fn();
    const { FileExplorer } = await import('../../src/widgets/file-explorer/ui/FileExplorer');
    renderToStaticMarkup(
      <FileExplorer workspacePath="/workspace" directFileOpen onFileOpen={onFileOpen} />
    );

    await harness.onSelectFile?.('src/App.tsx');

    expect(harness.readFile).not.toHaveBeenCalled();
    expect(onFileOpen).toHaveBeenCalledOnce();
    expect(onFileOpen).toHaveBeenCalledWith('src/App.tsx');
  });

  it('keeps the legacy read-before-callback behavior as the default', async () => {
    harness.readFile.mockResolvedValue({ success: true, content: 'source' });
    const onFileOpen = vi.fn();
    const { FileExplorer } = await import('../../src/widgets/file-explorer/ui/FileExplorer');
    renderToStaticMarkup(<FileExplorer workspacePath="/workspace" onFileOpen={onFileOpen} />);

    await harness.onSelectFile?.('src/App.tsx');

    expect(harness.readFile).toHaveBeenCalledOnce();
    expect(onFileOpen).toHaveBeenCalledWith('src/App.tsx');
  });

  it('renders UX-4 turn-written artifacts panel instead of the legacy Files tree', async () => {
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
          {
            id: 'files',
            kind: 'files' as const,
            title: 'Files',
            source: 'manual',
            closable: true,
            createdAt: 0,
            updatedAt: 0,
          },
        ]}
        activeTabId="files"
        width={420}
        minWidth={240}
        maxWidth={720}
        closeThreshold={216}
        workspaceReady
        onWidthChange={vi.fn()}
        onRequestClose={vi.fn()}
        onActivateTab={vi.fn()}
        onCloseTab={vi.fn()}
        onSelectTerminal={vi.fn()}
        onCloseTerminal={vi.fn()}
        onOpenPreview={vi.fn(async () => undefined)}
      />
    );

    expect(markup).toContain('data-session-turn-artifacts');
    expect(harness.onSelectFile).toBeNull();
    expect(harness.readFile).not.toHaveBeenCalled();
  }, 60_000);
});
