import { useState } from 'react';
import { Folder, FolderOpen } from 'lucide-react';
import { FileExplorer, fileActionsAvailable } from '../../../file-explorer';
import type { AppSettings } from '../../../../types';
import type { ProjectItem } from '../../../../entities/session';
import type { RunContextItem } from '../../../../entities/run';

interface FilesTabProps {
  taskSessionId: string;
  language: AppSettings['language'];
  selectedProject?: ProjectItem;
  contextFocus?: Pick<RunContextItem, 'kind' | 'title' | 'source' | 'target'>;
  focusedPath?: string;
  onCreateProject?: () => void;
  directFileOpen?: boolean;
  onFileOpen?: (path: string) => void;
}

const copy = {
  zh: {
    files: '\u9879\u76ee\u6587\u4ef6',
    filesDesc: '\u9009\u62e9\u9879\u76ee\u540e\u663e\u793a\u6587\u4ef6\u6811',
    chooseProject: '\u9009\u62e9\u9879\u76ee',
    contextFocus: '\u6765\u81ea\u4e0a\u4e0b\u6587',
    focusedFile: '\u5b9a\u4f4d\u6587\u4ef6',
    focusedWorkspace: '\u5b9a\u4f4d\u9879\u76ee',
    openFocusedFile: '\u6253\u5f00\u8be5\u6587\u4ef6',
    openUnavailable: '\u9700\u8981\u5728 Electron \u4e2d\u6253\u5f00',
    openFailed: '\u6253\u5f00\u5931\u8d25',
  },
  en: {
    files: 'Project files',
    filesDesc: 'Choose a project to browse files',
    chooseProject: 'Choose project',
    contextFocus: 'From context',
    focusedFile: 'Focused file',
    focusedWorkspace: 'Focused project',
    openFocusedFile: 'Open this file',
    openUnavailable: 'Open in Electron',
    openFailed: 'Open failed',
  },
} satisfies Record<string, Record<string, string>>;

function contextSourceLabel(source?: string) {
  if (!source) return '';
  const parts = source.split(/[\\/]/).filter(Boolean);
  if (source.startsWith('session:')) return source;
  return parts.slice(-3).join('/');
}

export function FilesTab({
  taskSessionId,
  language,
  selectedProject,
  contextFocus,
  focusedPath,
  onCreateProject,
  directFileOpen = false,
  onFileOpen,
}: FilesTabProps) {
  const t = copy[language === 'zh' ? 'zh' : 'en'];
  const [openStatus, setOpenStatus] = useState('');
  const focusTarget = contextFocus?.target;
  const focusPath = focusTarget?.relativePath || focusTarget?.path || focusTarget?.rootPath;
  const canOpenFocusedFile =
    focusTarget?.type === 'file' && Boolean(focusTarget.relativePath && selectedProject);

  const handleOpenFocusedFile = async () => {
    if (!canOpenFocusedFile || !taskSessionId || !focusTarget?.relativePath) return;
    const openFile = window.electronAPI?.changeTracker?.openFile;
    if (!openFile) {
      setOpenStatus(t.openUnavailable);
      return;
    }

    const result = await openFile({
      sessionId: taskSessionId,
      filePath: focusTarget.relativePath,
    });
    setOpenStatus(result.ok ? result.message || t.openFocusedFile : result.error || t.openFailed);
  };

  const contextCard = contextFocus ? (
    <div
      className="flex min-w-0 items-center gap-2 border-b border-border-subtle px-1 pb-2 text-[11px]"
      data-context-focus-card
    >
      <span className="shrink-0 text-text-500">{t.contextFocus}</span>
      <span className="min-w-0 truncate font-medium text-text-200">{contextFocus.title}</span>
      {contextFocus.source ? (
        <span className="min-w-0 truncate text-text-500">
          {contextSourceLabel(contextFocus.source)}
        </span>
      ) : null}
      {focusPath ? (
        <span
          className="min-w-0 truncate rounded bg-control px-1.5 py-0.5 text-[10px] text-text-500"
          data-context-focus-target
        >
          {focusTarget?.type === 'workspace' ? t.focusedWorkspace : t.focusedFile}: {focusPath}
        </span>
      ) : null}
      {canOpenFocusedFile ? (
        <>
          <button
            type="button"
            onClick={() => void handleOpenFocusedFile()}
            className="inline-flex h-6 shrink-0 items-center gap-1 rounded-md px-1.5 text-[10px] text-text-500 transition-colors hover:bg-control-hover hover:text-text-100"
            title={t.openFocusedFile}
          >
            <FolderOpen size={11} />
          </button>
          {openStatus ? (
            <span className="min-w-0 truncate text-[10px] text-text-500">{openStatus}</span>
          ) : null}
        </>
      ) : null}
    </div>
  ) : null;

  const body = selectedProject ? (
    <FileExplorer
      compact
      variant="embedded"
      workspacePath={selectedProject.rootPath}
      workspaceName={selectedProject.name}
      focusedPath={focusedPath}
      allowWorkspaceChange={false}
      directFileOpen={directFileOpen}
      onFileOpen={onFileOpen}
      fileActions={fileActionsAvailable()}
    />
  ) : (
    <div className="flex h-full min-h-[240px] flex-col items-center justify-center px-5 text-center">
      <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-control text-text-500">
        <Folder size={18} />
      </span>
      <div className="mt-3 text-sm font-medium text-text-300">{t.files}</div>
      <div className="mt-1 max-w-[220px] text-xs leading-5 text-text-500">{t.filesDesc}</div>
      {onCreateProject ? (
        <button
          type="button"
          onClick={onCreateProject}
          className="mt-4 inline-flex h-7 items-center gap-1.5 rounded-md bg-control px-3 text-[11px] text-text-300 transition-colors hover:bg-control-hover hover:text-text-100"
        >
          <FolderOpen size={12} />
          {t.chooseProject}
        </button>
      ) : null}
    </div>
  );

  return (
    <div className="flex h-full min-h-0 flex-col gap-2" data-files-focused-path={focusedPath}>
      {contextCard}
      <div className="min-h-0 flex-1">{body}</div>
    </div>
  );
}
