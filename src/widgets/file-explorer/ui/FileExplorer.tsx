import { useEffect, useState } from 'react';
import { Folder, FolderOpen, RefreshCw, X } from 'lucide-react';
import { useFilesystem } from '../../../shared/hooks/useFilesystem';
import { ConfirmDialog } from '../../../shared/ui/ConfirmDialog';
import { useAppStore } from '../../../stores/useAppStore';
import { FileTree, type FileActionTarget } from './FileTree';

interface FileExplorerProps {
  compact?: boolean;
  variant?: 'popover' | 'embedded';
  workspacePath?: string | null;
  workspaceName?: string;
  focusedPath?: string;
  allowWorkspaceChange?: boolean;
  directFileOpen?: boolean;
  onFileOpen?: (filePath: string) => void;
  /** Opt-in row actions (inline rename + trash). Read-only unless the F12
   *  `filesystem.renamePath` / `filesystem.trashPath` bridge is also present. */
  fileActions?: boolean;
}

const copy = {
  zh: {
    title: '\u6587\u4ef6',
    unavailableTitle:
      '\u6d4f\u89c8\u5668\u9884\u89c8\u65e0\u6cd5\u8bbf\u95ee\u672c\u5730\u9879\u76ee\u6587\u4ef6',
    unavailableDesc:
      '\u8bf7\u5728\u684c\u9762\u5e94\u7528\u4e2d\u9009\u62e9\u9879\u76ee\u6587\u4ef6\u5939\u3002\u8fd9\u91cc\u4ec5\u4fdd\u7559\u5e03\u5c40\u9884\u89c8\u3002',
    noWorkspace: '\u672a\u7ed1\u5b9a\u9879\u76ee\u6587\u4ef6\u5939',
    selectDesc:
      '\u9009\u62e9\u672c\u5730\u9879\u76ee\u6587\u4ef6\u5939\u540e\u5373\u53ef\u6d4f\u89c8\u6587\u4ef6',
    selectWorkspace: '\u9009\u62e9\u9879\u76ee\u6587\u4ef6\u5939',
    refresh: '\u5237\u65b0',
    emptyWorkspace: '\u9879\u76ee\u6587\u4ef6\u5939\u4e3a\u7a7a',
    changeWorkspace: '\u66f4\u6362\u9879\u76ee\u6587\u4ef6\u5939...',
    rename: '\u91cd\u547d\u540d',
    delete: '\u5220\u9664',
    renameInput: '\u65b0\u540d\u79f0',
    deleteConfirm:
      '\u5220\u9664 "{name}"\uff1f\u6587\u4ef6\u5c06\u79fb\u81f3\u5e9f\u7eb8\u7bd3\uff0c\u4f60\u53ef\u4ee5\u4ece\u90a3\u91cc\u6062\u590d\u3002',
    cancel: '\u53d6\u6d88',
    actionFailed: '\u64cd\u4f5c\u5931\u8d25',
    dismissError: '\u5173\u95ed\u9519\u8bef\u63d0\u793a',
  },
  en: {
    title: 'Files',
    unavailableTitle: 'Browser preview cannot access local project files',
    unavailableDesc:
      'Choose a project folder in the desktop app. This area is kept only for layout preview.',
    noWorkspace: 'No project folder bound',
    selectDesc: 'Choose a local project folder to browse files',
    selectWorkspace: 'Choose project folder',
    refresh: 'Refresh',
    emptyWorkspace: 'Empty project folder',
    changeWorkspace: 'Change project folder...',
    rename: 'Rename',
    delete: 'Delete',
    renameInput: 'New name',
    deleteConfirm:
      'Delete "{name}"? It will be moved to the Trash \u2014 you can restore it from there.',
    cancel: 'Cancel',
    actionFailed: 'Action failed',
    dismissError: 'Dismiss error',
  },
};

/** Minimal F12 bridge surface required for row actions. */
export interface FileActionsBridge {
  renamePath: (
    targetPath: string,
    newName: string
  ) => Promise<{ success: boolean; path?: string; error?: string }>;
  trashPath: (targetPath: string) => Promise<{ success: boolean; error?: string }>;
}

/**
 * The F12 filesystem action bridge (rename/trash), read live at render time so
 * the UI fails closed when the preload surface is absent. Exported so
 * consumers (FilesTab) can opt in exactly when the surface exists.
 */
export function fileActionsBridge(): FileActionsBridge | undefined {
  if (typeof window === 'undefined') return undefined;
  const filesystem = window.electronAPI?.filesystem;
  if (!filesystem) return undefined;
  const renamePath = filesystem.renamePath;
  const trashPath = filesystem.trashPath;
  if (!renamePath || !trashPath) return undefined;
  return { renamePath, trashPath };
}

export function fileActionsAvailable(): boolean {
  return Boolean(fileActionsBridge());
}

function basename(path: string) {
  return path.split(/[\\/]/).filter(Boolean).pop() || path;
}

export function FileExplorer({
  compact = false,
  variant = 'popover',
  workspacePath: controlledWorkspacePath,
  workspaceName,
  focusedPath,
  allowWorkspaceChange = true,
  directFileOpen = false,
  onFileOpen,
  fileActions = false,
}: FileExplorerProps) {
  const language = useAppStore((state) => state.settings.language);
  const t = copy[language === 'zh' ? 'zh' : 'en'];
  const {
    isAvailable,
    workspacePath,
    fileTree,
    isLoading,
    selectedFile,
    expandedPaths,
    selectWorkspace,
    toggleExpand,
    refreshWorkspace,
    readFile,
    focusFile,
  } = useFilesystem(controlledWorkspacePath);
  const actionsBridge = fileActions ? fileActionsBridge() : undefined;
  const actionsEnabled = Boolean(actionsBridge);
  const [renamingPath, setRenamingPath] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<FileActionTarget | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const isControlledWorkspace = Boolean(controlledWorkspacePath);
  const effectiveWorkspacePath = controlledWorkspacePath || workspacePath;

  const handleSelectWorkspace = async () => {
    await selectWorkspace();
  };

  const handleSelectFile = async (filePath: string) => {
    if (directFileOpen) {
      onFileOpen?.(filePath);
      return;
    }
    const result = await readFile(filePath);
    if (result.success) {
      onFileOpen?.(filePath);
    }
  };

  const handleStartRename = (target: FileActionTarget) => {
    setActionError(null);
    setRenamingPath(target.path);
  };

  const handleCommitRename = async (path: string, newName: string): Promise<boolean> => {
    if (!actionsBridge) return false;
    setActionError(null);
    try {
      const result = await actionsBridge.renamePath(path, newName);
      if (result.success) {
        const separatorIndex = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'));
        const fallbackPath =
          separatorIndex >= 0 ? `${path.slice(0, separatorIndex + 1)}${newName}` : newName;
        const newPath = result.path || fallbackPath;
        // refreshWorkspace only reloads the root listing; focusFile then
        // reloads each ancestor directory so a nested rename becomes visible
        // and the renamed row stays selected.
        void (async () => {
          await refreshWorkspace();
          await focusFile(newPath);
        })();
        return true;
      }
      setActionError(result.error || t.actionFailed);
      return false;
    } catch {
      setActionError(t.actionFailed);
      return false;
    }
  };

  const handleRequestDelete = (target: FileActionTarget) => {
    setActionError(null);
    setDeleteTarget(target);
  };

  const handleConfirmDelete = async () => {
    if (!actionsBridge || !deleteTarget) return;
    try {
      const result = await actionsBridge.trashPath(deleteTarget.path);
      if (result.success) {
        setDeleteTarget(null);
        void refreshWorkspace();
        return;
      }
      setActionError(result.error || t.actionFailed);
    } catch {
      setActionError(t.actionFailed);
    }
    setDeleteTarget(null);
  };

  useEffect(() => {
    if (!focusedPath || !effectiveWorkspacePath) return;
    void focusFile(focusedPath);
  }, [effectiveWorkspacePath, focusedPath, focusFile]);

  const compactShouldFitContent =
    compact && (!isAvailable || !effectiveWorkspacePath || (!isLoading && fileTree.length === 0));
  const sizeClass =
    variant === 'embedded'
      ? 'h-full min-h-0 w-full'
      : compact
        ? compactShouldFitContent
          ? 'w-80'
          : 'h-[min(520px,calc(100vh-84px))] w-80'
        : 'h-full';
  const shadowClass = variant === 'embedded' ? 'shadow-none' : 'shadow-popover';
  const frameClass = `flex flex-col ${sizeClass} overflow-hidden ${
    variant === 'embedded'
      ? 'rounded-lg border border-border-subtle bg-panel'
      : 'rounded-xl border border-border bg-panel-elevated'
  } ${shadowClass}`;

  if (!isAvailable) {
    return (
      <div className={frameClass}>
        <div className="flex h-10 items-center gap-2 border-b border-border-subtle px-3">
          <Folder size={14} className="text-text-400" />
          <span className="text-sm font-medium text-text-200">{t.title}</span>
        </div>
        <div className="flex flex-1 flex-col items-center justify-center p-6 text-center">
          <FolderOpen size={38} className="mb-4 text-text-400" />
          <p className="mb-1 text-sm font-medium text-text-200">{t.unavailableTitle}</p>
          <p className="max-w-56 text-xs leading-5 text-text-400">{t.unavailableDesc}</p>
        </div>
      </div>
    );
  }

  if (!effectiveWorkspacePath) {
    return (
      <div className={frameClass}>
        <div className="flex h-10 items-center gap-2 border-b border-border-subtle px-3">
          <Folder size={14} className="text-text-400" />
          <span className="text-sm font-medium text-text-200">{t.title}</span>
        </div>
        <div className="flex flex-1 flex-col items-center justify-center p-6 text-center">
          <FolderOpen size={40} className="mb-4 text-text-400" />
          <p className="mb-1 text-sm font-medium text-text-200">{t.noWorkspace}</p>
          <p className="mb-4 text-xs text-text-400">{t.selectDesc}</p>
          <button
            type="button"
            onClick={handleSelectWorkspace}
            className="h-8 rounded-md bg-accent px-4 text-xs text-accent-fg transition-colors hover:bg-accent-hover"
          >
            {t.selectWorkspace}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className={frameClass}>
      <div className="flex h-10 items-center justify-between border-b border-border-subtle px-3">
        <div className="flex min-w-0 items-center gap-2">
          <Folder size={14} className="shrink-0 text-text-400" />
          <span className="truncate text-xs font-medium text-text-200">
            {workspaceName || basename(effectiveWorkspacePath)}
          </span>
        </div>
        <button
          type="button"
          onClick={() => void refreshWorkspace()}
          className="flex h-6 w-6 items-center justify-center rounded-md text-text-400 transition-colors hover:bg-control-hover hover:text-text-200"
          title={t.refresh}
          aria-label={t.refresh}
        >
          <RefreshCw size={14} />
        </button>
      </div>

      {actionError ? (
        <div
          role="alert"
          className="flex items-center gap-2 border-b border-danger/30 bg-danger/10 px-3 py-1.5 text-xs text-danger"
          data-file-action-error
        >
          <span className="min-w-0 flex-1 truncate" title={actionError}>
            {actionError}
          </span>
          <button
            type="button"
            aria-label={t.dismissError}
            title={t.dismissError}
            onClick={() => setActionError(null)}
            className="flex h-5 w-5 shrink-0 items-center justify-center rounded text-danger/80 transition-colors hover:bg-danger/15 hover:text-danger"
          >
            <X size={12} />
          </button>
        </div>
      ) : null}

      <div className="min-h-0 min-w-0 flex-1 overflow-hidden">
        {isLoading ? (
          <div className="flex h-full items-center justify-center">
            <div className="h-4 w-4 animate-spin rounded-full border-2 border-accent/30 border-t-accent" />
          </div>
        ) : fileTree.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center px-4 text-center">
            <FolderOpen size={24} className="mb-2 text-text-400" />
            <p className="text-xs text-text-400">{t.emptyWorkspace}</p>
          </div>
        ) : (
          <FileTree
            nodes={fileTree}
            expandedPaths={expandedPaths}
            selectedPath={selectedFile || focusedPath || null}
            onToggleExpand={toggleExpand}
            onSelectFile={handleSelectFile}
            actions={
              actionsEnabled
                ? {
                    renamingPath,
                    renameLabel: t.rename,
                    deleteLabel: t.delete,
                    renameInputLabel: t.renameInput,
                    onRenameStart: handleStartRename,
                    onRenameCancel: () => setRenamingPath(null),
                    onCommitRename: handleCommitRename,
                    onDeleteRequest: handleRequestDelete,
                  }
                : undefined
            }
          />
        )}
      </div>

      {!compact && allowWorkspaceChange && !isControlledWorkspace && (
        <div className="border-t border-border-subtle p-2">
          <button
            type="button"
            onClick={handleSelectWorkspace}
            className="w-full rounded-md px-2 py-1.5 text-xs text-text-400 transition-colors hover:bg-control-hover hover:text-text-200"
          >
            {t.changeWorkspace}
          </button>
        </div>
      )}

      {deleteTarget && actionsEnabled ? (
        <ConfirmDialog
          message={t.deleteConfirm.replace('{name}', deleteTarget.name)}
          confirmLabel={t.delete}
          cancelLabel={t.cancel}
          danger
          onConfirm={handleConfirmDelete}
          onCancel={() => setDeleteTarget(null)}
        />
      ) : null}
    </div>
  );
}
