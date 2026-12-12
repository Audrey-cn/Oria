import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { TurnDiffSummaryCard } from '../../src/modules/chat-shell/components/TurnDiffSummaryCard';
import type { DiffSummary } from '../../src/entities/run';

describe('TurnDiffSummaryCard', () => {
  const mockNavigate = vi.fn();
  const mockRevert = vi.fn();

  const singleFileChange: DiffSummary = {
    fileCount: 1,
    additions: 53,
    deletions: 5,
    hasChanges: true,
    files: [
      {
        path: 'src/app.mjs',
        kind: 'modified',
        additions: 53,
        deletions: 5,
      },
    ],
  };

  const multiFileChange: DiffSummary = {
    fileCount: 5,
    additions: 483,
    deletions: 143,
    hasChanges: true,
    files: [
      { path: 'src/app.mjs', kind: 'modified', additions: 53, deletions: 5 },
      { path: 'src/utils.ts', kind: 'modified', additions: 120, deletions: 30 },
      { path: 'src/config.json', kind: 'added', additions: 50, deletions: 0 },
      { path: 'tests/app.test.ts', kind: 'modified', additions: 200, deletions: 100 },
      { path: 'README.md', kind: 'modified', additions: 60, deletions: 8 },
    ],
  };

  it('renders single file change in English', () => {
    const { container } = render(
      <TurnDiffSummaryCard
        changes={singleFileChange}
        language="en"
        onNavigateWorkspace={mockNavigate}
      />
    );

    expect(container.textContent).toContain('Edited');
    expect(container.textContent).toContain('app.mjs');
    expect(container.textContent).toContain('Review');
  });

  it('renders single file change in Chinese', () => {
    const { container } = render(
      <TurnDiffSummaryCard
        changes={singleFileChange}
        language="zh"
        onNavigateWorkspace={mockNavigate}
      />
    );

    expect(container.textContent).toContain('已编辑');
    expect(container.textContent).toContain('app.mjs');
    expect(container.textContent).toContain('审核');
  });

  it('renders multiple files change in English', () => {
    const { container } = render(
      <TurnDiffSummaryCard
        changes={multiFileChange}
        language="en"
        onNavigateWorkspace={mockNavigate}
      />
    );

    expect(container.textContent).toContain('Edited 5 files');
    expect(container.textContent).toContain('Review');
  });

  it('renders multiple files change in Chinese', () => {
    const { container } = render(
      <TurnDiffSummaryCard
        changes={multiFileChange}
        language="zh"
        onNavigateWorkspace={mockNavigate}
      />
    );

    expect(container.textContent).toContain('已编辑 5 个文件');
    expect(container.textContent).toContain('审核');
  });

  it('shows Undo button when onRevert is provided', () => {
    const { container } = render(
      <TurnDiffSummaryCard
        changes={singleFileChange}
        language="en"
        onNavigateWorkspace={mockNavigate}
        onRevert={mockRevert}
      />
    );

    expect(container.textContent).toContain('Undo');
  });

  it('does not show Undo button when onRevert is not provided', () => {
    const { container } = render(
      <TurnDiffSummaryCard
        changes={singleFileChange}
        language="en"
        onNavigateWorkspace={mockNavigate}
      />
    );

    expect(container.textContent).not.toContain('Undo');
  });

  it('calls onNavigateWorkspace when Review button is clicked', async () => {
    const user = userEvent.setup();
    render(
      <TurnDiffSummaryCard
        changes={singleFileChange}
        language="en"
        onNavigateWorkspace={mockNavigate}
      />
    );

    await user.click(screen.getByText('Review'));
    expect(mockNavigate).toHaveBeenCalledWith(
      expect.objectContaining({
        view: 'changes',
        source: 'task-outcome',
      })
    );
  });

  it('calls onRevert when Undo button is clicked', async () => {
    const user = userEvent.setup();
    render(
      <TurnDiffSummaryCard
        changes={singleFileChange}
        language="en"
        onNavigateWorkspace={mockNavigate}
        onRevert={mockRevert}
      />
    );

    await user.click(screen.getByText(/Undo/));
    expect(mockRevert).toHaveBeenCalled();
  });

  it('expands file list when chevron is clicked', async () => {
    const user = userEvent.setup();
    const { container } = render(
      <TurnDiffSummaryCard
        changes={multiFileChange}
        language="en"
        onNavigateWorkspace={mockNavigate}
      />
    );

    // Initially collapsed
    expect(container.textContent).not.toContain('utils.ts');

    // Click chevron to expand
    const chevron = screen.getByRole('button', { expanded: false });
    await user.click(chevron);

    // Now expanded
    expect(container.textContent).toContain('utils.ts');
    expect(container.textContent).toContain('config.json');
  });

  it('shows diff stats when available', () => {
    const { container } = render(
      <TurnDiffSummaryCard
        changes={multiFileChange}
        language="en"
        onNavigateWorkspace={mockNavigate}
      />
    );

    const element = container.querySelector('[data-turn-diff-summary-card]');
    expect(element).toBeTruthy();
  });

  it('opens specific file when file row is clicked', async () => {
    const user = userEvent.setup();
    render(
      <TurnDiffSummaryCard
        changes={multiFileChange}
        language="en"
        onNavigateWorkspace={mockNavigate}
      />
    );

    // Expand list
    const chevron = screen.getByRole('button', { expanded: false });
    await user.click(chevron);

    // Click specific file
    await user.click(screen.getByText('utils.ts'));
    expect(mockNavigate).toHaveBeenCalledWith(
      expect.objectContaining({
        view: 'changes',
        source: 'task-outcome',
      })
    );
  });
});
