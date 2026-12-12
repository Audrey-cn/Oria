import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ChangesFileNavigator } from '../../src/widgets/detail-panel/ui/tabs/ChangesFileNavigator';
import type { ChangedFileItem } from '../../src/widgets/detail-panel/ui/tabs/changes-parsers';
import { buildFileTree } from '../../src/widgets/detail-panel/ui/tabs/changes-tree';
import { changesTabCopy } from '../../src/widgets/detail-panel/ui/tabs/changes-types';

const files: ChangedFileItem[] = [
  { filePath: 'src/deep/alpha.ts', kind: 'modified', status: 'pending', raw: '' },
  { filePath: 'src/deep/alpha-new.ts', kind: 'added', status: 'pending', raw: '' },
  { filePath: 'src/other.ts', kind: 'modified', status: 'pending', raw: '' },
  { filePath: 'docs/README.md', kind: 'untracked', status: 'pending', raw: '' },
];

function navigatorProps(
  overrides: Partial<ComponentProps<typeof ChangesFileNavigator>> = {}
): ComponentProps<typeof ChangesFileNavigator> {
  return {
    changedFiles: files,
    fileTree: buildFileTree(files),
    viewMode: 'list',
    expandedDirs: new Set(['src', 'src/deep']),
    changeCounts: { modified: 2, added: 1, deleted: 0, renamed: 0, untracked: 1 },
    changeKindLabels: changesTabCopy.en,
    reviewPosition: 1,
    language: 'en',
    t: changesTabCopy.en,
    onSetViewMode: vi.fn(),
    onToggleDir: vi.fn(),
    onSelectChangeFile: vi.fn(),
    onAccept: vi.fn(),
    onRevert: vi.fn(),
    ...overrides,
  };
}

afterEach(cleanup);

describe.each(['list', 'tree'] as const)('Changes file navigator in %s view', (viewMode) => {
  it('combines a case-insensitive filename filter with a kind and clears the kind on second click', () => {
    render(<ChangesFileNavigator {...navigatorProps({ viewMode })} />);

    fireEvent.change(screen.getByRole('textbox', { name: 'Filter files' }), {
      target: { value: 'ALPHA' },
    });
    expect(screen.getByText('src/deep/alpha.ts')).toBeTruthy();
    expect(screen.getByText('src/deep/alpha-new.ts')).toBeTruthy();
    expect(screen.queryByText('src/other.ts')).toBeNull();

    const modified = screen.getByRole('button', { name: 'Modified 2' });
    fireEvent.click(modified);
    expect(modified.getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByText('src/deep/alpha.ts')).toBeTruthy();
    expect(screen.queryByText('src/deep/alpha-new.ts')).toBeNull();

    fireEvent.click(modified);
    expect(modified.getAttribute('aria-pressed')).toBe('false');
    expect(screen.getByText('src/deep/alpha-new.ts')).toBeTruthy();
    expect(screen.queryByText('src/other.ts')).toBeNull();
  });

  it('keeps filters available when no file matches and resets both with Clear filters', () => {
    render(<ChangesFileNavigator {...navigatorProps({ viewMode })} />);
    fireEvent.click(screen.getByRole('button', { name: 'Added 1' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Filter files' }), {
      target: { value: 'missing.ts' },
    });

    expect(screen.getByRole('status').textContent).toContain('No matching files');
    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect((screen.getByRole('textbox', { name: 'Filter files' }) as HTMLInputElement).value).toBe(
      ''
    );
    expect(screen.getByRole('button', { name: 'Added 1' }).getAttribute('aria-pressed')).toBe(
      'false'
    );
    expect(screen.getByText('src/other.ts')).toBeTruthy();
  });

  it('stages, unstages and discards exact files without selecting or opening them', () => {
    const props = navigatorProps({
      viewMode,
      workspaceChanges: true,
      stagedFilePaths: new Set(['src/deep/alpha.ts']),
      unstagedFilePaths: new Set(['src/deep/alpha.ts', 'src/deep/alpha-new.ts', 'src/other.ts']),
      onStageFile: vi.fn(),
      onUnstageFile: vi.fn(),
    });
    const { container } = render(<ChangesFileNavigator {...props} />);

    fireEvent.click(screen.getByRole('button', { name: 'Stage in git src/deep/alpha.ts' }));
    fireEvent.click(screen.getByRole('button', { name: 'Unstage src/deep/alpha.ts' }));
    fireEvent.click(screen.getByRole('button', { name: 'Discard src/deep/alpha.ts' }));
    expect(props.onStageFile).toHaveBeenCalledWith('src/deep/alpha.ts');
    expect(props.onUnstageFile).toHaveBeenCalledWith('src/deep/alpha.ts');
    expect(props.onRevert).toHaveBeenCalledWith('src/deep/alpha.ts');
    expect(props.onSelectChangeFile).not.toHaveBeenCalled();
    expect(props.onAccept).not.toHaveBeenCalled();
    expect(container.querySelector('button button, [role="button"] button')).toBeNull();

    fireEvent.click(screen.getByText('src/deep/alpha.ts'));
    expect(props.onSelectChangeFile).toHaveBeenCalledWith('src/deep/alpha.ts');
  });

  it('disables workspace quick actions while busy and keeps file selection available', () => {
    const props = navigatorProps({
      viewMode,
      workspaceChanges: true,
      busy: true,
      stagedFilePaths: new Set(['src/deep/alpha.ts']),
      unstagedFilePaths: new Set(['src/deep/alpha.ts']),
      onStageFile: vi.fn(),
      onUnstageFile: vi.fn(),
    });
    render(<ChangesFileNavigator {...props} />);

    const stage = screen.getByRole('button', { name: 'Stage in git src/deep/alpha.ts' });
    const unstage = screen.getByRole('button', { name: 'Unstage src/deep/alpha.ts' });
    const discard = screen.getByRole('button', { name: 'Discard src/deep/alpha.ts' });
    expect(stage.hasAttribute('disabled')).toBe(true);
    expect(unstage.hasAttribute('disabled')).toBe(true);
    expect(discard.hasAttribute('disabled')).toBe(true);
    fireEvent.click(stage);
    fireEvent.click(unstage);
    fireEvent.click(discard);
    expect(props.onStageFile).not.toHaveBeenCalled();
    expect(props.onUnstageFile).not.toHaveBeenCalled();
    expect(props.onRevert).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('src/deep/alpha.ts'));
    expect(props.onSelectChangeFile).toHaveBeenCalledWith('src/deep/alpha.ts');
  });

  it('preserves review actions outside workspace mode without exposing Git actions', () => {
    const props = navigatorProps({ viewMode, onStageFile: vi.fn(), onUnstageFile: vi.fn() });
    render(<ChangesFileNavigator {...props} />);
    expect(screen.queryByRole('button', { name: /Stage in git/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Revert src/deep/alpha.ts' }));
    expect(props.onRevert).toHaveBeenCalledWith('src/deep/alpha.ts');
    expect(props.onSelectChangeFile).not.toHaveBeenCalled();
  });
});

describe('Changes file navigator tree state', () => {
  it('retains matching ancestors and temporarily reveals results without changing saved expansion', () => {
    const props = navigatorProps({ viewMode: 'tree' });
    render(<ChangesFileNavigator {...props} />);
    expect(screen.queryByText('docs/README.md')).toBeNull();

    fireEvent.change(screen.getByRole('textbox', { name: 'Filter files' }), {
      target: { value: 'readme' },
    });
    expect(screen.getByRole('button', { name: 'docs' })).toBeTruthy();
    expect(screen.getByText('docs/README.md')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'src' })).toBeNull();
    expect(props.onToggleDir).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'docs' }));
    expect(screen.queryByText('docs/README.md')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'docs' }));
    expect(screen.getByText('docs/README.md')).toBeTruthy();
    expect(props.onToggleDir).not.toHaveBeenCalled();

    fireEvent.change(screen.getByRole('textbox', { name: 'Filter files' }), {
      target: { value: '' },
    });
    expect(screen.queryByText('docs/README.md')).toBeNull();
    expect(screen.getByText('src/deep/alpha.ts')).toBeTruthy();
    expect([...props.expandedDirs]).toEqual(['src', 'src/deep']);
  });

  it('offers unstage rather than stage for staged-only paths', () => {
    render(
      <ChangesFileNavigator
        {...navigatorProps({
          workspaceChanges: true,
          stagedFilePaths: new Set(['src/deep/alpha.ts']),
          onStageFile: vi.fn(),
          onUnstageFile: vi.fn(),
        })}
      />
    );
    expect(screen.getByRole('button', { name: 'Unstage src/deep/alpha.ts' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Stage in git src/deep/alpha.ts' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Stage in git src/other.ts' })).toBeTruthy();
  });
});
