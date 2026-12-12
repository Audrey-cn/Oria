// @vitest-environment jsdom
import '../helpers/codemirror-layout';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { EditorView } from '@codemirror/view';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FilePreview } from '../../src/modules/oria-shell/components/FilePreview';

const target = {
  kind: 'file' as const,
  source: '/managed/chat/work/report.md',
  path: '/managed/chat/work/report.md',
  label: 'report.md',
  previewKind: 'text' as const,
  language: 'markdown',
  content: '# Original',
  byteSize: 10,
  truncated: false,
};
afterEach(async () => {
  cleanup();
  await act(async () => {});
  vi.unstubAllGlobals();
});

describe('work directory preview editor scope', () => {
  it('keeps essential actions reachable as the pane resizes and offers other tools in More', async () => {
    let resize: (width: number) => void;
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(private notify: ResizeObserverCallback) {}
        observe(element: Element) {
          if (element.hasAttribute('data-oria-core-file-preview'))
            resize = (width) =>
              this.notify(
                [{ target: element, contentRect: { width } } as ResizeObserverEntry],
                this as unknown as ResizeObserver
              );
        }
        unobserve() {}
        disconnect() {}
      }
    );
    vi.stubGlobal('electronAPI', {});
    render(
      <FilePreview
        language="en"
        target={target}
        workspaceRoot="/managed/chat/work"
        sessionId="compact"
      />
    );
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
    act(() => resize(357));
    const button = (name: string) => screen.getByRole('button', { name });
    expect(button('Find in file')).toBeTruthy();
    expect(button('Open in default app')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Copy path' })).toBeNull();
    fireEvent.click(button('More file actions'));
    expect(button('Copy path')).toBeTruthy();
    expect(button('Reveal in Finder')).toBeTruthy();
    // A split pane can finish expanding while the user is choosing a menu item.
    act(() => resize(900));
    expect(screen.getByRole('dialog', { name: 'More file actions' })).toBeTruthy();
    fireEvent.click(button('Source'));
    expect(screen.queryByRole('dialog', { name: 'More file actions' })).toBeNull();
    expect(document.querySelector('[data-oria-core-file-source]')).toBeTruthy();
    expect(button('Copy path')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'More file actions' })).toBeNull();
  });

  it('edits and saves an existing text file when the work root is supplied and available', async () => {
    const writeFile = vi.fn(async () => ({ success: true }));
    vi.stubGlobal('electronAPI', { filesystem: { writeFile } });
    render(
      <FilePreview
        language="en"
        target={target}
        sessionId="bound-work"
        workspaceRoot="/managed/chat/work"
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    const editor = screen.getByRole('textbox', { name: 'File editor' });
    const view = EditorView.findFromDOM(editor)!;
    act(() =>
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: '# Updated' } })
    );
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(writeFile).toHaveBeenCalledWith(
        '/managed/chat/work/report.md',
        '# Updated',
        'bound-work'
      )
    );
    await screen.findByText('File saved');
  });

  it('keeps an unbound projectless work preview read-only rather than offering a save main will refuse', async () => {
    vi.stubGlobal('electronAPI', {});
    render(
      <FilePreview
        language="en"
        target={target}
        sessionId="unbound-work"
        workspaceAvailable={false}
      />
    );
    expect(await screen.findByRole('heading', { name: 'Original' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
  });
});
