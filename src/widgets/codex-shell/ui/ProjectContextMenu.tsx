import {
  Copy,
  FilePenLine,
  FolderOpen,
  GitFork,
  Pencil,
  Terminal,
  Trash2,
  Type,
} from 'lucide-react';
import { SidebarActionMenu } from './SidebarActionMenu';
import type { ProjectItem } from '../../../entities/session';

interface ProjectContextMenuProps {
  project: ProjectItem;
  position: { x: number; y: number };
  t: Record<string, string>;
  onClose: () => void;
  onNewThread?: (project: ProjectItem) => void;
  onNewWorktreeTask?: (project: ProjectItem) => void;
  isCreatingWorktree?: boolean;
  onOpenFiles?: (project: ProjectItem) => void;
  onOpenTerminal?: (project: ProjectItem) => void;
  onCopyPath?: (project: ProjectItem) => void;
  onCopyName?: (project: ProjectItem) => void;
  onRename?: (project: ProjectItem) => void;
  onRemove?: (project: ProjectItem) => void;
}

export function ProjectContextMenu({
  project,
  position,
  t,
  onClose,
  onNewThread,
  onNewWorktreeTask,
  isCreatingWorktree = false,
  onOpenFiles,
  onOpenTerminal,
  onCopyPath,
  onCopyName,
  onRename,
  onRemove,
}: ProjectContextMenuProps) {
  return (
    <SidebarActionMenu
      position={position}
      onClose={onClose}
      sections={[
        {
          id: 'primary',
          items: [
            ...(onNewThread
              ? [
                  {
                    id: 'new-thread',
                    label: t.newChatInWorkspace,
                    icon: FilePenLine,
                    onSelect: () => onNewThread(project),
                  },
                ]
              : []),
            ...(onNewWorktreeTask
              ? [
                  {
                    id: 'new-worktree-task',
                    label: t.newTaskInWorktree,
                    icon: GitFork,
                    disabled: isCreatingWorktree,
                    onSelect: () => onNewWorktreeTask(project),
                  },
                ]
              : []),
            ...(onOpenFiles
              ? [
                  {
                    id: 'open-files',
                    label: t.openProjectFiles,
                    icon: FolderOpen,
                    onSelect: () => onOpenFiles(project),
                  },
                ]
              : []),
            ...(onOpenTerminal
              ? [
                  {
                    id: 'open-terminal',
                    label: t.openWorkspaceTerminal,
                    icon: Terminal,
                    onSelect: () => onOpenTerminal(project),
                  },
                ]
              : []),
          ],
        },
        { id: 'copy-separator', type: 'separator' },
        {
          id: 'copy',
          items: [
            ...(onCopyPath
              ? [
                  {
                    id: 'copy-path',
                    label: t.copyProjectPath,
                    icon: Copy,
                    onSelect: () => onCopyPath(project),
                  },
                ]
              : []),
            ...(onCopyName
              ? [
                  {
                    id: 'copy-name',
                    label: t.copyProjectName,
                    icon: Type,
                    onSelect: () => onCopyName(project),
                  },
                ]
              : []),
          ],
        },
        { id: 'edit-separator', type: 'separator' },
        {
          id: 'edit',
          items: [
            ...(onRename
              ? [
                  {
                    id: 'rename',
                    label: t.renameProject,
                    icon: Pencil,
                    closeOnSelect: false,
                    onSelect: () => {
                      onClose();
                      onRename(project);
                    },
                  },
                ]
              : []),
            ...(onRemove
              ? [
                  {
                    id: 'remove',
                    label: t.removeProject,
                    icon: Trash2,
                    danger: true,
                    onSelect: () => onRemove(project),
                  },
                ]
              : []),
          ],
        },
      ]}
    />
  );
}
