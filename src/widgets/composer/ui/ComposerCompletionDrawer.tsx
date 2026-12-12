import { useBrowserViewOcclusion } from '../../../shared/lib/browserViewOcclusion';
import { FileText, Folder, Loader2, Sparkles, Terminal } from 'lucide-react';
import { ComposerSuggestionPopup } from './ComposerSuggestionPopup';
import { Fragment, type RefObject } from 'react';

import { useEscapeDismissLayer } from '../../../shared/hooks/useEscapeDismissLayer';
import type { AppSettings } from '../../../types';
import type {
  ComposerSlashCommandItem,
  ComposerWorkspaceFileItem,
} from '../model/composerReferences';

const DRAWER_COPY = {
  zh: {
    noMatches: '没有匹配项',
    // slashCommands.*（C2-9 镜像 zh-CN-BQr_ouOR.js / en: app-initial defaultMessage）：
    // noSlashMatches = 无命令（noResults R1——slash 弹层空态；file 空态保持 Oria 自有 没有匹配项）、
    // slashMenuLabel = 斜杠命令菜单（dialogLabel R1——drawer slash kind 可访问名）、
    // skillsGroup 技能 与 Codex 逐字一致（同值零 diff）。
    noSlashMatches: '无命令',
    slashMenuLabel: '斜杠命令菜单',
    trySlash: '试试 /help',
    tryFile: '试试 @file: 或 @folder:',
    loading: '正在查找…',
    commandsGroup: '命令',
    skillsGroup: '技能',
  },
  en: {
    noMatches: 'No matches',
    noSlashMatches: 'No commands',
    slashMenuLabel: 'Slash command menu',
    trySlash: 'Try /help',
    tryFile: 'Try @file: or @folder:',
    loading: 'Looking up…',
    commandsGroup: 'Commands',
    skillsGroup: 'Skills',
  },
} as const;

type DrawerCopy = {
  noMatches: string;
  noSlashMatches: string;
  slashMenuLabel: string;
  trySlash: string;
  tryFile: string;
  loading: string;
  commandsGroup: string;
  skillsGroup: string;
};

export interface ComposerCompletionDrawerProps {
  visible: boolean;
  kind: 'slash' | 'file';
  language: AppSettings['language'];
  loading: boolean;
  selectedIndex: number;
  slashCommands?: ComposerSlashCommandItem[];
  showSlashCategories?: boolean;
  workspaceFiles?: ComposerWorkspaceFileItem[];
  anchorRef?: RefObject<HTMLElement | null>;
  anchorRect?: DOMRect | null;
  onSelectSlashCommand: (item: ComposerSlashCommandItem) => void;
  onSelectWorkspaceFile: (item: ComposerWorkspaceFileItem) => void;
  onClose: () => void;
}

function rowClassName(isSelected: boolean): string {
  return `flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors ${
    isSelected
      ? 'bg-accent/10 text-accent'
      : 'text-text-300 hover:bg-control-hover hover:text-text-100'
  }`;
}

export function ComposerCompletionDrawer({
  visible,
  kind,
  language,
  loading,
  selectedIndex,
  slashCommands = [],
  showSlashCategories = false,
  workspaceFiles = [],
  anchorRect,
  anchorRef,
  onSelectSlashCommand,
  onSelectWorkspaceFile,
  onClose,
}: ComposerCompletionDrawerProps) {
  const copy: DrawerCopy = DRAWER_COPY[language === 'zh' ? 'zh' : 'en'];
  useBrowserViewOcclusion(visible);

  useEscapeDismissLayer({
    enabled: visible,
    onDismiss: onClose,
    priority: 82,
  });

  const hasSlashItems = slashCommands.length > 0;
  const hasFileItems = workspaceFiles.length > 0;
  const isEmpty = !hasSlashItems && !hasFileItems;

  return (
    <ComposerSuggestionPopup
      visible={visible}
      kind={kind}
      anchorRef={anchorRef}
      anchorRect={anchorRect}
      label={kind === 'slash' ? copy.slashMenuLabel : undefined}
    >
      {loading && isEmpty ? (
        <div className="flex items-center gap-2 px-2 py-2 text-xs text-text-400">
          <Loader2 size={14} className="animate-spin" />
          <span>{copy.loading}</span>
        </div>
      ) : isEmpty ? (
        <div className="px-2.5 py-2.5 text-xs text-text-400">
          <p>{kind === 'slash' ? copy.noSlashMatches : copy.noMatches}</p>
          <p className="mt-1 font-mono text-[11px] text-text-500">
            {kind === 'slash' ? copy.trySlash : copy.tryFile}
          </p>
        </div>
      ) : null}

      {hasSlashItems ? (
        <>
          {slashCommands.map((item, index) => {
            const isSelected = index === selectedIndex;
            const Icon = item.kind === 'skill' ? Sparkles : Terminal;
            const categoryStart =
              showSlashCategories &&
              Boolean(item.category) &&
              item.category !== slashCommands[index - 1]?.category;
            return (
              <Fragment key={`slash-${item.command}`}>
                {categoryStart && (
                  <div
                    aria-hidden="true"
                    className="px-2 pb-0.5 pt-1.5 text-[10px] font-medium text-text-500"
                  >
                    {item.category}
                  </div>
                )}
                <button
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  data-completion-selected={isSelected ? 'true' : undefined}
                  className={rowClassName(isSelected)}
                  onClick={() => onSelectSlashCommand(item)}
                >
                  <Icon size={14} className="shrink-0" />
                  <span className="shrink-0 font-mono font-medium">{item.command}</span>
                  {item.description ? (
                    <span className="min-w-0 flex-1 truncate text-text-500">
                      {item.description}
                    </span>
                  ) : (
                    <span className="flex-1" />
                  )}
                </button>
              </Fragment>
            );
          })}
        </>
      ) : null}

      {hasFileItems ? (
        <>
          {workspaceFiles.map((item, index) => {
            const isSelected = index === selectedIndex;
            const Icon = item.isDirectory ? Folder : FileText;
            return (
              <button
                key={`file-${item.relativePath}`}
                type="button"
                role="option"
                aria-selected={isSelected}
                data-completion-selected={isSelected ? 'true' : undefined}
                className={rowClassName(isSelected)}
                onClick={() => onSelectWorkspaceFile(item)}
              >
                <Icon size={14} className="shrink-0" />
                <span className="min-w-0 flex-1 truncate font-mono">{item.relativePath}</span>
              </button>
            );
          })}
        </>
      ) : null}
    </ComposerSuggestionPopup>
  );
}
