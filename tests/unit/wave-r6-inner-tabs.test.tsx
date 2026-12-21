import '../helpers/codemirror-layout';
import { EditorView } from '@codemirror/view';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FilePreview } from '../../src/modules/oria-shell/components/FilePreview';
import type { AgentRunEvent } from '../../src/entities/run';
import { COMPOSER_DIAGNOSTIC_EVENT } from '../../src/shared/events/workbenchEvents';
import { InputArea } from '../../src/widgets/composer/ui/InputArea';
import { ChangesTab } from '../../src/widgets/detail-panel/ui/tabs/ChangesTab';
import { SideChatPanel } from '../../src/widgets/side-chat/ui/SideChatPanel';

const sessionId = 'wave-r6-inner-tabs';

function MainComposer({ onSend }: { onSend: () => boolean }) {
  const [draft, setDraft] = useState('Existing draft');
  return (
    <InputArea
      sessionId={sessionId}
      input={draft}
      onInputChange={setDraft}
      isResponding={false}
      modelProvider="openai"
      modelName="codex"
      mode="agent"
      runMode="standard"
      language="en"
      hasMessages
      agentStatus="configured"
      onSend={onSend}
      onOpenSettings={() => undefined}
      onStop={() => true}
      onSteer={() => true}
    />
  );
}

const filePath = '/repo/src/widgets/answer.ts';
const target = {
  kind: 'file',
  source: filePath,
  label: 'answer.ts',
  path: filePath,
  previewKind: 'text',
  language: 'typescript',
  content: '// Original on disk',
  byteSize: 19,
  truncated: false,
} as const;

beforeEach(() => {
  vi.stubGlobal('electronAPI', {});
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    }
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('Wave R6 inner tabs', () => {
  it('appends a side answer to the matching main composer and focuses the draft', async () => {
    const onSend = vi.fn(() => true);
    const onClear = vi.fn();
    const timestamp = new Date(0);
    const answer = 'Use the retained session identifier.\nIt scopes the draft.';
    const { container } = render(
      <div data-oria-core-active-session-id={sessionId}>
        <MainComposer onSend={onSend} />
        <SideChatPanel
          embedded
          language="en"
          parentTitle="Work session"
          messages={[
            { id: 'question', role: 'user', timestamp, content: 'How do we scope this?' },
            { id: 'answer', role: 'assistant', timestamp, content: answer },
            {
              id: 'approval',
              role: 'assistant',
              timestamp,
              content: 'Allow access?',
              pendingRequest: { kind: 'approval' },
            },
          ]}
          input=""
          isResponding={false}
          streamingText=""
          onInputChange={vi.fn()}
          onSend={vi.fn()}
          onClear={onClear}
          onClose={vi.fn()}
        />
      </div>
    );

    expect(screen.getByRole('heading', { name: 'Side Question' })).toBeTruthy();
    await act(async () =>
      fireEvent.click(screen.getByRole('button', { name: 'Send to Main Chat' }))
    );
    const composer = container.querySelector<HTMLTextAreaElement>('[data-composer-input]')!;
    expect(composer.value).toBe(`Existing draft\n\n${answer}`);
    expect(document.activeElement).toBe(composer);
    expect(onSend).not.toHaveBeenCalled();
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'New Question' })));
    expect(onClear).toHaveBeenCalledOnce();
  });

  it('roots the drawer at each selected breadcrumb and opens a sibling file', async () => {
    const sibling = {
      name: 'sibling.ts',
      path: '/repo/src/widgets/sibling.ts',
      isDirectory: false,
    };
    const readDirectory = vi.fn(async (path: string) =>
      path === '/repo/src/widgets' ? [sibling] : []
    );
    vi.stubGlobal('electronAPI', { filesystem: { readDirectory } });
    const preview = (path: string) => (
      <FilePreview
        key={path}
        language="en"
        sessionId={sessionId}
        workspaceRoot="/repo"
        target={{ ...target, path, source: path, label: path.split('/').at(-1)! }}
        onOpenPreview={openPreview}
      />
    );
    const openPreview = vi.fn((path: string) => rerender(preview(path)));
    const { rerender } = render(preview(filePath));
    const breadcrumbs = screen.getByRole('navigation', { name: 'File path' });

    for (const [name, path] of [
      ['repo', '/repo'],
      ['src', '/repo/src'],
      ['widgets', '/repo/src/widgets'],
    ]) {
      const crumb = within(breadcrumbs).getByRole('button', { name });
      await act(async () => {
        fireEvent.click(crumb);
      });
      expect(crumb.getAttribute('aria-expanded')).toBe('true');
      const drawer = screen.getByRole('complementary', { name: 'File Tree' });
      expect(within(drawer).getByTitle(path)).toBeTruthy();
      expect(readDirectory).toHaveBeenCalledWith(path, sessionId);
    }

    const drawer = screen.getByRole('complementary', { name: 'File Tree' });
    expect(drawer.classList.contains('w-[220px]')).toBe(true);
    const siblingButton = await within(drawer).findByRole('button', { name: sibling.name });
    await act(async () => {
      fireEvent.click(siblingButton);
    });
    expect(openPreview).toHaveBeenCalledExactlyOnceWith(sibling.path);
    expect(screen.getByRole('complementary', { name: 'File Tree' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'widgets' }).getAttribute('aria-expanded')).toBe(
      'true'
    );
  });

  it('uses Cmd+H and the toolbar to replace literal matches in the unsaved draft', () => {
    const writeFile = vi.fn();
    vi.stubGlobal('electronAPI', { filesystem: { writeFile } });
    render(
      <FilePreview language="en" sessionId={sessionId} workspaceRoot="/repo" target={target} />
    );
    expect(screen.queryByRole('button', { name: 'Find & Replace' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    const editor = screen.getByRole('textbox', { name: 'File editor' });
    const view = EditorView.findFromDOM(editor)!;
    act(() =>
      view.dispatch({
        changes: { from: 0, to: view.state.doc.length, insert: 'a.b and A.B\na.b and axb' },
      })
    );
    fireEvent.keyDown(editor, { key: 'h', metaKey: true });
    const find = screen.getByRole('searchbox', { name: 'Find in file' });
    expect(document.activeElement).toBe(find);
    fireEvent.change(find, { target: { value: 'a.b' } });
    fireEvent.change(screen.getByRole('textbox', { name: 'Replace with' }), {
      target: { value: '$&' },
    });
    expect(screen.getByText('1 / 3')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Next match' }));
    fireEvent.click(screen.getByRole('button', { name: 'Replace', exact: true }));
    expect(view.state.doc.toString()).toBe('a.b and $&\na.b and axb');
    expect(screen.getByText('2 / 2')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Replace All' }));
    expect(view.state.doc.toString()).toBe('$& and $&\n$& and axb');
    expect(screen.getByText('0 / 0')).toBeTruthy();
    expect(screen.getByLabelText('Unsaved changes')).toBeTruthy();
    expect(writeFile).not.toHaveBeenCalled();

    fireEvent.keyDown(find, { key: 'Escape' });
    expect(screen.queryByRole('search')).toBeNull();
    expect(document.activeElement).toBe(editor);
    const toolbarToggle = screen.getByRole('button', { name: 'Find & Replace' });
    fireEvent.click(toolbarToggle);
    expect(screen.getByRole('search', { name: 'Find & Replace' })).toBeTruthy();
    fireEvent.click(toolbarToggle);
    expect(screen.queryByRole('search')).toBeNull();
  });

  it('queues inline comments across files and submits one Markdown review to the composer', async () => {
    const first = 'src/first.ts';
    const second = 'src/second.ts';
    const snapshot: AgentRunEvent = {
      id: `oria-core-changes:${sessionId}:1`,
      sessionId,
      kind: 'diff',
      title: 'Workspace changes',
      status: 'complete',
      timestamp: new Date(0),
      diffSummary: {
        hasChanges: true,
        fileCount: 2,
        additions: 4,
        deletions: 2,
        files: [first, second].map((path) => ({ path, kind: 'modified' })),
      },
    };
    vi.stubGlobal('electronAPI', {
      gitPanel: {
        getStatus: vi.fn(async () => ({
          branch: 'main',
          stagedFiles: [],
          changedFiles: [first, second].map((filePath) => ({ filePath, status: 'modified' })),
        })),
        getDiff: vi.fn(async ({ filePath }: { filePath: string }) => ({
          ok: true,
          diff: `diff --git a/${filePath} b/${filePath}\n--- a/${filePath}\n+++ b/${filePath}\n@@ -6 +6,2 @@\n-old\n+new\n+another\n`,
        })),
      },
    });
    const onSend = vi.fn(() => true);
    function Review() {
      const [file, selectFile] = useState(first);
      return (
        <>
          <MainComposer onSend={onSend} />
          <ChangesTab
            workspaceChanges
            taskSessionId={sessionId}
            language="en"
            selectedChangeFile={file}
            runEvents={[snapshot]}
            onSelectChangeFile={selectFile}
          />
        </>
      );
    }
    // Initial Git status refresh replaces the first diff. Flush both mocked reads
    // before looking up a line button so we don't click a detached node.
    const { container } = await act(async () => render(<Review />));
    const composer = container.querySelector<HTMLTextAreaElement>('[data-composer-input]')!;
    const receive = vi.fn();
    window.addEventListener(COMPOSER_DIAGNOSTIC_EVENT, receive);
    async function comment(line: number, text: string, action = 'Comment') {
      fireEvent.click(await screen.findByRole('button', { name: `Add comment on line ${line}` }));
      fireEvent.change(screen.getByRole('textbox', { name: 'Add comment' }), {
        target: { value: text },
      });
      fireEvent.click(screen.getByRole('button', { name: action, exact: true }));
    }
    try {
      await comment(6, 'Validate the first value.');
      await comment(7, 'Handle missing input.\nCover empty strings.');
      fireEvent.change(screen.getByRole('combobox', { name: 'Changed file' }), {
        target: { value: second },
      });
      await comment(6, 'Reuse the existing parser.');
      expect(screen.getByText('3 pending review comments')).toBeTruthy();
      expect(receive).not.toHaveBeenCalled();
      expect(composer.value).toBe('Existing draft');

      fireEvent.click(screen.getByRole('button', { name: 'Submit review to AI' }));
      expect(receive).toHaveBeenCalledOnce();
      expect(receive.mock.calls[0][0].detail.sessionId).toBe(sessionId);
      expect(composer.value).toBe(
        'Existing draft\n\n## Please address these review comments\n\n' +
          '- `src/first.ts:6`\n  > Validate the first value.\n\n' +
          '- `src/first.ts:7`\n  > Handle missing input.\n  > Cover empty strings.\n\n' +
          '- `src/second.ts:6`\n  > Reuse the existing parser.'
      );
      expect(screen.queryByRole('button', { name: 'Submit review to AI' })).toBeNull();

      await comment(6, 'Discard this pending note.');
      fireEvent.click(screen.getByRole('button', { name: 'Clear', exact: true }));
      expect(screen.queryByText('1 pending review comment')).toBeNull();
      expect(receive).toHaveBeenCalledOnce();

      await comment(7, 'Send this immediately.', 'Send to AI');
      expect(receive).toHaveBeenCalledTimes(2);
      expect(composer.value).toContain('src/second.ts:7\nSend this immediately.');
      expect(screen.queryByRole('button', { name: 'Submit review to AI' })).toBeNull();
      expect(onSend).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener(COMPOSER_DIAGNOSTIC_EVENT, receive);
    }
  });
});
