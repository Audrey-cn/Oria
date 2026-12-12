import { Archive, MoreHorizontal, Pencil } from 'lucide-react';
import { useState } from 'react';

interface ProfileHandoffWorkflowMenuProps {
  workflowId: string;
  title: string;
  language: 'zh' | 'en';
  archiveProfileGroups?: Array<{ profile: string | null; sessionIds: string[] }>;
  onRename?: (workflowId: string, title: string) => void | Promise<void>;
  onArchive?: (workflowId: string) => void | Promise<void>;
}

export function ProfileHandoffWorkflowMenu({
  workflowId,
  title,
  language,
  archiveProfileGroups = [],
  onRename,
  onArchive,
}: ProfileHandoffWorkflowMenuProps) {
  const [open, setOpen] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [reviewingArchive, setReviewingArchive] = useState(false);
  const [draftTitle, setDraftTitle] = useState(title);
  const copy =
    language === 'zh'
      ? {
          actions: '工作流操作',
          rename: '重命名工作流',
          archive: '归档工作流',
          save: '保存',
          cancel: '取消',
          confirmArchive: '确认归档',
          mainProfile: '主 Profile',
        }
      : {
          actions: 'Workflow actions',
          rename: 'Rename workflow',
          archive: 'Archive workflow',
          save: 'Save',
          cancel: 'Cancel',
          confirmArchive: 'Confirm archive',
          mainProfile: 'Main Profile',
        };

  return (
    <div className="relative shrink-0">
      <button
        type="button"
        aria-label={copy.actions}
        onClick={(event) => {
          event.preventDefault();
          event.stopPropagation();
          setOpen((value) => !value);
        }}
        className="flex h-6 w-6 items-center justify-center rounded text-text-500 transition-colors hover:bg-control-hover hover:text-text-100"
      >
        <MoreHorizontal size={14} aria-hidden="true" />
      </button>
      {open ? (
        <div className="absolute right-0 top-7 z-menu w-44 rounded-[10px] border border-border-subtle surface-floating p-1 shadow-popover">
          <button
            type="button"
            data-profile-handoff-workflow-action="rename"
            disabled={!onRename}
            onClick={() => {
              setOpen(false);
              setDraftTitle(title);
              setRenaming(true);
            }}
            className="flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-xs text-text-300 hover:bg-control-hover hover:text-text-100 disabled:cursor-not-allowed disabled:opacity-45"
          >
            <Pencil size={15} aria-hidden="true" />
            <span>{copy.rename}</span>
          </button>
          <button
            type="button"
            data-profile-handoff-workflow-action="archive"
            disabled={!onArchive}
            onClick={() => {
              setOpen(false);
              if (archiveProfileGroups.length) setReviewingArchive(true);
              else void onArchive?.(workflowId);
            }}
            className="flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-xs text-text-300 hover:bg-control-hover hover:text-text-100 disabled:cursor-not-allowed disabled:opacity-45"
          >
            <Archive size={15} aria-hidden="true" />
            <span>{copy.archive}</span>
          </button>
        </div>
      ) : null}
      {renaming ? (
        <div className="absolute right-0 top-7 z-menu w-56 rounded-[10px] border border-border-subtle surface-floating p-2 shadow-popover">
          <input
            data-profile-handoff-workflow-rename-input
            aria-label={copy.rename}
            value={draftTitle}
            onChange={(event) => setDraftTitle(event.target.value)}
            className="h-8 w-full rounded-md border border-border bg-control px-2 text-xs text-text-200 outline-none focus:border-border-strong"
          />
          <div className="mt-2 flex justify-end gap-1.5">
            <button
              type="button"
              onClick={() => setRenaming(false)}
              className="h-7 rounded-md px-2 text-xs text-text-300 hover:bg-control-hover"
            >
              {copy.cancel}
            </button>
            <button
              type="button"
              data-profile-handoff-workflow-rename-save
              disabled={!draftTitle.trim() || draftTitle.trim() === title}
              onClick={() => {
                const nextTitle = draftTitle.trim();
                if (!nextTitle || nextTitle === title) return;
                setRenaming(false);
                void onRename?.(workflowId, nextTitle);
              }}
              className="h-7 rounded-md bg-accent px-2 text-xs text-accent-fg hover:bg-accent-hover disabled:cursor-not-allowed disabled:opacity-45"
            >
              {copy.save}
            </button>
          </div>
        </div>
      ) : null}
      {reviewingArchive ? (
        <div className="absolute right-0 top-7 z-menu w-56 rounded-[10px] border border-border-subtle surface-floating p-2 shadow-popover">
          <div className="space-y-1 text-xs text-text-300">
            {archiveProfileGroups.map((group) => (
              <div key={group.profile ?? 'launch'}>
                {`${group.profile ?? copy.mainProfile}: ${group.sessionIds.length}`}
              </div>
            ))}
          </div>
          <div className="mt-2 flex justify-end gap-1.5">
            <button
              type="button"
              onClick={() => setReviewingArchive(false)}
              className="h-7 rounded-md px-2 text-xs text-text-300 hover:bg-control-hover"
            >
              {copy.cancel}
            </button>
            <button
              type="button"
              data-profile-handoff-workflow-archive-confirm
              onClick={() => {
                setReviewingArchive(false);
                void onArchive?.(workflowId);
              }}
              className="h-7 rounded-md bg-accent px-2 text-xs text-accent-fg hover:bg-accent-hover"
            >
              {copy.confirmArchive}
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
