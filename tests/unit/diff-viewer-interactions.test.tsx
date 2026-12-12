import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { DiffViewer } from '../../src/widgets/diff-viewer';
import { LineContent } from '../../src/widgets/diff-viewer/ui/DiffLineRow';

const patch = `diff --git a/src/example.ts b/src/example.ts
--- a/src/example.ts
+++ b/src/example.ts
@@ -10,3 +20,3 @@
 keep line
-const old = 'Needle';
+const next = 'needle NEEDLE';
 tail line
`;

const scrollIntoView = vi.fn();
beforeEach(() => {
  localStorage.clear();
  scrollIntoView.mockClear();
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
    configurable: true,
    value: scrollIntoView,
  });
});
afterEach(cleanup);

describe('DiffViewer workspace hunk actions', () => {
  it('labels and dispatches stage/revert in workspace mode while preserving review actions', () => {
    const onAccept = vi.fn();
    const onRevert = vi.fn();
    const { rerender } = render(
      <DiffViewer
        diffText={patch}
        highlight={false}
        workspaceChanges
        onAcceptHunk={onAccept}
        onRevertHunk={onRevert}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Stage Hunk' }));
    fireEvent.click(screen.getByRole('button', { name: 'Revert Hunk' }));
    expect(onAccept).toHaveBeenCalledWith(0);
    expect(onRevert).toHaveBeenCalledWith(0);
    expect(screen.queryByRole('button', { name: 'Accept this hunk' })).not.toBeInTheDocument();
    rerender(
      <DiffViewer
        diffText={patch}
        highlight={false}
        onAcceptHunk={onAccept}
        onRevertHunk={onRevert}
      />
    );
    expect(screen.getByRole('button', { name: 'Accept this hunk' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Revert this hunk' })).toBeInTheDocument();
  });
});

describe('DiffViewer literal search', () => {
  it('marks actual line text case insensitively and scrolls the active occurrence', async () => {
    const { container, rerender } = render(
      <DiffViewer diffText={patch} highlight={false} searchQuery="nEeDlE" searchMatchIndex={1} />
    );
    expect(Array.from(container.querySelectorAll('mark')).map((mark) => mark.textContent)).toEqual([
      'Needle',
      'needle',
      'NEEDLE',
    ]);
    await waitFor(() => expect(scrollIntoView).toHaveBeenCalled());
    const selected = container.querySelector('mark[data-diff-search-active="true"]');
    expect(selected).toHaveTextContent('needle');
    expect(scrollIntoView.mock.instances.at(-1)).toBe(selected);
    rerender(
      <DiffViewer diffText={patch} highlight={false} searchQuery="NEEDLE" searchMatchIndex={2} />
    );
    await waitFor(() => expect(scrollIntoView.mock.instances.at(-1)).toHaveTextContent('NEEDLE'));
  });

  it('treats regexp symbols literally and keeps unified headers parseable', () => {
    const { container } = render(
      <DiffViewer
        diffText={patch.replace('tail line', 'tail [.*] line')}
        highlight={false}
        searchQuery="[.*]"
      />
    );
    expect(container.querySelectorAll('mark')).toHaveLength(1);
    expect(container.querySelector('mark')).toHaveTextContent('[.*]');
    expect(screen.getByText('@@ -10,3 +20,3 @@')).toBeInTheDocument();
  });

  it('uses source offsets when earlier Unicode characters expand under lowercase folding', () => {
    const { container } = render(
      <DiffViewer
        diffText={patch.replace('tail line', 'İ before needle')}
        highlight={false}
        searchQuery="needle"
      />
    );
    expect(Array.from(container.querySelectorAll('mark')).map((mark) => mark.textContent)).toEqual([
      'Needle',
      'needle',
      'NEEDLE',
      'needle',
    ]);
  });

  it('preserves the explicit Show anyway gate for a diff larger than 100KB', async () => {
    const largePatch = patch + `+${'x'.repeat(100_001)}\n`;
    const { container } = render(
      <DiffViewer
        diffText={largePatch}
        highlight={false}
        searchQuery="needle"
        searchMatchIndex={2}
      />
    );
    expect(container.querySelector('[data-diff-viewer]')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '仍要展开查看 / Show anyway' }));
    expect(container.querySelectorAll('mark')).toHaveLength(3);
    await waitFor(() => expect(scrollIntoView.mock.instances.at(-1)).toHaveTextContent('NEEDLE'));
  });

  it('reveals an active match in a collapsed file beyond the initial file limit', async () => {
    const otherFiles = Array.from(
      { length: 4 },
      (_, index) =>
        `diff --git a/f${index}.txt b/f${index}.txt\n--- a/f${index}.txt\n+++ b/f${index}.txt\n@@ -1 +1 @@\n-before\n+after${index}\n`
    ).join('');
    const { container, rerender } = render(
      <DiffViewer diffText={otherFiles} maxFiles={1} highlight={false} />
    );
    expect(container.querySelector('[data-diff-file="f3.txt"]')).not.toBeInTheDocument();
    rerender(
      <DiffViewer
        diffText={otherFiles}
        maxFiles={1}
        highlight={false}
        searchQuery="after3"
        searchMatchIndex={0}
      />
    );
    await waitFor(() =>
      expect(container.querySelector('[data-diff-file="f3.txt"] mark')).toHaveTextContent('after3')
    );
    await waitFor(() => expect(scrollIntoView.mock.instances.at(-1)).toHaveTextContent('after3'));
  });

  it('reopens a manually collapsed file when the selected match changes and supports split view', async () => {
    const { container, rerender } = render(
      <DiffViewer diffText={patch} highlight={false} searchQuery="needle" searchMatchIndex={0} />
    );
    fireEvent.click(container.querySelector('[data-diff-file-header]')!);
    expect(container.querySelector('mark')).not.toBeInTheDocument();
    rerender(
      <DiffViewer diffText={patch} highlight={false} searchQuery="needle" searchMatchIndex={1} />
    );
    await waitFor(() => expect(container.querySelectorAll('mark')).toHaveLength(3));
    fireEvent.click(screen.getByRole('button', { name: 'Split' }));
    expect(container.querySelector('[data-diff-split-view]')).toBeInTheDocument();
    expect(container.querySelectorAll('mark')).toHaveLength(3);
    await waitFor(() => expect(scrollIntoView.mock.instances.at(-1)).toHaveTextContent('needle'));
  });

  it('preserves syntax token colors inside a match that crosses token boundaries', () => {
    const { container } = render(
      <LineContent
        line={{ type: 'added', content: 'console.log' }}
        tokens={[
          { content: 'console', color: '#112233' },
          { content: '.log', color: '#445566' },
        ]}
        fallbackClass=""
        searchQuery="sole.lo"
        searchMatchIndex={0}
      />
    );
    const mark = container.querySelector('mark');
    expect(mark).toHaveTextContent('sole.lo');
    expect(mark?.querySelectorAll('span')).toHaveLength(2);
    expect(mark?.querySelector('span')).toHaveStyle({ color: '#112233' });
    expect(container.textContent).toBe('console.log');
  });
});

describe('DiffViewer line comment and AI handoff', () => {
  it('renders a saved comment beside a removed line with an old-side-only anchor', () => {
    const { container } = render(
      <DiffViewer
        diffText={patch}
        highlight={false}
        annotations={[
          {
            id: 'old-comment',
            source: 'comment',
            hunkIndex: 0,
            line: 11,
            title: 'Keep the old guard',
          },
        ]}
      />
    );
    const annotation = container.querySelector('[data-diff-annotation]');
    expect(annotation).toHaveTextContent('Keep the old guard');
    expect(annotation?.previousElementSibling).toHaveAttribute('data-diff-old-line', '11');
  });

  it('saves a normal comment on the exact new-side line', () => {
    const onAddComment = vi.fn();
    const { container } = render(
      <DiffViewer diffText={patch} highlight={false} onAddComment={onAddComment} />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Add comment on line 21' }));
    const composer = container.querySelector('[data-diff-comment-composer]')!;
    expect(composer.previousElementSibling).toHaveAttribute('data-diff-new-line', '21');
    fireEvent.change(
      within(composer as HTMLElement).getByRole('textbox', { name: 'Add comment' }),
      {
        target: { value: '  Please rename this  ' },
      }
    );
    fireEvent.click(within(composer as HTMLElement).getByRole('button', { name: 'Comment' }));
    expect(onAddComment).toHaveBeenCalledWith({ hunkIndex: 0, line: 21 }, 'Please rename this');
  });

  it('sends removed-line comments with old-side file, line and diff context to AI', () => {
    const onSendToAI = vi.fn();
    const onAddComment = vi.fn();
    render(
      <DiffViewer
        diffText={patch}
        highlight={false}
        onAddComment={onAddComment}
        onSendToAI={onSendToAI}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Add comment on old line 11' }));
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '  Restore this guard  ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send to AI' }));
    expect(onSendToAI).toHaveBeenCalledWith(
      expect.objectContaining({
        filePath: 'src/example.ts',
        hunkIndex: 0,
        line: 11,
        context: expect.stringContaining("-const old = 'Needle';"),
      }),
      'Restore this guard'
    );
    expect(onSendToAI.mock.calls[0][0].context).toContain('Old line 11');
    expect(onAddComment).not.toHaveBeenCalled();
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
  });

  it('supports an AI-only composer and old-side anchoring in split view', () => {
    const onSendToAI = vi.fn();
    render(<DiffViewer diffText={patch} highlight={false} language="zh" onSendToAI={onSendToAI} />);
    fireEvent.click(screen.getByRole('button', { name: '左右对比' }));
    fireEvent.click(screen.getByRole('button', { name: '为旧行 11 添加评论' }));
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '修复此处' } });
    fireEvent.click(screen.getByRole('button', { name: '发给 AI 修复' }));
    expect(onSendToAI).toHaveBeenCalledWith(
      expect.objectContaining({ filePath: 'src/example.ts', line: 11 }),
      '修复此处'
    );
  });

  it('preserves hunk-level comments without inventing a line anchor', () => {
    const onAddComment = vi.fn();
    render(<DiffViewer diffText={patch} highlight={false} onAddComment={onAddComment} />);
    fireEvent.click(screen.getByRole('button', { name: 'Add comment', exact: true }));
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Whole hunk note' } });
    fireEvent.click(screen.getByRole('button', { name: 'Comment' }));
    expect(onAddComment).toHaveBeenCalledWith({ hunkIndex: 0 }, 'Whole hunk note');
  });
});
