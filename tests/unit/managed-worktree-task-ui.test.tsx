import type { ComponentProps } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { act, create, type RenderedTree } from '../helpers/render-tree';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatSession, ProjectItem } from '../../src/entities/session';
import type { AppSettings } from '../../src/types';
import { useSidebarStore } from '../../src/widgets/codex-shell/model/useSidebarStore';
import { useAppStore } from '../../src/stores/useAppStore';
import { ProjectContextMenu } from '../../src/widgets/codex-shell/ui/ProjectContextMenu';
import { ProjectGroup } from '../../src/widgets/codex-shell/ui/ProjectGroup';
import { SidebarContent } from '../../src/widgets/codex-shell/ui/SidebarContent';
import { ThreadContextMenu } from '../../src/widgets/codex-shell/ui/ThreadContextMenu';
import { ThreadRow } from '../../src/widgets/codex-shell/ui/ThreadRow';
import { useOriaCoreManagedWorktreeTasks } from '../../src/modules/oria-shell/hooks/useOriaCoreManagedWorktreeTasks';
import { consumeOriaCoreWorktreeReconcile } from '../../src/modules/oria-shell/hooks/useOriaCoreManagedWorktreeTasks';
import { ConfirmDialog } from '../../src/shared/ui/ConfirmDialog';

vi.mock('react-dom', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-dom')>();
  const patched = {
    ...actual,
    createPortal: (node: React.ReactNode) => node,
  };
  return { ...patched, default: patched };
});

vi.mock('../../src/widgets/codex-shell/ui/SidebarActionMenu', () => ({
  SidebarActionMenu: ({
    sections,
  }: {
    sections: Array<
      | { id: string; type: 'separator' }
      | {
          id: string;
          items: Array<{ id: string; label: string; disabled?: boolean; shortcut?: string }>;
        }
    >;
  }) => (
    <div data-sidebar-action-menu-stub>
      {sections.flatMap((section) =>
        'items' in section
          ? section.items.map((item) => (
              <span
                key={item.id}
                data-menu-item={item.id}
                data-menu-item-disabled={item.disabled ? 'true' : 'false'}
                data-menu-item-shortcut={item.shortcut}
              >
                {item.label}
              </span>
            ))
          : []
      )}
    </div>
  ),
}));

const noOp = () => undefined;
const project: ProjectItem = {
  id: 'project-main',
  name: 'New CC',
  rootPath: '/repo/new-cc',
  description: '',
  createdAt: new Date('2026-07-29T00:00:00Z'),
  updatedAt: new Date('2026-07-29T00:00:00Z'),
};

function session(overrides: Partial<ChatSession> = {}): ChatSession {
  return {
    id: 'session-worktree',
    title: 'Worktree task',
    description: '',
    updatedAt: new Date('2026-07-29T00:00:00Z'),
    messages: [],
    mode: 'act',
    projectId: project.id,
    workspaceKind: 'project',
    workspaceRoot: '/managed/binding-1',
    worktreeBindingId: 'binding-1',
    ...overrides,
  };
}

describe('managed worktree task UI', () => {
  let renderer: RenderedTree | undefined;

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  });

  afterEach(() => {
    act(() => renderer?.unmount());
    renderer = undefined;
    useAppStore.getState().updateSettings({ skillCreationMode: 'auto' });
    vi.useRealTimers();
    vi.unstubAllGlobals();
    useSidebarStore.setState({
      collapsedGroups: {},
      collapsedSections: {},
      organizeMode: 'projects',
      activityFilter: 'all',
      isActivityMode: false,
      chatSearchOpen: false,
    });
  });

  it.each(['auto', 'curated'] as const)(
    'creates a %s task from the exact project ref, ignores duplicate clicks, refreshes, then activates the returned public task',
    async (mode) => {
      useAppStore.getState().updateSettings({ skillCreationMode: mode });
      let finish!: (value: PublicOriaCoreWorktreeTaskResult) => void;
      const createTask = vi.fn().mockReturnValue(
        new Promise<PublicOriaCoreWorktreeTaskResult>((resolve) => {
          finish = resolve;
        })
      );
      const refreshSessions = vi.fn().mockResolvedValue(undefined);
      const refreshProjects = vi.fn().mockResolvedValue(undefined);
      const activateSession = vi.fn().mockResolvedValue(undefined);
      vi.stubGlobal('window', {
        electronAPI: { worktree: { oriaCore: { create: createTask } } },
      });
      let latest!: ReturnType<typeof useOriaCoreManagedWorktreeTasks>;
      function Harness() {
        latest = useOriaCoreManagedWorktreeTasks({
          refreshSessions,
          refreshProjects,
          activateSession,
          reportError: vi.fn(),
        });
        return null;
      }
      await act(async () => {
        renderer = create(<Harness />);
      });
      const exactProject = {
        ...project,
        profile: 'work',
        isAuto: true,
        id: '/repo/new-cc',
      };
      let first!: Promise<boolean>;
      let duplicate!: Promise<boolean>;
      await act(async () => {
        first = latest.createTask(exactProject);
        duplicate = latest.createTask(exactProject);
        await Promise.resolve();
      });
      expect(createTask).toHaveBeenCalledTimes(1);
      expect(createTask).toHaveBeenCalledWith({
        id: '/repo/new-cc',
        path: '/repo/new-cc',
        profile: 'work',
        isAuto: true,
        ...(mode === 'curated' ? { skillCreationMode: 'curated' } : {}),
      });
      expect(await duplicate).toBe(false);

      finish({ ok: true, publicSessionId: 'public-new' });
      await act(async () => {
        expect(await first).toBe(true);
      });
      expect(refreshSessions).toHaveBeenCalledOnce();
      expect(refreshProjects).toHaveBeenCalledOnce();
      expect(activateSession).toHaveBeenCalledWith('public-new');
    }
  );

  it('sends structured partial cleanup into the shared Hermes error rail', async () => {
    const reportError = vi.fn();
    vi.stubGlobal('window', {
      electronAPI: {
        worktree: {
          oriaCore: {
            create: vi.fn().mockResolvedValue({
              ok: false,
              reason: 'partial-cleanup',
              error: 'Worktree removed; task record remains and can be retried.',
              worktreeRemoved: true,
            }),
          },
        },
      },
    });
    let latest!: ReturnType<typeof useOriaCoreManagedWorktreeTasks>;
    function Harness() {
      latest = useOriaCoreManagedWorktreeTasks({
        refreshSessions: vi.fn(),
        refreshProjects: vi.fn(),
        activateSession: vi.fn(),
        reportError,
      });
      return null;
    }
    await act(async () => {
      renderer = create(<Harness />);
    });
    await act(async () => {
      await latest.createTask(project);
    });

    expect(reportError).toHaveBeenCalledWith(
      'Worktree removed; task record remains and can be retried.'
    );
  });

  it('requires the dedicated managed-worktree deletion confirmation before calling delete', async () => {
    const deleteTask = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal('window', {
      electronAPI: { worktree: { oriaCore: { delete: deleteTask } } },
    });
    let latest!: ReturnType<typeof useOriaCoreManagedWorktreeTasks>;
    function Harness() {
      latest = useOriaCoreManagedWorktreeTasks({
        refreshSessions: vi.fn(),
        refreshProjects: vi.fn(),
        activateSession: vi.fn(),
        reportError: vi.fn(),
      });
      return null;
    }
    await act(async () => {
      renderer = create(<Harness />);
    });
    act(() => latest.requestDelete('public-1', 'binding-1'));
    expect(latest.pendingDelete).toEqual({ sessionId: 'public-1', bindingId: 'binding-1' });
    expect(deleteTask).not.toHaveBeenCalled();

    await act(async () => {
      await latest.confirmDelete();
    });
    expect(deleteTask).toHaveBeenCalledWith({ sessionId: 'public-1', bindingId: 'binding-1' });
  });

  it('recovers the managed deletion confirmation after task-active and keeps the error dismissible', async () => {
    const reportError = vi.fn();
    let resolveDelete!: (result: { ok: false; reason: string }) => void;
    vi.stubGlobal('document', {
      activeElement: null,
      body: {},
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    });
    vi.stubGlobal('window', {
      electronAPI: {
        worktree: {
          oriaCore: {
            delete: vi.fn().mockImplementation(
              () =>
                new Promise<{ ok: false; reason: string }>((resolve) => {
                  resolveDelete = resolve;
                })
            ),
          },
        },
      },
    });
    let latest!: ReturnType<typeof useOriaCoreManagedWorktreeTasks>;
    function Harness() {
      latest = useOriaCoreManagedWorktreeTasks({
        refreshSessions: vi.fn(),
        refreshProjects: vi.fn(),
        activateSession: vi.fn(),
        reportError,
      });
      return latest.pendingDelete ? (
        <ConfirmDialog
          message="Delete managed task?"
          confirmLabel="Delete task"
          onConfirm={latest.confirmDelete}
          onCancel={latest.cancelDelete}
        />
      ) : null;
    }
    act(() => {
      renderer = create(<Harness />);
    });
    act(() => latest.requestDelete('public-active', 'binding-active'));

    const button = (label: string) =>
      renderer!.root
        .findAllByType('button')
        .find((candidate) => candidate.children.includes(label))!;
    await act(async () => {
      button('Delete task').props.onClick();
      await Promise.resolve();
    });

    await act(async () => {
      resolveDelete({ ok: false, reason: 'task-active' });
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(reportError).toHaveBeenLastCalledWith(
      'Oria Core worktree operation failed: task-active.'
    );
    expect(latest.pendingDelete).toEqual({
      sessionId: 'public-active',
      bindingId: 'binding-active',
    });
    expect(button('Delete task').props.disabled).toBe(false);
    expect(button('Cancel').props.disabled).toBe(false);

    await act(async () => {
      button('Cancel').props.onClick();
      await Promise.resolve();
    });
    expect(latest.pendingDelete).toBeNull();
  });

  it('keeps healthy ready owner bindings when reconcile reports cleanup failure and surfaces its reason', () => {
    const reportError = vi.fn();
    const bindings = consumeOriaCoreWorktreeReconcile(
      {
        ok: false,
        reason: 'cleanup-failed',
        bindings: [
          {
            id: 'binding-ready',
            worktreeRoot: '/managed/ready',
            branch: 'codex/task-ready',
            state: 'ready',
            owner: { profile: 'work', storedSessionId: 'stored-ready' },
            project: { profile: 'work', projectId: 'p_work' },
          },
          {
            id: 'binding-dirty',
            worktreeRoot: '/managed/dirty',
            branch: 'codex/task-dirty',
            state: 'dirty',
            owner: { profile: 'work', storedSessionId: 'stored-dirty' },
          },
        ],
      },
      reportError
    );

    expect(bindings).toEqual([
      {
        bindingId: 'binding-ready',
        owner: { profile: 'work', storedSessionId: 'stored-ready' },
      },
    ]);
    expect(reportError).toHaveBeenCalledWith('cleanup-failed');
  });

  it.each([
    ['en', 'Worktree', 'Managed worktree task'],
    ['zh', 'Worktree', '受管 Worktree 任务'],
  ] as const)(
    'shows a visible and accessible worktree badge in %s',
    (language, label, ariaLabel) => {
      const html = renderToStaticMarkup(
        <ThreadRow
          {...({
            session: session(),
            currentSessionId: 'other',
            language,
            onSelect: noOp,
            onContextMenu: noOp,
          } as unknown as ComponentProps<typeof ThreadRow>)}
        />
      );

      expect(html).toContain('data-sidebar-worktree-badge');
      expect(html).toContain(label);
      expect(html).toContain(`aria-label="${ariaLabel}"`);
    }
  );

  it('keeps the worktree badge off ordinary project tasks', () => {
    const html = renderToStaticMarkup(
      <ThreadRow
        {...({
          session: session({ worktreeBindingId: undefined, workspaceRoot: project.rootPath }),
          currentSessionId: 'other',
          language: 'en',
          onSelect: noOp,
          onContextMenu: noOp,
        } as unknown as ComponentProps<typeof ThreadRow>)}
      />
    );

    expect(html).not.toContain('data-sidebar-worktree-badge');
  });

  it('keeps the worktree action out of project-row hover actions', () => {
    const html = renderToStaticMarkup(
      <ProjectGroup
        {...({
          project,
          sessions: [session()],
          currentSessionId: 'other',
          settings: { language: 'en' } as AppSettings,
          onSelectProject: noOp,
          onProjectContextMenu: noOp,
          onCreateProjectSession: noOp,
          onSelect: noOp,
          onContextMenu: noOp,
        } as unknown as ComponentProps<typeof ProjectGroup>)}
      />
    );

    expect(html).not.toContain('data-sidebar-create-worktree');
    expect(html).not.toContain('New task in worktree');
    expect(html).toContain('w-[72px]');
  });

  it('propagates the project worktree action through the sidebar content boundary', () => {
    const html = renderToStaticMarkup(
      <SidebarContent
        {...({
          sessions: [session()],
          projects: [project],
          currentSessionId: 'other',
          settings: { language: 'zh' } as AppSettings,
          onSelect: noOp,
          onNew: noOp,
          onContextMenu: noOp,
          onProjectContextMenu: noOp,
          onSelectProject: noOp,
          onCreateProject: noOp,
        } as unknown as ComponentProps<typeof SidebarContent>)}
      />
    );

    expect(html).not.toContain('data-sidebar-create-worktree');
  });

  it('offers the worktree task action in the project context menu', () => {
    const html = renderToStaticMarkup(
      <ProjectContextMenu
        {...({
          project,
          position: { x: 10, y: 10 },
          t: {
            newChatInWorkspace: 'New chat in this project',
            newTaskInWorktree: 'New task in worktree',
          },
          onClose: noOp,
          onNewThread: noOp,
          onNewWorktreeTask: noOp,
        } as unknown as ComponentProps<typeof ProjectContextMenu>)}
      />
    );

    expect(html).toContain('data-menu-item="new-worktree-task"');
    expect(html).toContain('New task in worktree');
  });

  it('omits duplicate for a worktree-owned task', () => {
    const html = renderToStaticMarkup(
      <ThreadContextMenu
        {...({
          session: session(),
          position: { x: 10, y: 10 },
          t: {
            duplicateThread: 'Duplicate thread',
            duplicateWorktreeUnavailable: 'Worktree tasks cannot be duplicated',
            renameChat: 'Rename thread',
            deleteChat: 'Delete thread',
          },
          onClose: noOp,
          onRename: noOp,
          onDelete: noOp,
          onDuplicateThread: noOp,
        } as unknown as ComponentProps<typeof ThreadContextMenu>)}
      />
    );

    expect(html).not.toContain('data-menu-item="duplicate-thread"');
    expect(html).not.toContain('Duplicate thread');
    expect(html).not.toContain('Worktree tasks cannot be duplicated');
  });

  it('does not advertise rename or archive shortcuts that are not registered commands', () => {
    const threadHtml = renderToStaticMarkup(
      <ThreadContextMenu
        {...({
          session: session(),
          position: { x: 10, y: 10 },
          t: { renameChat: 'Rename', archiveChat: 'Archive', deleteChat: 'Delete' },
          onClose: noOp,
          onRename: noOp,
          onArchive: noOp,
          onDelete: noOp,
        } as unknown as ComponentProps<typeof ThreadContextMenu>)}
      />
    );
    const projectHtml = renderToStaticMarkup(
      <ProjectContextMenu
        {...({
          project,
          position: { x: 10, y: 10 },
          t: { renameProject: 'Rename project', removeProject: 'Remove project' },
          onClose: noOp,
          onRename: noOp,
          onRemove: noOp,
        } as unknown as ComponentProps<typeof ProjectContextMenu>)}
      />
    );

    expect(threadHtml).not.toContain('data-menu-item-shortcut="⌘R"');
    expect(threadHtml).not.toContain('data-menu-item-shortcut="⌘E"');
    expect(projectHtml).not.toContain('data-menu-item-shortcut="⌘R"');
  });
});
