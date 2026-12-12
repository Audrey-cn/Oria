import {
  Archive,
  BellDot,
  Copy,
  ExternalLink,
  FolderInput,
  History,
  Link,
  ListTree,
  Pencil,
  Pin,
  Share2,
  Trash2,
  Terminal,
} from 'lucide-react';
import { useState } from 'react';
import { InlineEdit } from '../../../shared/ui/InlineEdit';
import { SidebarActionMenu, type SidebarActionMenuSection } from './SidebarActionMenu';
import type { ChatSession, ProjectItem } from '../../../entities/session';

interface ThreadContextMenuProps {
  session: ChatSession;
  position: { x: number; y: number };
  t: Record<string, string>;
  onClose: () => void;
  onPin?: (id: string) => void;
  onRename?: (id: string, title: string) => void;
  onArchive?: (id: string) => void;
  onDelete?: (id: string) => void;
  onMarkUnread?: (id: string) => void;
  onShare?: (id: string) => void;
  onCopyWorkingDirectory?: (id: string) => void;
  onCopyAsMarkdown?: (id: string) => void;
  onCopyDeeplink?: (id: string) => void;
  historyAction?: { label: string; onSelect: () => void };
  onOpenInNewWindow?: (id: string) => void;
  moveProjects?: readonly ProjectItem[];
  canMoveToRecent?: boolean;
  reassigningWorkspace?: boolean;
  onReassignWorkspace?: (sessionId: string, projectId: string | null) => void;
  onCreateSection?: (id: string) => void;
  showOpenWith?: boolean;
  onOpenInFinder?: (id: string) => void;
  onOpenInTerminal?: (id: string) => void;
}

export function ThreadContextMenu({
  session,
  position,
  t,
  onClose,
  onPin,
  onRename,
  onArchive,
  onDelete,
  onMarkUnread,
  onShare,
  onCopyWorkingDirectory,
  onCopyAsMarkdown,
  onCopyDeeplink,
  onOpenInNewWindow,
  historyAction,
  moveProjects = [],
  canMoveToRecent = true,
  reassigningWorkspace: _reassigningWorkspace = false,
  onReassignWorkspace,
  onCreateSection,
  showOpenWith = false,
  onOpenInFinder,
  onOpenInTerminal,
}: ThreadContextMenuProps) {
  const [renaming, setRenaming] = useState(false);

  if (renaming) {
    return (
      <InlineEdit
        initialValue={session.title}
        placeholder={t.rename}
        position={position}
        onCancel={() => setRenaming(false)}
        onSubmit={(newTitle) => {
          onRename?.(session.id, newTitle);
          onClose();
        }}
      />
    );
  }

  // Build copy submenu items
  const copySubItems = [];
  if (onCopyWorkingDirectory) {
    copySubItems.push({
      id: 'copy-working-dir',
      label: t.copyWorkingDirectory,
      icon: FolderInput,
      onSelect: () => onCopyWorkingDirectory(session.id),
    });
  }
  if (onCopyAsMarkdown) {
    copySubItems.push({
      id: 'copy-md',
      label: t.copyMarkdown,
      icon: Copy,
      onSelect: () => onCopyAsMarkdown(session.id),
    });
  }
  if (onCopyDeeplink) {
    copySubItems.push({
      id: 'copy-link',
      label: t.copyDeeplink,
      icon: Link,
      onSelect: () => onCopyDeeplink(session.id),
    });
  }

  // Build project submenu items
  const projectItems = moveProjects.map((project) => ({
    id: `project-${project.id}`,
    moveProjectId: project.id,
    label: project.name,
    icon: FolderInput,
    onSelect: () => onReassignWorkspace?.(session.id, project.id),
  }));
  if (canMoveToRecent) {
    projectItems.push({
      id: 'project-recent',
      moveProjectId: 'recent',
      label: t.moveToRecent,
      icon: FolderInput,
      onSelect: () => onReassignWorkspace?.(session.id, null),
    });
  }

  // Build open-with submenu items (conditional)
  const openWithItems = [];
  if (onOpenInFinder) {
    openWithItems.push({
      id: 'open-finder',
      label: t.finder,
      icon: FolderInput,
      onSelect: () => onOpenInFinder(session.id),
    });
  }
  if (onOpenInTerminal) {
    openWithItems.push({
      id: 'open-terminal',
      label: t.terminal,
      icon: Terminal,
      onSelect: () => onOpenInTerminal(session.id),
    });
  }

  // Section 4: open-with + window (conditional)
  const openWindowItems = [];
  if (showOpenWith && openWithItems.length > 0) {
    openWindowItems.push({
      id: 'open-with',
      label: t.openWith,
      icon: ExternalLink,
      submenu: openWithItems,
    });
  }
  if (historyAction) {
    openWindowItems.push({
      id: 'thread-history',
      label: historyAction.label,
      icon: History,
      onSelect: historyAction.onSelect,
    });
  }
  if (onOpenInNewWindow) {
    openWindowItems.push({
      id: 'new-window',
      label: t.openNewWindow,
      icon: ExternalLink,
      onSelect: () => onOpenInNewWindow(session.id),
    });
  }

  // Build sections array matching Codex structure
  const sections: SidebarActionMenuSection[] = [
    // Section 1: Primary actions
    {
      id: 'primary',
      items: [
        ...(onRename
          ? [
              {
                id: 'rename',
                label: t.rename,
                icon: Pencil,
                closeOnSelect: false,
                onSelect: () => setRenaming(true),
              },
            ]
          : []),
        {
          id: 'pin',
          label: session.pinned ? t.unpin : t.pin,
          icon: Pin,
          onSelect: () => onPin?.(session.id),
        },
        {
          id: 'mark-unread',
          label: t.markUnread,
          icon: BellDot,
          onSelect: () => onMarkUnread?.(session.id),
        },
        {
          id: 'archive',
          label: t.archiveChat,
          icon: Archive,
          onSelect: () => onArchive?.(session.id),
        },
        ...(onDelete
          ? [
              {
                id: 'delete',
                label: t.deleteChat,
                icon: Trash2,
                onSelect: () => onDelete(session.id),
                danger: true,
              },
            ]
          : []),
      ],
    },
    // Separator
    { id: 'sep-1', type: 'separator' },
    // Section 2: Projects + Sections
    {
      id: 'projects-sections',
      items: [
        ...(projectItems.length > 0
          ? [
              {
                id: 'move-project',
                label: t.project,
                icon: FolderInput,
                submenu: projectItems,
              },
            ]
          : []),
        {
          id: 'create-section',
          label: t.section,
          icon: ListTree,
          submenu: [
            {
              id: 'create-section-action',
              label: t.createSection,
              icon: FolderInput,
              onSelect: () => onCreateSection?.(session.id),
            },
          ],
        },
      ],
    },
    // Separator
    { id: 'sep-2', type: 'separator' },
    // Section 3: Share + Copy
    {
      id: 'share-copy',
      items: [
        {
          id: 'share',
          label: t.shareThread,
          icon: Share2,
          onSelect: () => onShare?.(session.id),
        },
        ...(copySubItems.length > 0
          ? [
              {
                id: 'copy',
                label: t.copyLabel,
                icon: Copy,
                submenu: copySubItems,
              },
            ]
          : []),
      ],
    },
  ];

  // Section 4: Open-with + Window (conditional)
  if (openWindowItems.length > 0) {
    sections.push({ id: 'sep-3', type: 'separator' });
    sections.push({ id: 'open-window', items: openWindowItems });
  }

  return <SidebarActionMenu sections={sections} position={position} onClose={onClose} />;
}
