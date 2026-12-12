// @vitest-environment jsdom
import '../helpers/codemirror-layout';
import { EditorView } from '@codemirror/view';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FilePreview } from '../../src/modules/oria-shell/components/FilePreview';
import { LocalHtmlPreview } from '../../src/modules/oria-shell/components/LocalHtmlPreview';
import { COMPOSER_DIAGNOSTIC_EVENT } from '../../src/shared/events/workbenchEvents';

const target = {
  kind: 'file' as const,
  source: '/repo/spot.ts',
  label: 'spot.ts',
  path: '/repo/spot.ts',
  previewKind: 'text' as const,
  language: 'typescript',
  content: 'const a = 1;\nconst b = 2;\nconst c = 3;',
  byteSize: 38,
  truncated: false,
};
let session = 0;
let writeFile: ReturnType<typeof vi.fn>;
const preview = (content = target.content) => (
  <FilePreview
    language="en"
    target={{ ...target, content }}
    sessionId={`spot-${session}`}
    workspaceRoot="/repo"
  />
);
const editorView = () =>
  EditorView.findFromDOM(screen.getByRole('textbox', { name: 'File editor' }))!;
beforeEach(() => {
  session++;
  writeFile = vi.fn(async () => ({ success: true }));
  vi.stubGlobal('electronAPI', { filesystem: { writeFile } });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('CodeMirror spot editor', () => {
  it('enters with e, keeps reader typography, highlights syntax, indents with Tab and exits with Escape', async () => {
    const { container } = render(preview());
    const pane = container.querySelector('[data-oria-core-file-preview]')!;
    fireEvent.keyDown(pane, { key: 'e' });
    const editor = screen.getByRole('textbox', { name: 'File editor' });
    expect(editor.tagName).toBe('DIV');
    expect(container.querySelector('.cm-lineNumbers')).toBeTruthy();
    expect(getComputedStyle(editor).fontSize).toBe('12px');
    container.style.setProperty('--oria-editor-font-size', '16px');
    expect(getComputedStyle(editor).fontSize).toBe('16px');
    expect(getComputedStyle(editor).lineHeight).toBe('22px');
    expect(container.querySelector('.cm-line span')).toBeTruthy();
    const view = editorView();
    act(() => view.dispatch({ selection: { anchor: 0 } }));
    fireEvent.keyDown(editor, { key: 'Tab', keyCode: 9 });
    expect(view.state.doc.toString()).toMatch(/^\s+const/);
    fireEvent.keyDown(editor, { key: 'Escape' });
    expect(screen.queryByRole('textbox', { name: 'File editor' })).toBeNull();
    expect(container.querySelector('[data-oria-core-file-source]')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Find in file' }));
    fireEvent.keyDown(screen.getByRole('searchbox'), { key: 'e' });
    expect(screen.queryByRole('textbox', { name: 'File editor' })).toBeNull();
  });

  it('selects a gutter range and inserts the scoped @path:start-end reference with Cmd+L', () => {
    const receive = vi.fn();
    window.addEventListener(COMPOSER_DIAGNOSTIC_EVENT, receive);
    try {
      const { container } = render(preview());
      fireEvent.click(screen.getByRole('button', { name: 'Select line 1' }));
      fireEvent.click(screen.getByRole('button', { name: 'Select line 3' }), { shiftKey: true });
      expect(container.querySelectorAll('[data-line-selected="true"]')).toHaveLength(3);
      fireEvent.keyDown(container.querySelector('[data-oria-core-file-preview]')!, {
        key: 'l',
        metaKey: true,
      });
      expect(receive.mock.lastCall?.[0].detail).toEqual({
        sessionId: `spot-${session}`,
        summary: '@/repo/spot.ts:1-3',
      });
      fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
      const view = editorView();
      act(() => view.dispatch({ selection: { anchor: view.state.doc.line(2).from } }));
      fireEvent.keyDown(view.contentDOM, { key: 'l', metaKey: true });
      expect(receive.mock.lastCall?.[0].detail.summary).toBe('@/repo/spot.ts:2-2');
    } finally {
      window.removeEventListener(COMPOSER_DIAGNOSTIC_EVENT, receive);
    }
  });

  it('offers Reload from Disk and Overwrite without losing a dirty buffer on an external change', async () => {
    const { rerender } = render(preview());
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    act(() =>
      editorView().dispatch({
        changes: { from: 0, to: editorView().state.doc.length, insert: 'local' },
      })
    );
    rerender(preview('external'));
    expect(editorView().state.doc.toString()).toBe('local');
    fireEvent.click(screen.getByRole('button', { name: 'Reload from Disk' }));
    expect(editorView().state.doc.toString()).toBe('external');
    expect(screen.queryByLabelText('Unsaved changes')).toBeNull();
    act(() =>
      editorView().dispatch({
        changes: { from: 0, to: editorView().state.doc.length, insert: 'overwrite' },
      })
    );
    rerender(preview('new disk content'));
    fireEvent.click(screen.getByRole('button', { name: 'Overwrite' }));
    await waitFor(() =>
      expect(writeFile).toHaveBeenCalledWith('/repo/spot.ts', 'overwrite', `spot-${session}`)
    );
  });

  it('includes a selected empty final line in a composer line-range reference', () => {
    const receive = vi.fn();
    window.addEventListener(COMPOSER_DIAGNOSTIC_EVENT, receive);
    try {
      render(preview('first\nsecond\n'));
      fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
      const view = editorView();
      act(() =>
        view.dispatch({
          selection: { anchor: view.state.doc.line(2).from, head: view.state.doc.length },
        })
      );
      fireEvent.keyDown(view.contentDOM, { key: 'l', metaKey: true });
      expect(receive.mock.lastCall?.[0].detail.summary).toBe('@/repo/spot.ts:2-3');
    } finally {
      window.removeEventListener(COMPOSER_DIAGNOSTIC_EVENT, receive);
    }
  });

  it('includes an empty interior line selected through actual CodeMirror gutter events', () => {
    const receive = vi.fn();
    window.addEventListener(COMPOSER_DIAGNOSTIC_EVENT, receive);
    try {
      const { container } = render(preview('first\n\nthird'));
      fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
      const view = editorView();
      for (const number of [1, 2]) {
        const gutters = [...container.querySelectorAll('.cm-lineNumbers .cm-gutterElement')];
        const block = view.lineBlockAt(view.state.doc.line(number).from);
        const gutter = gutters.find((node) => node.textContent === String(number))!;
        // CodeMirror maps the clicked gutter element's rect to its document block.
        // jsdom supplies no layout, so give that element its estimated block rect.
        Object.defineProperty(gutter, 'getBoundingClientRect', {
          configurable: true,
          value: () => new DOMRect(0, view.documentTop + block.top, 20, block.height),
        });
        fireEvent.mouseDown(gutter, { button: 0, shiftKey: number === 2 });
      }
      fireEvent.keyDown(view.contentDOM, { key: 'l', metaKey: true });
      expect(receive.mock.lastCall?.[0].detail.summary).toBe('@/repo/spot.ts:1-2');
    } finally {
      window.removeEventListener(COMPOSER_DIAGNOSTIC_EVENT, receive);
    }
  });

  it('unifies HTML Source with the highlighted, numbered, searchable and editable file preview', async () => {
    render(
      <LocalHtmlPreview
        language="en"
        target={{
          ...target,
          path: '/repo/spot.html',
          source: '/repo/spot.html',
          language: 'html',
          content: '<h1>Hello</h1>',
        }}
        sessionId={`spot-${session}`}
        workspaceRoot="/repo"
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Source' }));
    expect(screen.getByRole('button', { name: 'Copy path' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Select line 1' })).toBeTruthy();
    await waitFor(() => expect(document.querySelector('[data-syntax-token]')).toBeTruthy());
    fireEvent.keyDown(document.querySelector('[data-oria-core-file-preview]')!, {
      key: 'f',
      metaKey: true,
    });
    expect(screen.getByRole('searchbox', { name: 'Find in file' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    expect(editorView().state.doc.toString()).toBe('<h1>Hello</h1>');
    act(() =>
      editorView().dispatch({
        changes: { from: 0, to: editorView().state.doc.length, insert: '<p>Saved</p>' },
      })
    );
    fireEvent.keyDown(editorView().contentDOM, { key: 's', metaKey: true });
    await waitFor(() =>
      expect(writeFile).toHaveBeenCalledWith('/repo/spot.html', '<p>Saved</p>', `spot-${session}`)
    );
  });
});
