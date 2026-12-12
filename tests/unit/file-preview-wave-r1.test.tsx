import '../helpers/codemirror-layout';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { EditorView } from '@codemirror/view';
import { FilePreview } from '../../src/modules/oria-shell/components/FilePreview';
import { EditorState } from '@codemirror/state';
import { syntaxTree } from '@codemirror/language';
import { highlightTree, tagHighlighter, tags } from '@lezer/highlight';
import { OriaCoreProjectFileTree } from '../../src/modules/oria-shell/components/OriaCoreProjectFileTree';
import { COMPOSER_DIAGNOSTIC_EVENT } from '../../src/shared/events/workbenchEvents';
import { streamLanguageForFile } from '../../src/widgets/detail-panel/ui/tabs/codeMirrorLanguages';

function renderTree(filesystem: Record<string, unknown> = {}) {
  const readDirectory = vi.fn(async () => [
    { path: '/repo/main.sh', name: 'main.sh', isDirectory: false },
  ]);
  const onOpenFile = vi.fn();
  vi.stubGlobal('electronAPI', { filesystem: { readDirectory, ...filesystem } });
  return {
    ...render(
      <OriaCoreProjectFileTree cwd="/repo" sessionId="s1" language="en" onOpenFile={onOpenFile} />
    ),
    readDirectory,
    onOpenFile,
  };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it('debounces content searches and opens the selected match at its line', async () => {
  const searchContent = vi.fn(async () => ({
    ok: true,
    matches: [
      { path: '/repo/main.sh', relativePath: 'main.sh', line: 7, column: 6, text: 'echo Needle' },
      { path: '/repo/main.sh', relativePath: 'main.sh', line: 12, column: 1, text: 'needle' },
    ],
    truncated: false,
  }));
  const { onOpenFile } = renderTree({ searchContent });
  await screen.findByRole('treeitem', { name: 'main.sh' });
  vi.useFakeTimers();
  fireEvent.click(screen.getByRole('button', { name: 'Content' }));
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'N' } });
  await act(async () => vi.advanceTimersByTimeAsync(250));
  expect(searchContent).not.toHaveBeenCalled();
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'Needle' } });
  await act(async () => vi.advanceTimersByTimeAsync(249));
  expect(searchContent).not.toHaveBeenCalled();
  await act(async () => vi.advanceTimersByTimeAsync(1));
  expect(searchContent).toHaveBeenCalledExactlyOnceWith('/repo', 'Needle', {
    limit: 100,
    sessionId: 's1',
  });
  const group = screen.getByRole('group', { name: 'main.sh' });
  expect(group.querySelector('mark')?.textContent).toBe('Needle');
  fireEvent.click(within(group).getByRole('button', { name: /7.*echo Needle/ }));
  await act(async () => {});
  expect(onOpenFile).toHaveBeenCalledExactlyOnceWith('/repo/main.sh#L7');
});

it.each(['New File', 'New Folder'])('starts the root %s flow from the header', async (label) => {
  renderTree({
    activateSessionWorkspace: vi.fn(),
    writeFile: vi.fn(),
    createDirectory: vi.fn(),
  });
  await screen.findByRole('treeitem', { name: 'main.sh' });
  fireEvent.click(screen.getByRole('button', { name: label }));
  expect(screen.getByRole('dialog').textContent).toContain(label);
});

it.each(['row action', 'context menu'])(
  'inserts a composer reference from the %s',
  async (source) => {
    renderTree();
    const receive = vi.fn();
    window.addEventListener(COMPOSER_DIAGNOSTIC_EVENT, receive, { once: true });
    try {
      await screen.findByRole('treeitem', { name: 'main.sh' });
      if (source === 'context menu') {
        fireEvent.contextMenu(screen.getByRole('button', { name: 'main.sh' }));
        fireEvent.click(screen.getByRole('menuitem', { name: 'Reference in Chat' }));
      } else {
        fireEvent.click(screen.getByRole('button', { name: 'Reference in Chat' }));
      }
      expect(receive.mock.calls[0]?.[0].detail).toEqual({
        sessionId: 's1',
        summary: '@file:main.sh',
      });
    } finally {
      window.removeEventListener(COMPOSER_DIAGNOSTIC_EVENT, receive);
    }
  }
);

it('refreshes on its workspace events and releases the subscription', async () => {
  type Change = { watchId: string; rootPath: string; paths: string[] };
  let emit!: (event: Change) => void;
  const watchWorkspace = vi.fn(async () => ({ ok: true, watchId: 'watch-s1' }));
  const unwatchWorkspace = vi.fn(async () => ({ ok: true }));
  const unsubscribe = vi.fn();
  const onWorkspaceFsChanged = vi.fn((listener: typeof emit) => {
    emit = listener;
    return unsubscribe;
  });
  const { readDirectory, unmount } = renderTree({
    watchWorkspace,
    unwatchWorkspace,
    onWorkspaceFsChanged,
  });
  const invalidate = vi.fn();
  window.addEventListener('oria-core:invalidate', invalidate);
  try {
    await screen.findByRole('treeitem', { name: 'main.sh' });
    expect(watchWorkspace).toHaveBeenCalledExactlyOnceWith('/repo', 's1');
    act(() => emit({ watchId: 'other', rootPath: '/repo', paths: [] }));
    expect(invalidate).not.toHaveBeenCalled();
    act(() => emit({ watchId: 'watch-s1', rootPath: '/repo', paths: ['/repo/main.sh'] }));
    expect(invalidate.mock.calls[0]?.[0].detail).toEqual(['workspace']);
    await waitFor(() => expect(readDirectory).toHaveBeenCalledTimes(2));
    unmount();
    expect(unsubscribe).toHaveBeenCalledOnce();
    expect(unwatchWorkspace).toHaveBeenCalledExactlyOnceWith('watch-s1');
  } finally {
    window.removeEventListener('oria-core:invalidate', invalidate);
  }
});

it.each([
  ['script.zsh', 'if test "$HOME"; then', 'if'],
  ['compose.yaml', 'services: {}', 'services'],
  ['config.toml', 'enabled = true', 'enabled'],
  ['query.sql', 'select * FROM items', 'select'],
  ['main.go', 'package main', 'package'],
  ['lib.rs', 'pub fn main() {}', 'fn'],
  ['App.java', 'public class App {}', 'class'],
  ['App.kt', 'fun main() {}', 'fun'],
  ['App.swift', 'let value = 3', 'let'],
  ['app.c', 'struct item { int id; };', 'struct'],
  ['app.cpp', 'namespace app {}', 'namespace'],
  ['app.h', '#include <stdio.h>', '#include'],
  ['app.hpp', 'template <class T> struct App;', 'template'],
  ['Dockerfile', 'FROM alpine', 'FROM'],
])('highlights the syntax of %s', (file, doc, expected) => {
  const state = EditorState.create({ doc, extensions: streamLanguageForFile(file) ?? [] });
  const highlighted: string[] = [];
  highlightTree(
    syntaxTree(state),
    tagHighlighter([
      { tag: tags.keyword, class: 'keyword' },
      { tag: tags.propertyName, class: 'property' },
      { tag: tags.meta, class: 'meta' },
    ]),
    (from, to) => highlighted.push(doc.slice(from, to))
  );
  expect(highlighted).toContain(expected);
});

it('retains the session scope with a preload that passes it as a separate argument', async () => {
  const searchContent = vi
    .fn()
    .mockResolvedValueOnce({
      ok: false,
      matches: [],
      truncated: false,
      error: 'Invalid workspace search request.',
    })
    .mockResolvedValueOnce({
      ok: true,
      matches: [
        { path: '/repo/main.sh', relativePath: 'main.sh', line: 2, column: 1, text: 'echo' },
      ],
      truncated: false,
    });
  renderTree({ searchContent });
  await screen.findByRole('treeitem', { name: 'main.sh' });
  fireEvent.click(screen.getByRole('button', { name: 'Content' }));
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'echo' } });
  await screen.findByRole('button', { name: /2.*echo/ });
  expect(searchContent).toHaveBeenLastCalledWith('/repo', 'echo', { limit: 100 }, 's1');
});

it('releases a workspace watch whose registration resolves after unmount', async () => {
  let resolve!: (value: { ok: boolean; watchId: string }) => void;
  const watchWorkspace = vi.fn(
    () =>
      new Promise((done) => {
        resolve = done;
      })
  );
  const unwatchWorkspace = vi.fn(async () => ({ ok: true }));
  const { unmount } = renderTree({
    watchWorkspace,
    unwatchWorkspace,
    onWorkspaceFsChanged: () => () => {},
  });
  await screen.findByRole('treeitem', { name: 'main.sh' });
  unmount();
  await act(async () => resolve({ ok: true, watchId: 'late-watch' }));
  expect(unwatchWorkspace).toHaveBeenCalledExactlyOnceWith('late-watch');
});

const markdownTarget = {
  kind: 'file' as const,
  source: '/repo/notes.md',
  path: '/repo/notes.md',
  label: 'notes.md',
  previewKind: 'text' as const,
  language: 'markdown',
  content: '# Draft\n\nThird line',
  byteSize: 19,
  truncated: false,
};

function filePreview(props: Partial<Parameters<typeof FilePreview>[0]> = {}) {
  return (
    <FilePreview
      language="en"
      target={markdownTarget}
      sessionId={expect.getState().currentTestName}
      workspaceRoot="/repo"
      {...props}
    />
  );
}

function activeEditor() {
  return EditorView.findFromDOM(screen.getByRole('textbox', { name: 'File editor' }))!;
}

it('references the whole file or the selected source range from the toolbar and shortcut', () => {
  const onSendToAI = vi.fn();
  render(filePreview({ onSendToAI }));
  const reference = screen.getByRole('button', { name: 'Reference in Chat' });
  expect(reference.title).toContain('⌘L');
  fireEvent.click(reference);
  expect(onSendToAI).toHaveBeenLastCalledWith('@/repo/notes.md');
  fireEvent.click(screen.getByRole('button', { name: 'Source' }));
  fireEvent.click(screen.getByRole('button', { name: 'Select line 1' }));
  fireEvent.click(screen.getByRole('button', { name: 'Select line 3' }), { shiftKey: true });
  fireEvent.keyDown(reference, { key: 'l', metaKey: true });
  expect(onSendToAI.mock.calls).toEqual([['@/repo/notes.md'], ['@/repo/notes.md:1-3']]);
});

it('toggles CodeMirror wrapping in place and applies wrapping to source view', () => {
  render(filePreview());
  fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
  const editor = activeEditor();
  const wrap = screen.getByRole('button', { name: 'Word Wrap' });
  fireEvent.click(wrap);
  expect(wrap.getAttribute('aria-pressed')).toBe('true');
  expect(activeEditor()).toBe(editor);
  expect(editor.contentDOM.classList.contains('cm-lineWrapping')).toBe(true);
  fireEvent.click(wrap);
  expect(editor.contentDOM.classList.contains('cm-lineWrapping')).toBe(false);
  fireEvent.click(wrap);
  fireEvent.click(screen.getByRole('button', { name: 'View', exact: true }));
  fireEvent.click(screen.getByRole('button', { name: 'Source' }));
  expect(
    document.querySelector('[data-line-content]')?.classList.contains('whitespace-pre-wrap')
  ).toBe(true);
});

it('jumps to clamped editor lines, refocuses the editor, and can repeat a jump', () => {
  render(filePreview());
  fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
  const editor = activeEditor();
  const jump = (line: string) => {
    fireEvent.keyDown(editor.contentDOM, { key: 'g', metaKey: true });
    const input = screen.getByRole('textbox', { name: 'Go to line…' });
    expect(document.activeElement).toBe(input);
    fireEvent.change(input, { target: { value: line } });
    fireEvent.submit(input.closest('form')!);
    expect(document.activeElement).toBe(editor.contentDOM);
  };
  jump('999');
  expect(editor.state.selection.main.head).toBe(9);
  act(() => editor.dispatch({ selection: { anchor: 0 } }));
  jump('999');
  expect(editor.state.selection.main.head).toBe(9);
  jump('0');
  expect(editor.state.selection.main.head).toBe(0);
});

it('switches rendered Markdown to source and scrolls to the requested line in View', async () => {
  const scrollIntoView = vi.fn();
  const previous = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollIntoView');
  Object.defineProperty(Element.prototype, 'scrollIntoView', {
    configurable: true,
    value(this: Element) {
      if (this.getAttribute('data-line-number') === '3') scrollIntoView();
    },
  });
  try {
    await act(async () => render(filePreview()));
    fireEvent.keyDown(screen.getByRole('heading', { name: 'Draft' }), { key: 'g', metaKey: true });
    const input = screen.getByRole('textbox', { name: 'Go to line…' });
    fireEvent.change(input, { target: { value: '3' } });
    fireEvent.submit(input.closest('form')!);
    expect(scrollIntoView).toHaveBeenCalledOnce();
  } finally {
    if (previous) Object.defineProperty(Element.prototype, 'scrollIntoView', previous);
    else Reflect.deleteProperty(Element.prototype, 'scrollIntoView');
  }
});

it('uses stream syntax in the editor for Dockerfile variants', () => {
  render(
    filePreview({
      target: {
        ...markdownTarget,
        path: '/repo/Dockerfile.dev',
        language: 'text',
        content: 'FROM alpine',
      },
    })
  );
  fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
  expect(syntaxTree(activeEditor().state).resolveInner(1).name).toBe('keyword');
});

it('renders live Markdown beside the same editor until split preview is closed', () => {
  render(filePreview());
  fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
  const editor = activeEditor();
  const split = screen.getByRole('button', { name: 'Split Preview' });
  fireEvent.click(split);
  expect(screen.getByRole('heading', { name: 'Draft' })).toBeTruthy();
  act(() => editor.dispatch({ changes: { from: 2, to: 7, insert: 'Live update' } }));
  expect(screen.getByRole('heading', { name: 'Live update' })).toBeTruthy();
  fireEvent.click(split);
  expect(screen.queryByRole('heading', { name: 'Live update' })).toBeNull();
  expect(activeEditor()).toBe(editor);
});

it('keeps the drawer and editor open when a sibling opens in a new preview tab', async () => {
  const readDirectory = vi.fn(async () => [
    { path: '/repo/notes.md', name: 'notes.md', isDirectory: false },
    { path: '/repo/sibling.md', name: 'sibling.md', isDirectory: false },
  ]);
  vi.stubGlobal('electronAPI', { filesystem: { readDirectory } });
  const onOpenPreview = vi.fn((path: string) => {
    rerender(
      <div key={path}>
        {filePreview({ onOpenPreview, target: { ...markdownTarget, path, content: '# Sibling' } })}
      </div>
    );
  });
  const { rerender } = render(
    <div key={markdownTarget.path}>{filePreview({ onOpenPreview })}</div>
  );
  fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
  const toggle = screen.getByRole('button', { name: 'File Tree' });
  expect(readDirectory).not.toHaveBeenCalled();
  fireEvent.click(toggle);
  const drawer = screen.getByRole('complementary', { name: 'File Tree' });
  fireEvent.click(await within(drawer).findByRole('button', { name: 'sibling.md' }));
  await waitFor(() => expect(activeEditor().state.doc.toString()).toBe('# Sibling'));
  expect(onOpenPreview).toHaveBeenCalledExactlyOnceWith('/repo/sibling.md');
  expect(screen.getByRole('complementary', { name: 'File Tree' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'File Tree' }));
  expect(screen.queryByRole('complementary', { name: 'File Tree' })).toBeNull();
});

it('uses the containing directory for the drawer when the workspace root is absent', async () => {
  const readDirectory = vi.fn(async () => []);
  vi.stubGlobal('electronAPI', { filesystem: { readDirectory } });
  render(filePreview({ workspaceRoot: undefined, onOpenPreview: vi.fn() }));
  fireEvent.click(screen.getByRole('button', { name: 'File Tree' }));
  await waitFor(() => expect(readDirectory).toHaveBeenCalledWith('/repo', expect.any(String)));
});
