import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { resolveHeaderControlVisibility } from '../../src/widgets/codex-shell/ui/CodexHeader';
import { ThreadContextMenu } from '../../src/widgets/codex-shell/ui/ThreadContextMenu';
import { ProjectContextMenu } from '../../src/widgets/codex-shell/ui/ProjectContextMenu';
import { SidebarFooter } from '../../src/widgets/codex-shell/ui/SidebarFooter';
import type { AppSettings } from '../../src/types';

vi.mock('../../src/widgets/codex-shell/ui/SidebarActionMenu', () => ({
  SidebarActionMenu: ({
    sections,
  }: {
    sections: Array<{ id: string; items?: Array<{ id: string }> }>;
  }) => (
    <div>
      {sections.flatMap((section) =>
        section.items?.map((item) => <span key={item.id} data-menu-item={item.id} />)
      )}
    </div>
  ),
}));

const restrictedHeader = { progress: false, workspace: false, goal: false } as const;
const t = {
  renameChat: 'Rename',
  deleteChat: 'Delete',
  openProjectFiles: 'Open files',
  removeProject: 'Remove project',
};

describe('product shell header and sidebar visibility', () => {
  it('requires both capability and handler for fixed header controls', () => {
    expect(
      resolveHeaderControlVisibility({
        capabilities: restrictedHeader,
        onToggleProgress: vi.fn(),
        onToggleWorkspace: vi.fn(),
      })
    ).toEqual({ progress: false, workspace: false, goal: false });
    expect(
      resolveHeaderControlVisibility({
        capabilities: { progress: true, workspace: true, goal: true },
      })
    ).toEqual({ progress: false, workspace: false, goal: true });
  });

  it('omits unsupported thread and project actions', () => {
    const thread = renderToStaticMarkup(
      <ThreadContextMenu
        session={{ id: 's1', title: 'Hermes' } as never}
        position={{ x: 0, y: 0 }}
        t={t}
        onClose={vi.fn()}
        onDelete={vi.fn()}
      />
    );
    const project = renderToStaticMarkup(
      <ProjectContextMenu
        project={{ id: 'p1', name: 'repo', rootPath: '/repo' } as never}
        position={{ x: 0, y: 0 }}
        t={t}
        onClose={vi.fn()}
      />
    );

    expect(thread).not.toContain('data-menu-item="rename"');
    expect(thread).toContain('data-menu-item="delete"');
    expect(project).not.toContain('data-menu-item="open-files"');
    expect(project).not.toContain('data-menu-item="remove"');
  });

  it('omits Help when the shell has no real Help surface', () => {
    const html = renderToStaticMarkup(
      <SidebarFooter
        settings={{ language: 'zh', userName: 'User', userAvatar: 'default' } as AppSettings}
        onOpenSettings={vi.fn()}
        onOpenAppearanceSettings={vi.fn()}
      />
    );
    expect(html).not.toContain('帮助与关于');
  });
});
