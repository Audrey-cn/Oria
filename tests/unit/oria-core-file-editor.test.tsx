// @vitest-environment jsdom
import '../helpers/codemirror-layout';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EditorView } from '@codemirror/view';
import { FilePreview } from '../../src/modules/oria-shell/components/FilePreview';

const target = {
  kind: 'file' as const,
  source: '/repo/source.ts',
  label: 'source.ts',
  path: '/repo/source.ts',
  previewKind: 'text' as const,
  language: 'typescript',
  content: 'const cat = 1;\n// cat and cat',
  byteSize: 29,
  truncated: false,
};
function viewFor(editor: HTMLElement): EditorView {
  return EditorView.findFromDOM(editor)!;
}
function editorContent(editor = screen.getByRole('textbox', { name: 'File editor' })) {
  return viewFor(editor).state.doc.toString();
}
function changeEditor(editor: HTMLElement, value: string) {
  act(() =>
    viewFor(editor).dispatch({
      changes: { from: 0, to: viewFor(editor).state.doc.length, insert: value },
    })
  );
}
let session = 0;
let writeFile: ReturnType<typeof vi.fn>;
function preview(overrides: Partial<Parameters<typeof FilePreview>[0]> = {}) {
  return (
    <FilePreview
      language="en"
      target={target}
      sessionId={`editor-${session}`}
      workspaceRoot="/repo"
      {...overrides}
    />
  );
}
beforeEach(() => {
  session += 1;
  writeFile = vi.fn(async () => ({ success: true }));
  vi.stubGlobal('electronAPI', { filesystem: { writeFile } });
});
afterEach(async () => {
  await act(async () => {});
  cleanup();
  vi.unstubAllGlobals();
});

describe('workspace file editor', () => {
  it('switches View/Edit, shows dirty status and saves the exact buffer with session scope', async () => {
    const { container } = render(preview());
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    const editor = screen.getByRole('textbox', { name: 'File editor' });
    changeEditor(editor, 'const saved = 2;');
    expect(screen.getByLabelText('Unsaved changes')).toBeTruthy();
    fireEvent.keyDown(editor, { key: 's', metaKey: true });
    await waitFor(() => expect(screen.queryByLabelText('Unsaved changes')).toBeNull());
    expect(writeFile).toHaveBeenCalledWith(
      '/repo/source.ts',
      'const saved = 2;',
      `editor-${session}`
    );
    expect(screen.getByText('File saved')).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'View' }));
    });
    expect(container.querySelector('[data-oria-core-file-source]')?.textContent).toContain(
      'const saved = 2;'
    );
  });

  it('preserves the dirty buffer and error when saving fails', async () => {
    writeFile.mockResolvedValue({ success: false, error: 'Permission denied' });
    render(preview());
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    const editor = screen.getByRole('textbox', { name: 'File editor' });
    changeEditor(editor, 'keep me');
    fireEvent.keyDown(editor, { key: 's', ctrlKey: true });
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Could not save the file. Try again.');
    expect(alert.textContent).not.toContain('Permission denied');
    expect(editorContent(editor)).toBe('keep me');
    expect(screen.getByLabelText('Unsaved changes')).toBeTruthy();
  });

  it('finds viewed and edited text, counts matches and wraps previous/next selection', async () => {
    const { container } = render(preview());
    fireEvent.keyDown(container.querySelector('[data-oria-core-file-preview]')!, {
      key: 'f',
      ctrlKey: true,
    });
    fireEvent.change(screen.getByRole('searchbox', { name: 'Find in file' }), {
      target: { value: 'cat' },
    });
    expect(screen.getByText('1 / 3')).toBeTruthy();
    expect(container.querySelector('[data-search-current]')?.textContent).toBe('cat');
    fireEvent.click(screen.getByRole('button', { name: 'Previous match' }));
    expect(screen.getByText('3 / 3')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Next match' }));
    expect(screen.getByText('1 / 3')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    const editor = screen.getByRole('textbox', { name: 'File editor' });
    fireEvent.click(screen.getByRole('button', { name: 'Next match' }));
    await waitFor(() => expect(viewFor(editor).state.selection.main.from).toBe(18));
    expect(viewFor(editor).state.selection.main.to).toBe(21);
    changeEditor(editor, 'dog cat');
    expect(screen.getByText('1 / 1')).toBeTruthy();
    const outsideEvent = new KeyboardEvent('keydown', {
      key: 'f',
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    document.body.dispatchEvent(outsideEvent);
    expect(outsideEvent.defaultPrevented).toBe(false);
  });

  it('keeps drafts across file tabs and remounts and ignores late saves for a different file', async () => {
    let complete!: (result: { success: boolean }) => void;
    writeFile.mockReturnValue(
      new Promise((resolve) => {
        complete = resolve;
      })
    );
    const { rerender, unmount } = render(preview());
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    changeEditor(screen.getByRole('textbox', { name: 'File editor' }), 'draft A');
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'File editor' }), {
      key: 's',
      ctrlKey: true,
    });
    const other = { ...target, path: '/repo/other.ts', source: '/repo/other.ts', content: 'other' };
    rerender(preview({ target: other }));
    expect(screen.queryByLabelText('Unsaved changes')).toBeNull();
    await act(async () => complete({ success: true }));
    expect(screen.queryByText('File saved')).toBeNull();
    rerender(preview());
    expect(editorContent()).toBe('draft A');
    changeEditor(screen.getByRole('textbox', { name: 'File editor' }), 'draft B');
    unmount();
    render(preview());
    expect(editorContent()).toBe('draft B');
  });

  it('never clobbers a dirty buffer on reload or clears newer edits after a pending save', async () => {
    let complete!: (result: { success: boolean }) => void;
    writeFile.mockReturnValue(
      new Promise((resolve) => {
        complete = resolve;
      })
    );
    const { rerender } = render(preview());
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    const editor = screen.getByRole('textbox', { name: 'File editor' });
    changeEditor(editor, 'submitted');
    fireEvent.keyDown(editor, { key: 's', ctrlKey: true });
    changeEditor(editor, 'newer draft');
    rerender(preview({ target: { ...target, content: 'external update' } }));
    expect(editorContent(editor)).toBe('newer draft');
    await act(async () => complete({ success: true }));
    expect(editorContent(editor)).toBe('newer draft');
    expect(screen.getByLabelText('Unsaved changes')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Overwrite' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Reload from Disk' }));
    expect(editorContent(editor)).toBe('external update');
    expect(screen.queryByLabelText('Unsaved changes')).toBeNull();
  });

  it('scopes drafts to each session even for the same file path', async () => {
    const { rerender } = render(preview());
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    changeEditor(screen.getByRole('textbox', { name: 'File editor' }), 'session A draft');
    rerender(preview({ sessionId: 'separate-session' }));
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    expect(editorContent()).toBe(target.content);
    rerender(preview());
    expect(editorContent()).toBe('session A draft');
  });

  it('can overwrite a pending-save conflict even when the submitted buffer is now clean', async () => {
    let complete!: (result: { success: boolean }) => void;
    writeFile.mockReturnValueOnce(
      new Promise((resolve) => {
        complete = resolve;
      })
    );
    const { rerender } = render(preview());
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    const editor = screen.getByRole('textbox', { name: 'File editor' });
    changeEditor(editor, 'submitted');
    fireEvent.keyDown(editor, { key: 's', metaKey: true });
    rerender(preview({ target: { ...target, content: 'concurrent external bytes' } }));
    await act(async () => complete({ success: true }));
    expect(screen.queryByLabelText('Unsaved changes')).toBeNull();
    expect(editorContent(editor)).toBe('submitted');
    fireEvent.click(screen.getByRole('button', { name: 'Overwrite' }));
    await waitFor(() => expect(writeFile).toHaveBeenCalledTimes(2));
    expect(writeFile).toHaveBeenLastCalledWith('/repo/source.ts', 'submitted', `editor-${session}`);
    expect(screen.queryByRole('button', { name: 'Overwrite' })).toBeNull();
  });

  it('re-resolves watched files for conflict detection while keeping dirty buffers local', async () => {
    let onChanged!: (event: { id: string; path: string; url: string }) => void;
    const onReload = vi.fn();
    Object.assign(window.electronAPI, {
      watchPreviewFile: vi.fn(async () => ({ ok: true, id: 'watch' })),
      stopPreviewFileWatch: vi.fn(async () => ({ ok: true })),
      onPreviewFileChanged: vi.fn((callback) => {
        onChanged = callback;
        return () => undefined;
      }),
    });
    render(preview({ onReload }));
    await act(async () => {});
    act(() => onChanged({ id: 'watch', path: target.path, url: target.path }));
    expect(onReload).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    changeEditor(screen.getByRole('textbox', { name: 'File editor' }), 'local draft');
    act(() => onChanged({ id: 'watch', path: target.path, url: target.path }));
    expect(onReload).toHaveBeenCalledTimes(2);
    expect(editorContent()).toBe('local draft');
  });

  it('allows a legitimate UTF-8 replacement character while refusing an invalid UTF-8 preview', async () => {
    const { rerender } = render(
      preview({ target: { ...target, content: 'caf\uFFFD', utf8Valid: false } })
    );
    expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();
    rerender(preview({ target: { ...target, content: 'caf\uFFFD', utf8Valid: true } }));
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    expect(editorContent()).toBe('caf\uFFFD');
  });

  it.each([
    { target: { ...target, truncated: true } },
    { target: { ...target, previewKind: 'binary' as const } },
    { target: { ...target, path: '/repo-neighbor/private.ts' } },
    { target: { ...target, path: '/repo/../private.ts' } },
    { workspaceRoot: undefined },
    { sessionId: undefined },
    { workspaceAvailable: false },
  ])('does not offer editing for an unsafe or partial preview (%j)', async (overrides) => {
    await act(async () => {
      render(preview(overrides));
    });
    expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();
  });
});
