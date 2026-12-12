import { renderToStaticMarkup } from 'react-dom/server';
import { act, create, type RenderedTree } from '../helpers/render-tree';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { FileExplorer } from '../../src/widgets/file-explorer/ui/FileExplorer';

// ConfirmDialog portals to document.body; inline it so the node test env can
// see the markup without a DOM.
vi.mock('react-dom', async () => {
  const actual = await vi.importActual<typeof import('react-dom')>('react-dom');
  const patched = { ...actual, createPortal: (node: unknown) => node as never };
  return { ...patched, default: patched };
});

const harness = vi.hoisted(() => ({
  language: 'en' as 'en' | 'zh',
  refreshWorkspace: vi.fn(),
  focusFile: vi.fn(),
  fileTree: [
    {
      name: 'src',
      path: '/workspace/src',
      isDirectory: true,
      isExpanded: true,
      children: [{ name: 'App.tsx', path: '/workspace/src/App.tsx', isDirectory: false }],
    },
    { name: 'README.md', path: '/workspace/README.md', isDirectory: false },
  ] as Array<{
    name: string;
    path: string;
    isDirectory: boolean;
    children?: Array<{ name: string; path: string; isDirectory: boolean }>;
    isExpanded?: boolean;
  }>,
  expandedPaths: new Set<string>(['/workspace/src']),
}));

vi.mock('../../src/shared/hooks/useFilesystem', () => ({
  useFilesystem: () => ({
    isAvailable: true,
    workspacePath: '/workspace',
    fileTree: harness.fileTree,
    isLoading: false,
    selectedFile: null,
    expandedPaths: harness.expandedPaths,
    selectWorkspace: vi.fn(),
    toggleExpand: vi.fn(),
    refreshWorkspace: harness.refreshWorkspace,
    readFile: vi.fn(),
    focusFile: harness.focusFile,
  }),
}));

vi.mock('../../src/stores/useAppStore', () => ({
  useAppStore: (selector: (state: unknown) => unknown) =>
    selector({ settings: { language: harness.language } }),
}));

beforeEach(() => {
  harness.language = 'en';
  harness.refreshWorkspace.mockReset();
  harness.focusFile.mockReset();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function stubBridge(overrides: { renamePath?: unknown; trashPath?: unknown } = {}) {
  const renamePath =
    overrides.renamePath ?? vi.fn(async () => ({ success: true, path: '/workspace/New.md' }));
  const trashPath = overrides.trashPath ?? vi.fn(async () => ({ success: true }));
  vi.stubGlobal('window', { electronAPI: { filesystem: { renamePath, trashPath } } });
  return { renamePath, trashPath };
}

function stubDialogDom() {
  vi.stubGlobal('document', {
    body: {},
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  });
  // Never invoke the callback: the dialog's initial-focus RAF would hit
  // test-renderer host instances that have no querySelectorAll.
  vi.stubGlobal('requestAnimationFrame', () => 1);
}

async function renderExplorer(props: { fileActions?: boolean } = {}): Promise<RenderedTree> {
  let renderer: RenderedTree | undefined;
  await act(async () => {
    renderer = create(<FileExplorer workspacePath="/workspace" {...props} />);
  });
  if (!renderer) throw new Error('renderer not created');
  return renderer;
}

function findElementsByDataAttr(renderer: RenderedTree, attr: string, value?: string) {
  return renderer.root.findAll((instance) => {
    const prop = instance.props[attr as keyof typeof instance.props];
    return value === undefined ? Boolean(prop) : prop === value;
  });
}

function actionCluster(renderer: RenderedTree, path: string) {
  return renderer.root.findByProps({ 'data-file-tree-actions': path });
}

const fakeEvent = () => ({ stopPropagation: vi.fn(), preventDefault: vi.fn() });

async function clickRenameFor(renderer: RenderedTree, path: string) {
  const rename = actionCluster(renderer, path).findByProps({ 'data-file-action': 'rename' });
  await act(async () => {
    rename.props.onClick(fakeEvent());
  });
}

function findRenameInput(renderer: RenderedTree) {
  const editing = renderer.root.findByProps({ 'data-file-tree-editing': 'true' });
  return editing.findByType('input');
}

async function sleepInAct(ms: number) {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
}

function dialogButtons(renderer: RenderedTree) {
  const dialog = renderer.root.findByProps({ role: 'alertdialog' });
  const buttons = dialog.findAllByType('button');
  const cancel = buttons.find((button) => button.children.includes('Cancel'));
  const confirm = buttons.find((button) => button.children.includes('Delete'));
  if (!cancel || !confirm) throw new Error('confirm dialog buttons not found');
  return { dialog, cancel, confirm };
}

describe('FileExplorer row actions gating', () => {
  it('renders no action affordances when the fileActions prop is off', () => {
    stubBridge();

    const html = renderToStaticMarkup(<FileExplorer workspacePath="/workspace" />);

    expect(html).toContain('data-file-tree-node="/workspace/README.md"');
    expect(html).not.toContain('data-file-tree-actions');
    expect(html).not.toContain('data-file-action=');
  });

  it('renders byte-identical markup when the bridge is missing, even with the prop on', () => {
    vi.stubGlobal('window', { electronAPI: {} });
    const withoutBridge = renderToStaticMarkup(
      <FileExplorer fileActions workspacePath="/workspace" />
    );

    vi.stubGlobal('window', { electronAPI: { filesystem: { renamePath: vi.fn() } } });
    const partialBridge = renderToStaticMarkup(
      <FileExplorer fileActions workspacePath="/workspace" />
    );

    vi.unstubAllGlobals();
    const propOff = renderToStaticMarkup(<FileExplorer workspacePath="/workspace" />);

    expect(withoutBridge).not.toContain('data-file-tree-actions');
    expect(partialBridge).not.toContain('data-file-tree-actions');
    expect(withoutBridge).toBe(propOff);
    expect(partialBridge).toBe(propOff);
  });

  it('shows hover rename/delete affordances on every row when enabled', async () => {
    stubBridge();
    const renderer = await renderExplorer({ fileActions: true });

    expect(actionCluster(renderer, '/workspace/README.md')).toBeTruthy();
    expect(actionCluster(renderer, '/workspace/src')).toBeTruthy();
    expect(actionCluster(renderer, '/workspace/src/App.tsx')).toBeTruthy();
    expect(findElementsByDataAttr(renderer, 'data-file-action', 'rename')).toHaveLength(3);
    expect(findElementsByDataAttr(renderer, 'data-file-action', 'delete')).toHaveLength(3);
  });
});

describe('FileExplorer inline rename', () => {
  it('commits on Enter: renamePath(path, newName) + tree refresh, then closes the editor', async () => {
    const { renamePath } = stubBridge();
    const renderer = await renderExplorer({ fileActions: true });

    await clickRenameFor(renderer, '/workspace/README.md');
    const input = findRenameInput(renderer);
    expect(input.props.value).toBe('README.md');

    await act(async () => {
      input.props.onChange({ target: { value: 'New.md' } });
    });
    await act(async () => {
      input.props.onKeyDown({ ...fakeEvent(), key: 'Enter' });
    });

    expect(renamePath).toHaveBeenCalledOnce();
    expect(renamePath).toHaveBeenCalledWith('/workspace/README.md', 'New.md');
    expect(harness.refreshWorkspace).toHaveBeenCalledOnce();
    expect(harness.focusFile).toHaveBeenCalledWith('/workspace/New.md');
    expect(findElementsByDataAttr(renderer, 'data-file-tree-editing')).toHaveLength(0);
  });

  it('cancels on Escape without calling the bridge', async () => {
    const { renamePath } = stubBridge();
    const renderer = await renderExplorer({ fileActions: true });

    await clickRenameFor(renderer, '/workspace/README.md');
    const input = findRenameInput(renderer);
    await act(async () => {
      input.props.onKeyDown({ ...fakeEvent(), key: 'Escape' });
    });

    expect(renamePath).not.toHaveBeenCalled();
    expect(findElementsByDataAttr(renderer, 'data-file-tree-editing')).toHaveLength(0);
  });

  it('writes nothing for an unchanged or empty name (cancel semantics)', async () => {
    const { renamePath } = stubBridge();
    const renderer = await renderExplorer({ fileActions: true });

    await clickRenameFor(renderer, '/workspace/README.md');
    let input = findRenameInput(renderer);
    await act(async () => {
      input.props.onKeyDown({ ...fakeEvent(), key: 'Enter' });
    });
    expect(renamePath).not.toHaveBeenCalled();
    expect(findElementsByDataAttr(renderer, 'data-file-tree-editing')).toHaveLength(0);

    await clickRenameFor(renderer, '/workspace/README.md');
    input = findRenameInput(renderer);
    await act(async () => {
      input.props.onChange({ target: { value: '   ' } });
    });
    await act(async () => {
      input.props.onBlur();
    });
    expect(renamePath).not.toHaveBeenCalled();
    expect(findElementsByDataAttr(renderer, 'data-file-tree-editing')).toHaveLength(0);
  });

  it('surfaces the error envelope and keeps the editor open for retry', async () => {
    const { renamePath } = stubBridge({
      renamePath: vi.fn(async () => ({ success: false, error: '"New.md" already exists' })),
    });
    const renderer = await renderExplorer({ fileActions: true });

    await clickRenameFor(renderer, '/workspace/README.md');
    const input = findRenameInput(renderer);
    await act(async () => {
      input.props.onChange({ target: { value: 'New.md' } });
    });
    await act(async () => {
      input.props.onKeyDown({ ...fakeEvent(), key: 'Enter' });
    });

    expect(renamePath).toHaveBeenCalledOnce();
    expect(findElementsByDataAttr(renderer, 'data-file-tree-editing')).toHaveLength(1);
    const alert = renderer.root.findByProps({ role: 'alert' });
    expect(
      alert.findAllByType('span').some((span) => span.children.includes('"New.md" already exists'))
    ).toBe(true);
  });
});

describe('FileExplorer delete via shared confirm dialog', () => {
  it('moves the item to the OS trash after confirmation, then refreshes', async () => {
    stubDialogDom();
    const { trashPath } = stubBridge();
    const renderer = await renderExplorer({ fileActions: true });

    const del = actionCluster(renderer, '/workspace/README.md').findByProps({
      'data-file-action': 'delete',
    });
    await act(async () => {
      del.props.onClick(fakeEvent());
    });

    const { dialog, confirm } = dialogButtons(renderer);
    expect(dialog.findByType('p').children.join('')).toContain('Delete "README.md"?');
    expect(dialog.findByType('p').children.join('')).toContain('Trash');

    await act(async () => {
      confirm.props.onClick();
    });
    await sleepInAct(200);

    expect(trashPath).toHaveBeenCalledOnce();
    expect(trashPath).toHaveBeenCalledWith('/workspace/README.md');
    expect(harness.refreshWorkspace).toHaveBeenCalledOnce();
    expect(findElementsByDataAttr(renderer, 'role', 'alertdialog')).toHaveLength(0);
  });

  it('cancelling the dialog never calls trashPath', async () => {
    stubDialogDom();
    const { trashPath } = stubBridge();
    const renderer = await renderExplorer({ fileActions: true });

    const del = actionCluster(renderer, '/workspace/README.md').findByProps({
      'data-file-action': 'delete',
    });
    await act(async () => {
      del.props.onClick(fakeEvent());
    });

    const { cancel } = dialogButtons(renderer);
    await act(async () => {
      cancel.props.onClick();
    });
    await sleepInAct(200);

    expect(trashPath).not.toHaveBeenCalled();
    expect(findElementsByDataAttr(renderer, 'role', 'alertdialog')).toHaveLength(0);
  });

  it('surfaces a trash error envelope after confirmation', async () => {
    stubDialogDom();
    const { trashPath } = stubBridge({
      trashPath: vi.fn(async () => ({ success: false, error: 'Invalid delete' })),
    });
    const renderer = await renderExplorer({ fileActions: true });

    const del = actionCluster(renderer, '/workspace/README.md').findByProps({
      'data-file-action': 'delete',
    });
    await act(async () => {
      del.props.onClick(fakeEvent());
    });

    const { confirm } = dialogButtons(renderer);
    await act(async () => {
      confirm.props.onClick();
    });
    await sleepInAct(200);

    expect(trashPath).toHaveBeenCalledOnce();
    expect(findElementsByDataAttr(renderer, 'role', 'alertdialog')).toHaveLength(0);
    const alert = renderer.root.findByProps({ role: 'alert' });
    expect(
      alert.findAllByType('span').some((span) => span.children.includes('Invalid delete'))
    ).toBe(true);
  });

  it('renders localized zh trash copy', async () => {
    stubDialogDom();
    harness.language = 'zh';
    stubBridge();
    const renderer = await renderExplorer({ fileActions: true });

    const del = actionCluster(renderer, '/workspace/README.md').findByProps({
      'data-file-action': 'delete',
    });
    await act(async () => {
      del.props.onClick(fakeEvent());
    });

    const dialog = renderer.root.findByProps({ role: 'alertdialog' });
    expect(dialog.findByType('p').children.join('')).toContain('废纸篓');
    const buttons = dialog.findAllByType('button');
    expect(buttons.some((button) => button.children.includes('删除'))).toBe(true);
    expect(buttons.some((button) => button.children.includes('取消'))).toBe(true);
  });
});
