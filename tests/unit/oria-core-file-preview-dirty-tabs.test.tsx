// @vitest-environment jsdom
import '../helpers/codemirror-layout';
import { useState } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { EditorView } from '@codemirror/view';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FilePreview } from '../../src/modules/oria-shell/components/FilePreview';
import { OriaCoreWorkspaceTabStrip } from '../../src/modules/oria-shell/components/OriaCoreWorkspaceTabStrip';
import { useOriaCoreFileTabCloseGuard } from '../../src/modules/oria-shell/hooks/useOriaCoreFileTabCloseGuard';
import type { OriaCoreWorkspaceTab } from '../../src/modules/oria-shell/model/oria-core-workspace-topology';

const target = {
  kind: 'file' as const,
  source: '/repo/a.ts#L2',
  path: '/repo/a.ts#L2',
  label: 'a.ts',
  previewKind: 'text' as const,
  language: 'typescript',
  content: 'original',
  byteSize: 8,
  truncated: false,
};
const fileTab: OriaCoreWorkspaceTab = {
  id: 'file:a',
  kind: 'preview',
  title: 'a.ts',
  source: 'manual',
  closable: true,
  createdAt: 0,
  updatedAt: 0,
};
const terminalTab: OriaCoreWorkspaceTab = {
  ...fileTab,
  id: 'terminal',
  kind: 'terminal',
  title: 'Terminal',
};
const previews = [{ id: fileTab.id, target }];
let session = 0;
let writeFile: ReturnType<typeof vi.fn>;
let closeTab: ReturnType<typeof vi.fn>;

function Harness({
  scope = `dirty-tabs-${session}`,
  language = 'en',
}: {
  scope?: string;
  language?: 'en' | 'zh';
}) {
  const [active, setActive] = useState(fileTab.id);
  const [closed, setClosed] = useState(false);
  const guard = useOriaCoreFileTabCloseGuard({
    sessionId: scope,
    workspaceRoot: '/repo',
    previews,
    language,
    closeTab: (id) => {
      closeTab(id);
      if (id === fileTab.id) setClosed(true);
    },
  });
  return (
    <>
      <OriaCoreWorkspaceTabStrip
        language={language}
        tabs={closed ? [terminalTab] : [fileTab, terminalTab]}
        activeTabId={active}
        onActivateTab={setActive}
        dirtyFileTabIds={guard.dirtyFileTabIds}
        onCloseTab={(id) => guard.requestCloseFileTabs([id])}
        onCloseOtherTabs={(id) =>
          guard.requestCloseFileTabs(
            [fileTab, terminalTab].filter((tab) => tab.id !== id).map((tab) => tab.id)
          )
        }
      />
      {!closed && active === fileTab.id ? (
        <FilePreview language={language} target={target} sessionId={scope} workspaceRoot="/repo" />
      ) : null}
      <button
        onClick={() => {
          setClosed(false);
          setActive(fileTab.id);
        }}
      >
        Reopen
      </button>
      {guard.fileCloseConfirmation}
    </>
  );
}
function edit(value = 'unsaved') {
  fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
  const editor = screen.getByRole('textbox', { name: 'File editor' });
  const view = EditorView.findFromDOM(editor)!;
  act(() => view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: value } }));
  return editor;
}
function dot(container: HTMLElement) {
  return container.querySelector('[data-oria-core-workspace-tab-dirty="file:a"]');
}
beforeEach(() => {
  session += 1;
  closeTab = vi.fn();
  writeFile = vi.fn(async () => ({ success: true }));
  vi.stubGlobal('electronAPI', { filesystem: { writeFile } });
});
afterEach(async () => {
  cleanup();
  await act(async () => {});
  vi.unstubAllGlobals();
});

describe('dirty file tabs and close confirmation', () => {
  it('tracks edits, tab switches, failed saves, and successful saves by file path', async () => {
    const { container } = render(<Harness />);
    expect(dot(container)).toBeNull();
    edit();
    expect(dot(container)?.className).toContain('h-1.5 w-1.5 rounded-full');
    expect(dot(container)?.className).toContain('group-hover/tab:opacity-0');
    expect(dot(container)?.className).toContain('group-focus-within/tab:opacity-0');
    expect(screen.getByRole('button', { name: 'Close a.ts tab' }).className).toMatch(/ opacity-0$/);
    fireEvent.click(screen.getByRole('tab', { name: 'Terminal' }));
    expect(dot(container)).toBeTruthy();
    fireEvent.click(screen.getByRole('tab', { name: 'a.ts' }));
    const editor = screen.getByRole('textbox', { name: 'File editor' });
    expect(EditorView.findFromDOM(editor)!.state.doc.toString()).toBe('unsaved');
    writeFile.mockResolvedValueOnce({ success: false, error: 'Failed' });
    fireEvent.keyDown(editor, { key: 's', ctrlKey: true });
    await screen.findByRole('alert');
    expect(dot(container)).toBeTruthy();
    fireEvent.keyDown(editor, { key: 's', ctrlKey: true });
    await waitFor(() => expect(dot(container)).toBeNull());
  });

  it.each(['button', 'middle', 'delete', 'context'] as const)(
    'guards %s close, preserves on cancel, and discards on confirmation',
    async (method) => {
      const { container } = render(<Harness />);
      edit();
      const requestClose = () => {
        if (method === 'button')
          fireEvent.click(screen.getByRole('button', { name: 'Close a.ts tab' }));
        if (method === 'delete')
          fireEvent.keyDown(screen.getByRole('tab', { name: 'a.ts' }), { key: 'Delete' });
        const chip = container.querySelector('[data-oria-core-workspace-tab-item="file:a"]')!;
        if (method === 'middle')
          fireEvent(chip, new MouseEvent('auxclick', { button: 1, bubbles: true }));
        if (method === 'context') {
          fireEvent.contextMenu(chip);
          fireEvent.click(screen.getByRole('button', { name: 'Close', exact: true }));
        }
      };
      requestClose();
      expect(screen.getByRole('alertdialog').textContent).toContain(
        'Discard unsaved changes and close this tab?'
      );
      expect(closeTab).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole('button', { name: 'Cancel', exact: true }));
      expect(screen.queryByRole('alertdialog')).toBeNull();
      expect(dot(container)).toBeTruthy();
      expect(closeTab).not.toHaveBeenCalled();
      requestClose();
      const discard = screen.getByRole('button', { name: 'Discard & Close' });
      expect(discard.className).not.toContain('bg-danger');
      fireEvent.click(discard);
      expect(closeTab).toHaveBeenCalledExactlyOnceWith('file:a');
      expect(dot(container)).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Reopen' }));
      fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
      expect(
        EditorView.findFromDOM(
          screen.getByRole('textbox', { name: 'File editor' })
        )!.state.doc.toString()
      ).toBe('original');
      expect(writeFile).not.toHaveBeenCalled();
    }
  );

  it('closes a clean file immediately', () => {
    render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: 'Close a.ts tab' }));
    expect(closeTab).toHaveBeenCalledExactlyOnceWith('file:a');
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it.each([true, false])(
    'ignores a prior draft lifetime save completion (success=%s) after discard and reopen',
    async (success) => {
      let finishOld!: (result: { success: boolean; error?: string }) => void;
      let finishNew!: (result: { success: boolean }) => void;
      writeFile
        .mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              finishOld = resolve;
            })
        )
        .mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              finishNew = resolve;
            })
        );
      const { container } = render(<Harness />);
      const editor = edit('submitted');
      fireEvent.keyDown(editor, { key: 's', ctrlKey: true });
      fireEvent.click(screen.getByRole('button', { name: 'Close a.ts tab' }));
      fireEvent.click(screen.getByRole('button', { name: 'Discard & Close' }));
      await act(async () => {});
      fireEvent.click(screen.getByRole('button', { name: 'Reopen' }));
      const reopened = edit('submitted');
      fireEvent.keyDown(reopened, { key: 's', ctrlKey: true });
      await act(async () => finishOld({ success, error: 'Old save failed' }));
      expect(dot(container)).toBeTruthy();
      expect(screen.getByRole('button', { name: 'Saving…' }).hasAttribute('disabled')).toBe(true);
      expect(screen.queryByRole('alert')).toBeNull();
      await act(async () => finishNew({ success: true }));
      expect(dot(container)).toBeNull();
    }
  );

  it('guards a batch close from another tab even with the dirty editor unmounted', () => {
    const { container } = render(<Harness />);
    edit();
    fireEvent.click(screen.getByRole('tab', { name: 'Terminal' }));
    fireEvent.contextMenu(
      container.querySelector('[data-oria-core-workspace-tab-item="terminal"]')!
    );
    fireEvent.click(screen.getByRole('button', { name: 'Close other tabs' }));
    expect(closeTab).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Discard & Close' }));
    expect(closeTab).toHaveBeenCalledExactlyOnceWith('file:a');
  });

  it('isolates session drafts and cancels a stale confirmation when changing sessions', () => {
    const { container, rerender } = render(<Harness />);
    edit();
    fireEvent.click(screen.getByRole('button', { name: 'Close a.ts tab' }));
    rerender(<Harness scope="other-session" language="zh" />);
    expect(dot(container)).toBeNull();
    expect(screen.queryByRole('alertdialog')).toBeNull();
    rerender(<Harness />);
    expect(dot(container)).toBeTruthy();
    expect(screen.queryByRole('alertdialog')).toBeNull();
    rerender(<Harness language="zh" />);
    fireEvent.click(screen.getByRole('button', { name: '关闭a.ts标签页' }));
    expect(screen.getByRole('alertdialog').textContent).toContain(
      '放弃未保存的修改并关闭此标签页？'
    );
    fireEvent.click(screen.getByRole('button', { name: '放弃并关闭' }));
    expect(closeTab).toHaveBeenCalledExactlyOnceWith('file:a');
  });
});
