import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import {
  TurnDiffCard,
  splitTurnDiffFiles,
  TURN_DIFF_COLLAPSED_FILE_LIMIT,
} from '../../src/modules/chat-shell/components/TurnDiffCard';
import type { DiffSummary, DiffSummaryFile } from '../../src/entities/run';

function files(count: number): DiffSummaryFile[] {
  return Array.from({ length: count }, (_, index) => ({
    path: `src/file-${index + 1}.ts`,
    kind: 'modified',
    additions: index + 1,
    deletions: index,
  }));
}

const changes: DiffSummary = {
  fileCount: 4,
  additions: 10,
  deletions: 6,
  hasChanges: true,
  files: files(4),
};

describe('splitTurnDiffFiles (Codex yk=3 fold threshold)', () => {
  it('shows all files when under the threshold', () => {
    const result = splitTurnDiffFiles(files(2), false);
    expect(result.shown).toHaveLength(2);
    expect(result.hiddenCount).toBe(0);
  });

  it('shows exactly three files at the threshold', () => {
    const result = splitTurnDiffFiles(files(3), false);
    expect(result.shown).toHaveLength(3);
    expect(result.hiddenCount).toBe(0);
  });

  it('hides the extra files beyond the threshold', () => {
    const result = splitTurnDiffFiles(files(5), false);
    expect(result.shown).toHaveLength(TURN_DIFF_COLLAPSED_FILE_LIMIT);
    expect(result.hiddenCount).toBe(2);
  });

  it('shows everything when expanded', () => {
    const result = splitTurnDiffFiles(files(5), true);
    expect(result.shown).toHaveLength(5);
    expect(result.hiddenCount).toBe(0);
  });
});

describe('TurnDiffCard rendering (Codex ak card mirror)', () => {
  afterEach(cleanup);

  it('expands the compact summary to show all changed files and collapses it again', () => {
    const { container } = render(
      <TurnDiffCard changes={changes} language="zh" stepIds={['step-1']} />
    );

    const card = container.querySelector('[data-turn-diff-card]');
    expect(card?.getAttribute('data-turn-diff-state')).toBe('completed');
    const summary = screen.getByRole('button', { name: '审查已更改的文件' });
    expect(summary.textContent).toContain('已编辑 4 个文件');
    expect(screen.getByRole('button', { name: '审核' })).toBeTruthy();
    const fileButtons = () => screen.queryAllByRole('button', { name: /file-\d+\.ts/ });
    expect(fileButtons()).toHaveLength(0);

    fireEvent.click(summary);
    const rows = fileButtons();
    expect(rows).toHaveLength(changes.files.length);
    changes.files.forEach((file, index) => expect(rows[index].textContent).toContain(file.path));

    fireEvent.click(summary);
    expect(fileButtons()).toHaveLength(0);
  });

  it('renders the single-file title with the basename and no file rows', () => {
    const html = renderToStaticMarkup(
      <TurnDiffCard
        changes={{ ...changes, fileCount: 1, files: files(1) }}
        language="zh"
        stepIds={['step-1']}
      />
    );

    expect(html).toContain('已编辑 file-1.ts');
    expect(html).not.toContain('src/'); // no file rows for a single-file card
    expect(html).not.toContain('再显示');
    expect(html).toContain('data-turn-diff-state="completed"');
  });

  it('honors the honest gap: no undo / reapply buttons are bound', () => {
    const html = renderToStaticMarkup(
      <TurnDiffCard changes={changes} language="zh" stepIds={['step-1']} />
    );

    expect(html).not.toContain('撤销');
    expect(html).not.toContain('重新应用');
  });

  it('renders the English edited-many title', () => {
    const html = renderToStaticMarkup(
      <TurnDiffCard changes={changes} language="en" stepIds={['step-1']} />
    );

    expect(html).toContain('Edited 4 files');
    expect(html).toContain('Review');
  });
});
