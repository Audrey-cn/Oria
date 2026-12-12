import userEvent from '@testing-library/user-event';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TurnOutcomeIndex } from '../../src/entities/run';
import { OriaCoreProjectFileTree } from '../../src/modules/oria-shell/components/OriaCoreProjectFileTree';
import { oriaCoreInvalidationBus } from '../../src/modules/oria-shell/model/oriaCoreInvalidationBus';
import { OriaCoreWorkspaceMutationContext } from '../../src/modules/oria-shell/hooks/oriaCoreWorkspaceMutationContext';

type FileNode = { name: string; path: string; isDirectory: boolean };
const folder = (name: string, root = '/repo'): FileNode => ({
  name,
  path: `${root}/${name}`,
  isDirectory: true,
});
const file = (name: string, root = '/repo'): FileNode => ({
  name,
  path: `${root}/${name}`,
  isDirectory: false,
});
const readDirectory = vi.fn<(path: string, sessionId?: string) => Promise<FileNode[]>>();
const readChanges = vi.fn();
const openFilePath = vi.fn();
const activateSessionWorkspace = vi.fn();
const writeFile = vi.fn();
const createDirectory = vi.fn();
const renamePath = vi.fn();
const trashPath = vi.fn();
const writeClipboard = vi.fn();
const showItemInFolder = vi.fn();

const sessionOutputs: TurnOutcomeIndex = {
  all: [
    {
      id: 'turn-1',
      sessionId: 's1',
      status: 'complete',
      startedAt: new Date(0),
      updatedAt: new Date(1),
      outputs: [
        {
          id: 'out-1',
          kind: 'file',
          value: '/repo/generated.txt',
          title: 'generated.txt',
          source: 'structured',
        },
      ],
    },
  ],
  byRunId: {},
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function setup(overrides: Partial<React.ComponentProps<typeof OriaCoreProjectFileTree>> = {}) {
  const onOpenFile = vi.fn(async () => undefined);
  const props = {
    cwd: '/repo',
    sessionId: 's1',
    language: 'en' as const,
    onOpenFile,
    ...overrides,
  };
  return { ...render(<OriaCoreProjectFileTree {...props} />), onOpenFile, props };
}

beforeEach(() => {
  oriaCoreInvalidationBus.resetForTests();
  readDirectory.mockReset().mockResolvedValue([]);
  readChanges.mockReset().mockResolvedValue({ rootPath: '/repo', changedFiles: [] });
  openFilePath.mockReset();
  activateSessionWorkspace.mockReset().mockResolvedValue({ ok: true, workspaceKind: 'project' });
  writeFile.mockReset().mockResolvedValue({ success: true });
  createDirectory.mockReset().mockResolvedValue({ success: true });
  renamePath.mockReset().mockResolvedValue({ success: true });
  trashPath.mockReset().mockResolvedValue({ success: true });
  writeClipboard.mockReset().mockResolvedValue({ ok: true });
  showItemInFolder.mockReset().mockResolvedValue({ ok: true });
  vi.stubGlobal('electronAPI', {
    filesystem: {
      readDirectory,
      activateSessionWorkspace,
      writeFile,
      createDirectory,
      renamePath,
      trashPath,
    },
    writeClipboard,
    showItemInFolder,
    oriaCore: { readWorkspaceChanges: readChanges },
    openFilePath,
  });
});

afterEach(() => {
  cleanup();
  oriaCoreInvalidationBus.resetForTests();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('Hermes project file tree', () => {
  it('loads only the session-scoped root initially and lazily caches expanded folders', async () => {
    readDirectory.mockImplementation(async (path) =>
      path === '/repo' ? [file('README.md'), folder('src')] : [file('App.tsx', '/repo/src')]
    );
    setup();
    expect(screen.getByRole('status').textContent).toBe('Loading files…');
    await screen.findByRole('treeitem', { name: 'src' });
    expect(readDirectory).toHaveBeenCalledExactlyOnceWith('/repo', 's1');
    expect(screen.queryByText('App.tsx')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'src' }));
    await screen.findByRole('treeitem', { name: 'App.tsx' });
    expect(readDirectory).toHaveBeenLastCalledWith('/repo/src', 's1');
    expect(screen.getByRole('treeitem', { name: 'src' }).getAttribute('aria-expanded')).toBe(
      'true'
    );
    fireEvent.click(screen.getByRole('button', { name: 'src' }));
    expect(screen.queryByText('App.tsx')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'src' }));
    expect(screen.getByText('App.tsx')).toBeTruthy();
    expect(readDirectory).toHaveBeenCalledTimes(2);
  });

  it('finds filenames in unopened nested folders, preserves their ancestry, and clears instantly', async () => {
    readDirectory.mockImplementation(
      async (path) =>
        ({
          '/repo': [folder('src'), file('README.md')],
          '/repo/src': [folder('deep', '/repo/src'), file('other.ts', '/repo/src')],
          '/repo/src/deep': [file('Needle.ts', '/repo/src/deep')],
        })[path] ?? []
    );
    setup();
    await screen.findByText('README.md');
    fireEvent.change(screen.getByRole('searchbox', { name: 'Filter filenames' }), {
      target: { value: 'NEEDLE' },
    });
    expect(screen.queryByText('README.md')).toBeNull();
    await screen.findByRole('treeitem', { name: 'Needle.ts' });
    expect(screen.getByRole('treeitem', { name: 'src' }).getAttribute('aria-expanded')).toBe(
      'true'
    );
    expect(screen.getByRole('treeitem', { name: 'deep' }).getAttribute('aria-expanded')).toBe(
      'true'
    );
    expect(screen.queryByText('other.ts')).toBeNull();
    expect(readDirectory).toHaveBeenCalledWith('/repo/src/deep', 's1');
    fireEvent.click(screen.getByRole('button', { name: 'Clear filter' }));
    expect(screen.getByText('README.md')).toBeTruthy();
    expect(screen.queryByText('Needle.ts')).toBeNull();
    expect(screen.getByRole('treeitem', { name: 'src' }).getAttribute('aria-expanded')).toBe(
      'false'
    );
  });

  it('stops recursive search after clearing the filter and ignores stale match results', async () => {
    const pendingFolder = deferred<FileNode[]>();
    readDirectory.mockImplementation(async (path) =>
      path === '/repo' ? [folder('src'), file('README.md')] : pendingFolder.promise
    );
    setup();
    await screen.findByText('README.md');
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'needle' } });
    await waitFor(() => expect(readDirectory).toHaveBeenCalledWith('/repo/src', 's1'));
    fireEvent.click(screen.getByRole('button', { name: 'Clear filter' }));
    await act(async () =>
      pendingFolder.resolve([folder('deeper', '/repo/src'), file('needle.ts', '/repo/src')])
    );
    expect(screen.getByText('README.md')).toBeTruthy();
    expect(screen.queryByText('needle.ts')).toBeNull();
    expect(screen.queryByText('Searching subfolders…')).toBeNull();
    expect(readDirectory).toHaveBeenCalledTimes(2);
  });

  it('discards old directory responses when the project/session changes', async () => {
    const oldRoot = deferred<FileNode[]>();
    readDirectory.mockImplementation(async (path) =>
      path === '/repo' ? oldRoot.promise : [file('new.txt', '/next')]
    );
    const { rerender, props } = setup();
    await waitFor(() => expect(readDirectory).toHaveBeenCalledWith('/repo', 's1'));
    rerender(<OriaCoreProjectFileTree {...props} cwd="/next" sessionId="s2" />);
    await screen.findByText('new.txt');
    await act(async () => oldRoot.resolve([file('old.txt')]));
    expect(screen.queryByText('old.txt')).toBeNull();
    expect(readDirectory).toHaveBeenCalledWith('/next', 's2');
  });

  it('waits for session binding, keeps Session files usable, then reads the root when ready', async () => {
    readDirectory.mockResolvedValue([file('bound.ts')]);
    const { rerender, props, container, onOpenFile } = setup({
      workspaceReady: false,
      turnOutcomeIndex: sessionOutputs,
    });
    expect(container.querySelector('[data-oria-core-workspace-binding]')).toBeTruthy();
    expect(screen.getByRole('status').textContent).toBe('Preparing project files…');
    expect(screen.queryByRole('tree')).toBeNull();
    expect(readDirectory).not.toHaveBeenCalled();
    expect(readChanges).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'generated.txt/repo/generated.txt' }));
    await waitFor(() => expect(onOpenFile).toHaveBeenCalledWith('/repo/generated.txt'));
    rerender(<OriaCoreProjectFileTree {...props} workspaceReady />);
    await screen.findByText('bound.ts');
    expect(readDirectory).toHaveBeenCalledExactlyOnceWith('/repo', 's1');
    expect(readChanges).toHaveBeenCalledExactlyOnceWith('s1');
  });

  it('does not cache a stale unbound result after readiness changes', async () => {
    const staleRead = deferred<FileNode[]>();
    readDirectory
      .mockReturnValueOnce(staleRead.promise)
      .mockResolvedValueOnce([file('authorized.ts')]);
    const { props, rerender } = setup();
    await waitFor(() => expect(readDirectory).toHaveBeenCalledTimes(1));
    rerender(<OriaCoreProjectFileTree {...props} workspaceReady={false} />);
    await act(async () => staleRead.resolve([]));
    expect(screen.queryByText('This folder is empty.')).toBeNull();
    rerender(<OriaCoreProjectFileTree {...props} workspaceReady />);
    await screen.findByText('authorized.ts');
    expect(readDirectory).toHaveBeenCalledTimes(2);
  });

  it('keeps session outputs accessible after a binding error and never scans a scratch cwd', async () => {
    const { props, rerender } = setup({
      cwd: '/scratch/session',
      workspaceAvailable: false,
      turnOutcomeIndex: sessionOutputs,
    });
    expect(screen.getByText('Select a project to browse files.')).toBeTruthy();
    expect(screen.queryByRole('tree')).toBeNull();
    expect(screen.getByText('generated.txt')).toBeTruthy();
    expect(readDirectory).not.toHaveBeenCalled();
    expect(readChanges).not.toHaveBeenCalled();
    rerender(
      <OriaCoreProjectFileTree
        {...props}
        cwd="/repo"
        workspaceAvailable
        workspaceReady={false}
        bindingError="Session owner mismatch"
      />
    );
    expect(screen.getByRole('alert').textContent).toBe('Session owner mismatch');
    expect(screen.getByText('generated.txt')).toBeTruthy();
    expect(readDirectory).not.toHaveBeenCalled();
    expect(readChanges).not.toHaveBeenCalled();
  });

  it('opens project files through the internal preview callback and shows semantic Git change letters', async () => {
    readDirectory.mockResolvedValue([file('modified.ts'), file('clean.ts')]);
    readChanges.mockResolvedValue({
      rootPath: '/repo',
      changedFiles: [{ path: 'modified.ts', kind: 'modified' }],
    });
    const { onOpenFile } = setup();
    const modified = await screen.findByRole('treeitem', { name: 'modified.ts' });
    expect(within(modified).getByLabelText('Changed in Git').textContent).toBe('M');
    expect(
      within(screen.getByRole('treeitem', { name: 'clean.ts' })).queryByLabelText('Changed in Git')
    ).toBeNull();
    fireEvent.click(within(modified).getByRole('button'));
    await waitFor(() => expect(onOpenFile).toHaveBeenCalledExactlyOnceWith('/repo/modified.ts'));
    expect(openFilePath).not.toHaveBeenCalled();
    expect(readChanges).toHaveBeenCalledWith('s1');
  });

  it('collapses Session files and sends both single and double file clicks to internal preview', async () => {
    const { onOpenFile } = setup({ turnOutcomeIndex: sessionOutputs });
    await screen.findByText('This folder is empty.');
    const group = screen.getByRole('button', { name: 'Session files (1)' });
    expect(group.getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(group);
    expect(group.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByText('generated.txt')).toBeNull();
    fireEvent.click(group);
    const output = screen.getByRole('button', { name: 'generated.txt/repo/generated.txt' });
    fireEvent.click(output);
    await waitFor(() => expect(onOpenFile).toHaveBeenCalledTimes(1));
    expect(onOpenFile).toHaveBeenLastCalledWith('/repo/generated.txt');
    await userEvent.dblClick(output);
    await waitFor(() => expect(onOpenFile).toHaveBeenCalledTimes(2));
    expect(openFilePath).not.toHaveBeenCalled();
  });

  it('reports rejected directory reads and retries without affecting session outputs', async () => {
    readDirectory
      .mockRejectedValueOnce(new Error('Permission denied'))
      .mockResolvedValueOnce([file('restored.ts')]);
    setup({ turnOutcomeIndex: sessionOutputs });
    expect(await screen.findByRole('alert')).toHaveProperty(
      'textContent',
      'Unable to read folder.'
    );
    expect(screen.getByText('generated.txt')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await screen.findByText('restored.ts');
    expect(readDirectory).toHaveBeenCalledTimes(2);
  });

  it('reports an internal preview error without trying an external application', async () => {
    readDirectory.mockResolvedValue([file('broken.ts')]);
    setup({
      onOpenFile: vi.fn(async () => {
        throw new Error('File is missing');
      }),
    });
    fireEvent.click(await screen.findByRole('button', { name: 'broken.ts' }));
    expect((await screen.findByRole('alert')).textContent).toBe('File is missing');
    expect(openFilePath).not.toHaveBeenCalled();
  });

  it('shows an empty folder and does not read the filesystem without a project root', async () => {
    const { rerender, props } = setup();
    await screen.findByText('This folder is empty.');
    rerender(<OriaCoreProjectFileTree {...props} cwd={null} />);
    expect(screen.getByText('Select a project to browse files.')).toBeTruthy();
    expect(readDirectory).toHaveBeenCalledTimes(1);
  });

  it('caps recursive filtering and explains incomplete search results', async () => {
    readDirectory.mockImplementation(async (path) =>
      path === '/repo' ? Array.from({ length: 205 }, (_, i) => folder(`dir-${i}`)) : []
    );
    setup();
    await screen.findByRole('treeitem', { name: 'dir-0' });
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'missing' } });
    await screen.findByText(
      'Search limit reached. Expand folders to keep browsing, or narrow the filter.'
    );
    expect(readDirectory).toHaveBeenCalledTimes(200);
    expect(screen.getByText('No matching files.')).toBeTruthy();
  });

  it('supports keyboard traversal and expanding/collapsing matching folders', async () => {
    readDirectory.mockImplementation(async (path) =>
      path === '/repo' ? [folder('src'), file('README.md')] : [file('App.tsx', '/repo/src')]
    );
    setup();
    const source = await screen.findByRole('button', { name: 'src' });
    source.focus();
    fireEvent.keyDown(source, { key: 'ArrowRight' });
    const app = await screen.findByRole('button', { name: 'App.tsx' });
    fireEvent.keyDown(source, { key: 'ArrowRight' });
    expect(document.activeElement).toBe(app);
    fireEvent.keyDown(app, { key: 'ArrowLeft' });
    expect(document.activeElement).toBe(source);
    fireEvent.keyDown(source, { key: 'ArrowLeft' });
    expect(screen.queryByText('App.tsx')).toBeNull();
    fireEvent.keyDown(source, { key: 'End' });
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'README.md' }));
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'App' } });
    await screen.findByText('App.tsx');
    fireEvent.click(screen.getByRole('button', { name: 'src' }));
    expect(screen.queryByText('App.tsx')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'src' }));
    expect(screen.getByText('App.tsx')).toBeTruthy();
  });

  it('routes both Files tab sections through DesktopWorkspace onOpenPreview', async () => {
    const { OriaCoreDesktopWorkspace } =
      await import('../../src/modules/oria-shell/components/OriaCoreDesktopWorkspace');
    readDirectory.mockResolvedValue([file('source.ts')]);
    const onOpenPreview = vi.fn(async () => undefined);
    render(
      <OriaCoreDesktopWorkspace
        sessionId="s1"
        cwd="/repo"
        language="en"
        isFullWidth={false}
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
            pinned: false,
            createdAt: 0,
            updatedAt: 0,
          },
        ]}
        activeTabId="files"
        width={420}
        minWidth={240}
        maxWidth={720}
        closeThreshold={216}
        stripPlacement="header"
        turnOutcomeIndex={sessionOutputs}
        onWidthChange={vi.fn()}
        onRequestClose={vi.fn()}
        onActivateTab={vi.fn()}
        onCloseTab={vi.fn()}
        onSelectTerminal={vi.fn()}
        onCloseTerminal={vi.fn()}
        onOpenPreview={onOpenPreview}
      />
    );
    fireEvent.click(await screen.findByRole('button', { name: 'source.ts' }));
    await waitFor(() => expect(onOpenPreview).toHaveBeenCalledWith('/repo/source.ts'));
    fireEvent.click(screen.getByRole('button', { name: 'generated.txt/repo/generated.txt' }));
    await waitFor(() => expect(onOpenPreview).toHaveBeenCalledWith('/repo/generated.txt'));
    expect(openFilePath).not.toHaveBeenCalled();
  });

  it.each([
    [
      'en',
      [
        'New File',
        'New Folder',
        'Rename',
        'Move to Trash',
        'Copy Path',
        'Copy Relative Path',
        'Reveal in Finder',
        'Open in Terminal',
      ],
    ],
    [
      'zh',
      [
        '新建文件',
        '新建文件夹',
        '重命名',
        '移入废纸篓',
        '复制路径',
        '复制相对路径',
        '在 Finder 中显示',
        '在终端打开',
      ],
    ],
  ] as const)('offers the full %s context menu for files and folders', async (language, labels) => {
    readDirectory.mockResolvedValue([folder('src'), file('README.md')]);
    setup({ language, onOpenTerminal: vi.fn() });
    for (const name of ['README.md', 'src']) {
      fireEvent.contextMenu(await screen.findByRole('button', { name }), {
        clientX: 40,
        clientY: 50,
      });
      const menu = screen.getByRole('menu');
      for (const label of labels)
        expect(
          within(menu).getByRole('menuitem', { name: new RegExp(`^${label}(?:\\s*F2)?$`) })
        ).toBeTruthy();
      expect(within(menu).getByText('F2')).toBeTruthy();
      fireEvent.keyDown(menu, { key: 'Escape' });
      await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    }
  });

  it('creates a new file beside a selected file after authorizing its session workspace', async () => {
    const invalidated = vi.fn();
    oriaCoreInvalidationBus.subscribe(['workspace'], invalidated);
    const nodes = [file('README.md')];
    readDirectory.mockImplementation(async () => [...nodes]);
    writeFile.mockImplementation(async (path: string) => {
      nodes.push({ name: 'notes.ts', path, isDirectory: false });
      return { success: true };
    });
    const { onOpenFile } = setup();
    fireEvent.contextMenu(await screen.findByRole('button', { name: 'README.md' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'New File' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Name' }), {
      target: { value: 'notes.ts' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    await screen.findByRole('treeitem', { name: 'notes.ts' });
    expect(activateSessionWorkspace).toHaveBeenCalledWith('s1');
    expect(writeFile).toHaveBeenCalledExactlyOnceWith('/repo/notes.ts', '', 's1', {
      createOnly: true,
    });
    expect(activateSessionWorkspace.mock.invocationCallOrder[0]).toBeLessThan(
      writeFile.mock.invocationCallOrder[0]
    );
    expect(onOpenFile).toHaveBeenCalledWith('/repo/notes.ts');
    await waitFor(() => expect(invalidated).toHaveBeenCalledTimes(1));
  });

  it('creates a new folder inside the selected folder and refreshes its contents', async () => {
    const invalidated = vi.fn();
    oriaCoreInvalidationBus.subscribe(['workspace'], invalidated);
    let created = false;
    readDirectory.mockImplementation(async (path) =>
      path === '/repo' ? [folder('src')] : created ? [folder('nested', '/repo/src')] : []
    );
    createDirectory.mockImplementation(async () => {
      created = true;
      return { success: true };
    });
    setup();
    fireEvent.contextMenu(await screen.findByRole('button', { name: 'src' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'New Folder' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Name' }), {
      target: { value: 'nested' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    await screen.findByRole('treeitem', { name: 'nested' });
    expect(createDirectory).toHaveBeenCalledExactlyOnceWith('/repo/src/nested');
    await waitFor(() => expect(invalidated).toHaveBeenCalledTimes(1));
  });

  it('renames with F2 and moves the renamed path to the trash', async () => {
    const invalidated = vi.fn();
    oriaCoreInvalidationBus.subscribe(['workspace'], invalidated);
    let nodes = [file('old.ts')];
    readDirectory.mockImplementation(async () => [...nodes]);
    renamePath.mockImplementation(async () => {
      nodes = [file('new.ts')];
      return { success: true, path: '/repo/new.ts' };
    });
    trashPath.mockImplementation(async () => {
      nodes = [];
      return { success: true };
    });
    setup();
    fireEvent.keyDown(await screen.findByRole('button', { name: 'old.ts' }), { key: 'F2' });
    expect(screen.getByRole('textbox', { name: 'Name' })).toHaveProperty('value', 'old.ts');
    fireEvent.change(screen.getByRole('textbox', { name: 'Name' }), {
      target: { value: 'new.ts' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Rename' }));
    const renamed = await screen.findByRole('button', { name: 'new.ts' });
    expect(renamePath).toHaveBeenCalledExactlyOnceWith('/repo/old.ts', 'new.ts');
    await waitFor(() => expect(invalidated).toHaveBeenCalledTimes(1));
    fireEvent.contextMenu(renamed);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Move to Trash' }));
    await screen.findByText('This folder is empty.');
    expect(trashPath).toHaveBeenCalledExactlyOnceWith('/repo/new.ts');
    await waitFor(() => expect(invalidated).toHaveBeenCalledTimes(2));
  });

  it('prevents invalid or colliding names and preserves a rejected mutation for retry', async () => {
    readDirectory.mockResolvedValue([file('README.md')]);
    setup();
    fireEvent.contextMenu(await screen.findByRole('button', { name: 'README.md' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'New File' }));
    const input = screen.getByRole('textbox', { name: 'Name' });
    for (const value of ['../escape.ts', 'README.md']) {
      fireEvent.change(input, { target: { value } });
      fireEvent.click(screen.getByRole('button', { name: 'Create' }));
      await screen.findByRole('alert');
      expect(writeFile).not.toHaveBeenCalled();
    }
    activateSessionWorkspace.mockResolvedValueOnce({ ok: false, error: 'Workspace access denied' });
    fireEvent.change(input, { target: { value: 'notes.ts' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    expect((await screen.findByRole('alert')).textContent).toBe('Workspace access denied');
    expect(input).toHaveProperty('value', 'notes.ts');
    expect(writeFile).not.toHaveBeenCalled();
    writeFile.mockResolvedValueOnce({ success: false, error: 'Disk full' });
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    expect((await screen.findByRole('alert')).textContent).toBe('Disk full');
    expect(screen.getByRole('dialog')).toBeTruthy();
  });

  it('copies absolute and relative paths, reveals the file, and opens its parent terminal', async () => {
    readDirectory.mockImplementation(async (path) =>
      path === '/repo' ? [folder('src')] : [file('App.tsx', '/repo/src')]
    );
    const onOpenTerminal = vi.fn();
    setup({ onOpenTerminal });
    fireEvent.click(await screen.findByRole('button', { name: 'src' }));
    const app = await screen.findByRole('button', { name: 'App.tsx' });
    for (const label of [
      'Copy Path',
      'Copy Relative Path',
      'Reveal in Finder',
      'Open in Terminal',
    ]) {
      fireEvent.contextMenu(app);
      fireEvent.click(screen.getByRole('menuitem', { name: label }));
      await act(async () => undefined);
    }
    expect(writeClipboard.mock.calls.map(([path]) => path)).toEqual([
      '/repo/src/App.tsx',
      'src/App.tsx',
    ]);
    expect(showItemInFolder).toHaveBeenCalledExactlyOnceWith('/repo/src/App.tsx', 's1');
    expect(onOpenTerminal).toHaveBeenCalledExactlyOnceWith('/repo/src');
    fireEvent.contextMenu(screen.getByRole('button', { name: 'src' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Open in Terminal' }));
    await waitFor(() => expect(onOpenTerminal).toHaveBeenLastCalledWith('/repo/src'));
  });

  it('invalidates expanded-directory caches and Git badges on Refresh, then collapses all folders', async () => {
    let refreshed = false;
    readDirectory.mockImplementation(async (path) =>
      path === '/repo' ? [folder('src')] : [file(refreshed ? 'after.ts' : 'before.ts', '/repo/src')]
    );
    readChanges.mockImplementation(async () => ({
      rootPath: '/repo',
      changedFiles: refreshed ? [{ path: 'src/after.ts', kind: 'added' }] : [],
    }));
    setup();
    fireEvent.click(await screen.findByRole('button', { name: 'src' }));
    await screen.findByText('before.ts');
    refreshed = true;
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    const after = await screen.findByRole('treeitem', { name: 'after.ts' });
    await waitFor(() =>
      expect(within(after).getByLabelText('Changed in Git').textContent).toBe('A')
    );
    expect(readChanges).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByRole('button', { name: 'Collapse All' }));
    expect(screen.queryByText('after.ts')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'src' }));
    await screen.findByText('after.ts');
    expect(readDirectory.mock.calls.filter(([path]) => path === '/repo/src')).toHaveLength(2);
  });

  it('silently refreshes expanded folders and Git badges on workspace invalidation', async () => {
    const nextRoot = deferred<FileNode[]>();
    const nextFolder = deferred<FileNode[]>();
    const nextChanges = deferred<unknown>();
    readDirectory.mockImplementation(async (path) =>
      path === '/repo' ? [folder('src')] : [file('before.ts', '/repo/src')]
    );
    readChanges.mockResolvedValue({
      rootPath: '/repo',
      changedFiles: [{ path: 'src/before.ts', kind: 'modified' }],
    });
    setup();
    fireEvent.click(await screen.findByRole('button', { name: 'src' }));
    const before = await screen.findByRole('treeitem', { name: 'before.ts' });
    expect(within(before).getByLabelText('Changed in Git').textContent).toBe('M');
    readDirectory.mockImplementation((path) =>
      path === '/repo' ? nextRoot.promise : nextFolder.promise
    );
    readChanges.mockReturnValue(nextChanges.promise);
    vi.useFakeTimers();
    await act(async () => {
      oriaCoreInvalidationBus.emit(['workspace']);
      await vi.advanceTimersByTimeAsync(200);
    });
    expect(readDirectory).toHaveBeenCalledTimes(4);
    expect(screen.getByRole('treeitem', { name: 'src' }).getAttribute('aria-expanded')).toBe(
      'true'
    );
    expect(screen.getByRole('treeitem', { name: 'before.ts' })).toBe(before);
    expect(within(before).getByLabelText('Changed in Git').textContent).toBe('M');
    await act(async () => {
      nextRoot.resolve([folder('src')]);
      nextFolder.resolve([file('after.ts', '/repo/src')]);
      nextChanges.resolve({
        rootPath: '/repo',
        changedFiles: [{ path: 'src/after.ts', kind: 'added' }],
      });
    });
    const after = screen.getByRole('treeitem', { name: 'after.ts' });
    expect(within(after).getByLabelText('Changed in Git').textContent).toBe('A');
    expect(screen.queryByText('before.ts')).toBeNull();
    expect(screen.getByRole('treeitem', { name: 'src' }).getAttribute('aria-expanded')).toBe(
      'true'
    );
  });

  it('refreshes cached nested search results after workspace invalidation', async () => {
    let refreshed = false;
    readDirectory.mockImplementation(async (path) =>
      path === '/repo'
        ? [folder('src')]
        : [file(refreshed ? 'after-needle.ts' : 'before-needle.ts', '/repo/src')]
    );
    setup();
    await screen.findByRole('treeitem', { name: 'src' });
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'needle' } });
    await screen.findByRole('treeitem', { name: 'before-needle.ts' });
    refreshed = true;
    vi.useFakeTimers();
    await act(async () => {
      oriaCoreInvalidationBus.emit(['workspace']);
      await vi.advanceTimersByTimeAsync(200);
    });
    expect(screen.getByRole('treeitem', { name: 'after-needle.ts' })).toBeTruthy();
    expect(screen.queryByRole('treeitem', { name: 'before-needle.ts' })).toBeNull();
  });

  it.each(['prop', 'context'] as const)(
    'uses the %s mutation version without a duplicate bus refresh',
    async (source) => {
      readDirectory.mockResolvedValue([file('before.ts')]);
      const onOpenFile = vi.fn();
      const tree = (version: number) => (
        <OriaCoreWorkspaceMutationContext.Provider value={source === 'context' ? version : null}>
          <OriaCoreProjectFileTree
            cwd="/repo"
            sessionId="s1"
            language="en"
            onOpenFile={onOpenFile}
            workspaceMutationVersion={source === 'prop' ? version : undefined}
          />
        </OriaCoreWorkspaceMutationContext.Provider>
      );
      const { rerender } = render(tree(0));
      await screen.findByRole('treeitem', { name: 'before.ts' });
      readDirectory.mockResolvedValue([file('after.ts')]);
      vi.useFakeTimers();
      await act(async () => {
        oriaCoreInvalidationBus.emit(['workspace']);
        await vi.advanceTimersByTimeAsync(200);
      });
      expect(readDirectory).toHaveBeenCalledTimes(1);
      await act(async () => rerender(tree(1)));
      expect(screen.getByRole('treeitem', { name: 'after.ts' })).toBeTruthy();
      expect(readDirectory).toHaveBeenCalledTimes(2);
      expect(readChanges).toHaveBeenCalledTimes(2);
    }
  );

  it('ignores reads started before a manual Refresh', async () => {
    const stale = deferred<FileNode[]>();
    readDirectory.mockReturnValueOnce(stale.promise).mockResolvedValue([file('fresh.ts')]);
    setup();
    await waitFor(() => expect(readDirectory).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    await screen.findByText('fresh.ts');
    await act(async () => stale.resolve([file('stale.ts')]));
    expect(screen.queryByText('stale.ts')).toBeNull();
    expect(screen.getByText('fresh.ts')).toBeTruthy();
  });

  it('skips dependency and Git internals during recursive search while allowing manual expansion', async () => {
    readDirectory.mockImplementation(async (path) =>
      path === '/repo'
        ? [folder('node_modules'), folder('.git'), folder('src')]
        : [file('needle.ts', path)]
    );
    const { container } = setup();
    await screen.findByRole('button', { name: '.git' });
    expect(
      container.querySelector('[data-project-file="/repo/node_modules"] [data-project-file-row]')
        ?.className
    ).toContain('opacity-50');
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'needle' } });
    await screen.findByRole('treeitem', { name: 'needle.ts' });
    expect(readDirectory).not.toHaveBeenCalledWith('/repo/node_modules', 's1');
    expect(readDirectory).not.toHaveBeenCalledWith('/repo/.git', 's1');
    fireEvent.click(screen.getByRole('button', { name: 'Clear filter' }));
    fireEvent.click(screen.getByRole('button', { name: 'node_modules' }));
    await waitFor(() => expect(readDirectory).toHaveBeenCalledWith('/repo/node_modules', 's1'));
  });

  it('reveals the active file and renders extension-aware icons with M/A/D/U Git letters', async () => {
    readDirectory.mockImplementation(async (path) =>
      path === '/repo'
        ? [folder('src')]
        : [
            file('code.ts', '/repo/src'),
            file('new.json', '/repo/src'),
            file('gone.md', '/repo/src'),
            file('photo.png', '/repo/src'),
          ]
    );
    readChanges.mockResolvedValue({
      rootPath: '/repo',
      changedFiles: [
        { path: 'src/code.ts', kind: 'modified' },
        { path: 'src/new.json', kind: 'added' },
        { path: 'src/gone.md', kind: 'deleted' },
        { path: 'src/photo.png', kind: 'untracked' },
      ],
    });
    const { rerender, props } = setup({ activeFilePath: '/repo/src/code.ts' });
    const code = await screen.findByRole('treeitem', { name: 'code.ts' });
    expect(code.getAttribute('aria-selected')).toBe('true');
    for (const [name, letter, icon] of [
      ['code.ts', 'M', 'typescript'],
      ['new.json', 'A', 'json'],
      ['gone.md', 'D', 'markdown'],
      ['photo.png', 'U', 'image'],
    ]) {
      const row = screen.getByRole('treeitem', { name });
      expect(within(row).getByLabelText('Changed in Git').textContent).toBe(letter);
      expect(row.querySelector(`[data-file-type-icon="${icon}"]`)).toBeTruthy();
    }
    rerender(<OriaCoreProjectFileTree {...props} activeFilePath="/repo/src/new.json" />);
    expect(code.getAttribute('aria-selected')).toBe('false');
    expect(screen.getByRole('treeitem', { name: 'new.json' }).getAttribute('aria-selected')).toBe(
      'true'
    );
  });

  it('does not surface cached dependency contents in filename search', async () => {
    readDirectory.mockImplementation(async (path) =>
      path === '/repo' ? [folder('node_modules')] : [file('needle.ts', path)]
    );
    setup();
    fireEvent.click(await screen.findByRole('button', { name: 'node_modules' }));
    await screen.findByRole('treeitem', { name: 'needle.ts' });
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'needle' } });
    await screen.findByText('No matching files.');
    expect(screen.queryByRole('treeitem', { name: 'needle.ts' })).toBeNull();
    expect(readDirectory).toHaveBeenCalledTimes(2);
  });

  it.each(['missing', 'rejected'])(
    'clears stale Git badges when a refreshed Git result is %s',
    async (result) => {
      readDirectory.mockResolvedValue([file('code.ts')]);
      readChanges.mockResolvedValueOnce({
        rootPath: '/repo',
        changedFiles: [{ path: 'code.ts', kind: 'modified' }],
      });
      setup();
      const row = await screen.findByRole('treeitem', { name: 'code.ts' });
      expect(within(row).getByLabelText('Changed in Git').textContent).toBe('M');
      if (result === 'missing') readChanges.mockResolvedValueOnce(null);
      else readChanges.mockRejectedValueOnce(new Error('Git unavailable'));
      fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
      const refreshed = await screen.findByRole('treeitem', { name: 'code.ts' });
      await waitFor(() => expect(within(refreshed).queryByLabelText('Changed in Git')).toBeNull());
    }
  );

  it('reveals active Windows files regardless of path separator or directory casing', async () => {
    readDirectory.mockImplementation(async (path) =>
      path.replaceAll('\\', '/').toLowerCase() === 'c:/repo'
        ? [{ name: 'src', path: 'C:\\Repo\\src', isDirectory: true }]
        : [{ name: 'App.tsx', path: 'C:\\Repo\\src\\App.tsx', isDirectory: false }]
    );
    setup({ cwd: 'C:\\Repo', activeFilePath: 'c:/REPO/SRC/App.tsx' });
    const app = await screen.findByRole('treeitem', { name: 'App.tsx' });
    expect(app.getAttribute('aria-selected')).toBe('true');
    expect(screen.getByRole('treeitem', { name: 'src' }).getAttribute('aria-expanded')).toBe(
      'true'
    );
  });

  it('checks fresh siblings and prevents case-equivalent file creation from overwriting external files', async () => {
    readDirectory
      .mockResolvedValueOnce([file('anchor.ts')])
      .mockResolvedValue([file('anchor.ts'), file('README.md')]);
    setup();
    fireEvent.contextMenu(await screen.findByRole('button', { name: 'anchor.ts' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'New File' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Name' }), {
      target: { value: 'readme.MD' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    expect((await screen.findByRole('alert')).textContent).toBe(
      'An item with this name already exists.'
    );
    expect(writeFile).not.toHaveBeenCalled();
    expect(readDirectory).toHaveBeenCalledTimes(2);
  });
});
