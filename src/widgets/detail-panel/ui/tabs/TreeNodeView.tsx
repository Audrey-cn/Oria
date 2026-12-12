import {
  Check,
  ChevronDown,
  ChevronRight,
  Folder,
  FolderOpen,
  Minus,
  Plus,
  RotateCcw,
} from 'lucide-react';
import type { AppSettings } from '../../../../types';
import { PatchFileRow } from '../../../diff-viewer';
import type { ChangedFileItem } from './changes-parsers';
import type { TreeNode } from './changes-tree';

export interface ChangesFileActions {
  workspaceChanges?: boolean;
  stagedFilePaths?: Set<string>;
  unstagedFilePaths?: Set<string>;
  busy?: boolean;
  onStageFile?: (filePath: string) => void;
  onUnstageFile?: (filePath: string) => void;
  stageLabel?: string;
  unstageLabel?: string;
}

interface ChangeFileRowProps extends ChangesFileActions {
  file: ChangedFileItem;
  depth?: number;
  selectedFilePath: string;
  onSelectFile: (filePath: string) => void;
  onAccept?: (filePath: string) => void;
  onRevert?: (filePath: string) => void;
  revertLabel?: string;
  language: AppSettings['language'];
}

export function ChangeFileRow({
  file,
  depth = 0,
  selectedFilePath,
  onSelectFile,
  onAccept,
  onRevert,
  revertLabel,
  language,
  workspaceChanges = false,
  stagedFilePaths,
  unstagedFilePaths,
  busy = false,
  onStageFile,
  onUnstageFile,
  stageLabel = language === 'zh' ? '暂存到 git' : 'Stage in git',
  unstageLabel = language === 'zh' ? '取消暂存' : 'Unstage',
}: ChangeFileRowProps) {
  const staged = stagedFilePaths?.has(file.filePath) ?? false;
  const canStage =
    workspaceChanges &&
    onStageFile &&
    (unstagedFilePaths ? unstagedFilePaths.has(file.filePath) : !staged);
  const canUnstage = workspaceChanges && staged && onUnstageFile;
  const canAccept = !workspaceChanges && file.status === 'pending' && onAccept;
  const canRevert = onRevert && (workspaceChanges || file.status === 'pending');
  const discardLabel = revertLabel ?? (language === 'zh' ? '放弃更改' : 'Discard');
  const reviewRevertLabel = revertLabel ?? (language === 'zh' ? '回退文件' : 'Revert file');
  const actionClass =
    'flex h-5 w-5 items-center justify-center rounded text-text-400 transition-colors hover:bg-control-hover hover:text-text-100 disabled:cursor-wait disabled:opacity-40';

  return (
    <div
      data-changes-file-row={file.filePath}
      className="group/changes-file flex min-w-0 items-center gap-0.5"
    >
      <div className="min-w-0 flex-1">
        <PatchFileRow
          path={file.filePath}
          kind={file.kind}
          additions={file.additions}
          deletions={file.deletions}
          status={file.status}
          selected={file.filePath === selectedFilePath}
          language={language}
          onClick={() => onSelectFile(file.filePath)}
          compact
          indentDepth={depth}
        />
      </div>
      {(canStage || canUnstage || canAccept || canRevert) && (
        <div className="flex shrink-0 items-center gap-0.5 pr-1 opacity-0 transition-opacity group-hover/changes-file:opacity-100 group-focus-within/changes-file:opacity-100">
          {canStage && (
            <button
              type="button"
              className={actionClass}
              disabled={busy}
              aria-label={`${stageLabel} ${file.filePath}`}
              title={`${stageLabel} ${file.filePath}`}
              onClick={(event) => {
                event.stopPropagation();
                onStageFile(file.filePath);
              }}
            >
              <Plus size={12} />
            </button>
          )}
          {canUnstage && (
            <button
              type="button"
              className={actionClass}
              disabled={busy}
              aria-label={`${unstageLabel} ${file.filePath}`}
              title={`${unstageLabel} ${file.filePath}`}
              onClick={(event) => {
                event.stopPropagation();
                onUnstageFile(file.filePath);
              }}
            >
              <Minus size={12} />
            </button>
          )}
          {canAccept && (
            <button
              type="button"
              className={`${actionClass} text-success`}
              disabled={busy}
              aria-label={language === 'zh' ? '接受文件' : 'Accept file'}
              title={language === 'zh' ? '接受文件' : 'Accept file'}
              onClick={(event) => {
                event.stopPropagation();
                onAccept(file.filePath);
              }}
            >
              <Check size={12} />
            </button>
          )}
          {canRevert && (
            <button
              type="button"
              className={`${actionClass} text-danger`}
              disabled={busy}
              aria-label={`${workspaceChanges ? discardLabel : reviewRevertLabel} ${file.filePath}`}
              title={`${workspaceChanges ? discardLabel : reviewRevertLabel} ${file.filePath}`}
              onClick={(event) => {
                event.stopPropagation();
                onRevert(file.filePath);
              }}
            >
              <RotateCcw size={12} />
            </button>
          )}
        </div>
      )}
    </div>
  );
}

export function TreeNodeView({
  node,
  depth,
  selectedFilePath,
  expandedDirs,
  onToggleDir,
  onSelectFile,
  onAccept,
  onRevert,
  revertLabel,
  language,
  ...actions
}: {
  node: TreeNode;
  depth: number;
  selectedFilePath: string;
  expandedDirs: Set<string>;
  onToggleDir: (path: string) => void;
  onSelectFile: (filePath: string) => void;
  onAccept?: (filePath: string) => void;
  onRevert?: (filePath: string) => void;
  revertLabel?: string;
  language: AppSettings['language'];
} & ChangesFileActions) {
  if (node.isDir) {
    const isExpanded = expandedDirs.has(node.path);
    return (
      <div>
        <button
          type="button"
          onClick={() => onToggleDir(node.path)}
          className="flex w-full items-center gap-1 rounded-sm px-1 py-0.5 text-left text-[11px] text-text-300 hover:bg-control-hover hover:text-text-100"
          style={{ paddingLeft: `${depth * 12 + 4}px` }}
        >
          {isExpanded ? (
            <ChevronDown size={11} className="shrink-0 text-text-500" />
          ) : (
            <ChevronRight size={11} className="shrink-0 text-text-500" />
          )}
          {isExpanded ? (
            <FolderOpen size={12} className="shrink-0 text-text-500" />
          ) : (
            <Folder size={12} className="shrink-0 text-text-500" />
          )}
          <span className="truncate">{node.name}</span>
        </button>
        {isExpanded &&
          node.children.map((child) => (
            <TreeNodeView
              key={child.path}
              node={child}
              depth={depth + 1}
              selectedFilePath={selectedFilePath}
              expandedDirs={expandedDirs}
              onToggleDir={onToggleDir}
              onSelectFile={onSelectFile}
              onAccept={onAccept}
              onRevert={onRevert}
              revertLabel={revertLabel}
              language={language}
              {...actions}
            />
          ))}
      </div>
    );
  }

  return (
    <ChangeFileRow
      file={node.file!}
      depth={depth}
      selectedFilePath={selectedFilePath}
      language={language}
      onSelectFile={onSelectFile}
      onAccept={onAccept}
      onRevert={onRevert}
      revertLabel={revertLabel}
      {...actions}
    />
  );
}
