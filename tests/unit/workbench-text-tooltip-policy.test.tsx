import { renderToStaticMarkup } from 'react-dom/server';
import { Folder } from 'lucide-react';
import { describe, expect, it, vi } from 'vitest';
import { WorkspaceTabStrip } from '../../src/widgets/codex-shell/ui/WorkspaceTabStrip';
import { WorkspaceAddMenu } from '../../src/widgets/codex-shell/ui/WorkspaceAddMenu';
import { ProgressPopoverSectionView } from '../../src/widgets/codex-shell/ui/ProgressPopoverSectionView';
import { ThreadRow } from '../../src/widgets/codex-shell/ui/ThreadRow';

function nativeHints(markup: string) {
  const container = document.createElement('div');
  container.innerHTML = markup;
  return Array.from(container.querySelectorAll<HTMLElement>('[title]'));
}

const labels = {
  addWorkspaceChanges: 'Changes',
  addWorkspaceSideChat: 'Side chat',
  addWorkspaceFiles: 'Files',
  addWorkspaceItem: 'Add tab',
  close: 'Close tab',
  closeBottomPanel: 'Close panel',
  live: 'Live',
  newWorkspacePreview: 'New preview',
  newWorkspaceTerminal: 'New terminal',
  workspaceMenuCreate: 'Create',
  workspaceMenuOpen: 'Open',
  preview: 'Preview',
  workspace: 'Workspace',
};

describe('Workbench text tooltip policy', () => {
  it('keeps the visible Worktree badge quiet while retaining icon indicators', () => {
    const markup = renderToStaticMarkup(
      <ThreadRow
        session={{
          id: 'thread',
          title: 'Task',
          description: '',
          updatedAt: new Date(0),
          messages: [],
          mode: 'auto',
          worktreeBindingId: 'binding',
          parentSessionId: 'parent',
        }}
        currentSessionId=""
        onSelect={vi.fn()}
        onContextMenu={vi.fn()}
      />
    );
    const container = document.createElement('div');
    container.innerHTML = markup;
    const badge = container.querySelector('[data-sidebar-worktree-badge]');
    expect(badge?.textContent).toBe('Worktree');
    expect(badge?.getAttribute('aria-label')).toBeTruthy();
    expect(badge?.hasAttribute('title')).toBe(false);
    expect(nativeHints(markup).every((element) => !element.textContent?.trim())).toBe(true);
  });

  it('keeps full tab names accessible while restricting tab hints to icon controls', () => {
    const markup = renderToStaticMarkup(
      <WorkspaceTabStrip
        placement="right"
        activeTabId="files"
        visibleTabs={[
          {
            id: 'files',
            view: 'files',
            label: 'Files',
            title: '/full/path',
            icon: Folder,
            isLive: false,
            isOpen: true,
          },
        ]}
        isAddMenuOpen={false}
        isBottomPlacement={false}
        isNewTabPageOpen={false}
        labels={labels}
        canCloseWorkspaceTabs
        onToggleAddMenu={vi.fn()}
        onOpenMenuView={vi.fn()}
        onCreatePreview={vi.fn()}
        onCreatePreviewUrl={vi.fn()}
        onCreateTerminal={vi.fn()}
        onOpenSideChat={vi.fn()}
        onActivateWorkspaceTab={vi.fn()}
        onCloseWorkspaceTab={vi.fn()}
      />
    );
    expect(markup).toContain('aria-label="/full/path"');
    const hints = nativeHints(markup);
    expect(hints.map((element) => element.title)).toContain('Close tab');
    expect(hints.map((element) => element.title)).toContain('Add tab');
    expect(hints.every((element) => !element.textContent?.trim())).toBe(true);
  });

  it('leaves labeled workspace suggestions quiet', () => {
    const markup = renderToStaticMarkup(
      <WorkspaceAddMenu
        isOpen
        isBottomPlacement={false}
        labels={labels}
        suggestedPreviewUrls={['https://example.com/long/path']}
        onOpenView={vi.fn()}
        onCreatePreview={vi.fn()}
        onCreatePreviewUrl={vi.fn()}
        onCreateTerminal={vi.fn()}
        onOpenSideChat={vi.fn()}
      />
    );
    expect(markup).toContain('https://example.com/long/path');
    expect(nativeHints(markup)).toHaveLength(0);
  });

  it('keeps labeled summary actions and subtitle paths quiet', () => {
    const markup = renderToStaticMarkup(
      <ProgressPopoverSectionView
        language="en"
        actionLabelFor={() => 'Open file'}
        handlerForAction={() => vi.fn()}
        section={{
          id: 'progress',
          title: 'Progress',
          rows: [
            {
              id: 'file',
              title: 'main.ts',
              subtitle: '/full/path/main.ts',
              tone: 'complete',
              icon: 'check',
              action: 'file',
            },
          ],
        }}
        showDivider={false}
        collapsible={false}
        isOpen
        onToggle={vi.fn()}
      />
    );
    expect(markup).toContain('main.ts');
    expect(markup).toContain('aria-label="Open file"');
    expect(nativeHints(markup).every((element) => !element.textContent?.trim())).toBe(true);
  });
});
