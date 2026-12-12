import { useBrowserViewOcclusion } from '../../../shared/lib/browserViewOcclusion';
import { Files, GitBranch, Globe2, MessageSquare, Monitor, Terminal } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { useCallback, useEffect, useRef } from 'react';
import type { DetailPanelView } from '../../../entities/run';
import type { WorkspaceHomeCue } from './WorkspaceHome';

type WorkspaceAddMenuLabelKey =
  | 'addWorkspaceChanges'
  | 'addWorkspaceFiles'
  | 'addWorkspaceSideChat'
  | 'newWorkspacePreview'
  | 'newWorkspaceTerminal'
  | 'workspaceMenuCreate'
  | 'workspaceMenuOpen';

interface WorkspaceAddMenuProps {
  isOpen: boolean;
  isBottomPlacement: boolean;
  workspaceCues?: WorkspaceHomeCue[];
  suggestedPreviewUrls?: string[];
  labels: Record<WorkspaceAddMenuLabelKey, string>;
  onOpenView: (view: DetailPanelView) => void;
  onCreatePreview: () => void;
  onCreatePreviewUrl: (url: string) => void;
  onCreateTerminal: () => void;
  onOpenSideChat: () => void;
  onOpenCue?: (cue: WorkspaceHomeCue) => void;
}

function shortUrlLabel(value?: string) {
  if (!value) return '';
  try {
    const url = new URL(value);
    const host = url.hostname.replace(/^www\./, '');
    const path =
      url.pathname && url.pathname !== '/' ? url.pathname.split('/').filter(Boolean)[0] : '';
    return path ? `${host}/${path}` : host;
  } catch {
    return value
      .replace(/^https?:\/\//, '')
      .replace(/^www\./, '')
      .split(/[?#]/)[0];
  }
}

export function WorkspaceAddMenu({
  isOpen,
  isBottomPlacement,
  workspaceCues,
  suggestedPreviewUrls,
  labels,
  onOpenView,
  onCreatePreview,
  onCreatePreviewUrl,
  onCreateTerminal,
  onOpenSideChat,
  onOpenCue,
}: WorkspaceAddMenuProps) {
  useBrowserViewOcclusion(isOpen);
  const menuRef = useRef<HTMLDivElement>(null);
  const focusMenuItem = useCallback((target: 'first' | 'last' | 'next' | 'previous') => {
    const buttons = Array.from(
      menuRef.current?.querySelectorAll<HTMLButtonElement>(
        'button[role="menuitem"]:not(:disabled)'
      ) ?? []
    );
    if (buttons.length === 0) return;

    const currentIndex = buttons.findIndex((button) => button === document.activeElement);
    const lastIndex = buttons.length - 1;
    const nextIndex =
      target === 'first'
        ? 0
        : target === 'last'
          ? lastIndex
          : target === 'next'
            ? (currentIndex + 1 + buttons.length) % buttons.length
            : (currentIndex - 1 + buttons.length) % buttons.length;

    buttons[nextIndex]?.focus();
  }, []);

  useEffect(() => {
    if (!isOpen) return undefined;

    const frame = window.requestAnimationFrame(() => focusMenuItem('first'));
    return () => window.cancelAnimationFrame(frame);
  }, [focusMenuItem, isOpen]);

  const previewCueFallbacks = (suggestedPreviewUrls ?? []).map((url, index): WorkspaceHomeCue => ({
    id: `preview-url:${index}`,
    kind: 'url',
    title: shortUrlLabel(url),
    description: url,
    value: url,
    source: 'fallback',
  }));
  const suggestedCues = (workspaceCues?.length ? workspaceCues : previewCueFallbacks).slice(0, 4);
  const menuTopClass = isBottomPlacement ? 'top-9' : 'top-9';
  const itemClass =
    'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[13px] leading-5 text-text-300 transition-colors hover:bg-control-hover hover:text-text-100 focus-visible:bg-control-hover focus-visible:outline-none';
  const hintItemClass =
    'ml-6 flex max-w-[216px] items-start gap-2 rounded-md px-2 py-1.5 text-left text-[11px] leading-4 text-text-500 transition-colors hover:bg-control-hover hover:text-text-200 focus-visible:bg-control-hover focus-visible:outline-none';
  const sectionClass =
    'px-2 pb-1 pt-1.5 text-[10px] font-medium uppercase tracking-[0.08em] text-text-600';
  const handleOpenCue = (cue: WorkspaceHomeCue) => {
    if (onOpenCue) {
      onOpenCue(cue);
      return;
    }
    if (cue.kind === 'url' || cue.kind === 'preview') onCreatePreviewUrl(cue.value);
    else if (cue.kind === 'terminal') onCreateTerminal();
    else if (cue.kind === 'changes') onOpenView('changes');
    else if (cue.kind === 'file') onOpenView('files');
  };
  const iconForCue = (cue: WorkspaceHomeCue) => {
    if (cue.kind === 'file' || cue.kind === 'artifact') return Files;
    if (cue.kind === 'changes') return GitBranch;
    if (cue.kind === 'terminal') return Terminal;
    return Globe2;
  };

  return (
    <AnimatePresence>
      {isOpen && (
        <motion.div
          ref={menuRef}
          className={`no-drag absolute left-2 z-popover min-w-[280px] rounded-[10px] border border-border-subtle surface-floating p-1 shadow-menu ${menuTopClass}`}
          data-workspace-add-menu
          role="menu"
          aria-orientation="vertical"
          initial={{ opacity: 0, y: -4 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.15, ease: [0.23, 1, 0.32, 1] }}
          onKeyDown={(event) => {
            if (event.key === 'ArrowDown') {
              event.preventDefault();
              focusMenuItem('next');
            } else if (event.key === 'ArrowUp') {
              event.preventDefault();
              focusMenuItem('previous');
            } else if (event.key === 'Home') {
              event.preventDefault();
              focusMenuItem('first');
            } else if (event.key === 'End') {
              event.preventDefault();
              focusMenuItem('last');
            }
          }}
        >
          <div className={sectionClass}>{labels.workspaceMenuCreate}</div>
          <button
            type="button"
            role="menuitem"
            className={itemClass}
            onClick={onCreatePreview}
            data-workspace-add-item="preview"
          >
            <Monitor size={15} className="w-4 shrink-0" />
            <span className="flex-1 whitespace-nowrap text-left">{labels.newWorkspacePreview}</span>
          </button>
          {suggestedCues.map((cue) => {
            const CueIcon = iconForCue(cue);
            return (
              <button
                key={cue.id}
                type="button"
                role="menuitem"
                className={hintItemClass}
                onClick={() => handleOpenCue(cue)}
                data-workspace-add-cue={cue.id}
                data-workspace-add-cue-kind={cue.kind}
              >
                <CueIcon size={12} className="mt-0.5 shrink-0" />
                <span className="flex min-w-0 flex-col gap-0.5">
                  <span className="truncate font-medium text-text-300">{cue.title}</span>
                  <span className="truncate text-[10.5px] text-text-600">{cue.description}</span>
                </span>
              </button>
            );
          })}
          <button
            type="button"
            role="menuitem"
            className={itemClass}
            onClick={onCreateTerminal}
            data-workspace-add-item="terminal"
          >
            <Terminal size={15} className="w-4 shrink-0" />
            <span className="flex-1 whitespace-nowrap text-left">
              {labels.newWorkspaceTerminal}
            </span>
          </button>
          <div className="my-1 border-t border-border-subtle" />
          <div className={sectionClass}>{labels.workspaceMenuOpen}</div>
          <button
            type="button"
            role="menuitem"
            className={itemClass}
            onClick={() => onOpenView('files')}
            data-workspace-add-item="files"
          >
            <Files size={15} className="w-4 shrink-0" />
            <span className="flex-1 whitespace-nowrap text-left">{labels.addWorkspaceFiles}</span>
          </button>
          <button
            type="button"
            role="menuitem"
            className={itemClass}
            onClick={onOpenSideChat}
            data-workspace-add-item="side-chat"
          >
            <MessageSquare size={15} className="w-4 shrink-0" />
            <span className="flex-1 whitespace-nowrap text-left">
              {labels.addWorkspaceSideChat}
            </span>
          </button>
          <button
            type="button"
            role="menuitem"
            className={itemClass}
            onClick={() => onOpenView('changes')}
            data-workspace-add-item="changes"
          >
            <GitBranch size={15} className="w-4 shrink-0" />
            <span className="flex-1 whitespace-nowrap text-left">{labels.addWorkspaceChanges}</span>
          </button>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
