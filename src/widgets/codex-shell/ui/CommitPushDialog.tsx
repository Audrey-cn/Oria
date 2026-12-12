// 镜像自 Codex v26.818.41509 · 逻辑重写 / 文案逐字转录
// localConversationPage.commitOrPushButtonLabel 对话框（B1-4）：标题/按钮文案逐字转录
// zh-CN bundle；组件逻辑按 Oria Modal 原语重写。
import { GitBranch } from 'lucide-react';
import { useId, useState } from 'react';
import { useAppStore } from '../../../stores/useAppStore';
import type { AppSettings } from '../../../types';
import Modal from '../../../shared/ui/Modal';
import type { EnvironmentSummarySnapshot } from './EnvironmentSummarySection';

const copy = {
  zh: {
    commitOrPush: '提交或推送',
    commitMessage: '提交说明',
    commit: '提交已暂存内容',
    push: '推送当前分支',
    stageFirst: '请先在“变更”中暂存要提交的文件。',
    changesInFiles: '提交 {fileCount} 个文件中的更改',
    branchMissing: '分支信息不可用',
    cancel: '取消',
  },
  en: {
    commitOrPush: 'Commit or push',
    commitMessage: 'Commit message',
    commit: 'Commit staged changes',
    push: 'Push current branch',
    stageFirst: 'Stage the files to commit in Changes first.',
    changesInFiles: 'Commit changes in {fileCount} files',
    branchMissing: 'Branch information unavailable',
    cancel: 'Cancel',
  },
} as const;

interface CommitPushDialogProps {
  isOpen: boolean;
  onClose: () => void;
  language: AppSettings['language'];
  snapshot: EnvironmentSummarySnapshot;
  pending?: boolean;
  onCommit: (message: string) => void;
  onPush: () => void;
}

export function CommitPushDialog({
  isOpen,
  onClose,
  language,
  snapshot,
  pending,
  onCommit,
  onPush,
}: CommitPushDialogProps) {
  const [commitMessage, setCommitMessage] = useState('');
  const instructions = useAppStore((state) => state.settings.gitCommitInstructions)?.trim();
  const instructionsId = useId();
  const t = copy[language === 'zh' ? 'zh' : 'en'];
  const canCommit = snapshot.stagedFileCount > 0 && commitMessage.trim().length > 0;

  return (
    <Modal isOpen={isOpen} onClose={onClose} title={t.commitOrPush}>
      <div className="space-y-3">
        <div className="flex min-w-0 items-center gap-1.5 text-xs text-text-400">
          {snapshot.branch ? (
            <>
              <GitBranch size={14} className="shrink-0" />
              <span className="truncate">{snapshot.branch}</span>
            </>
          ) : (
            <span>{t.branchMissing}</span>
          )}
          <span className="text-border-subtle">·</span>
          <span>{t.changesInFiles.replace('{fileCount}', String(snapshot.fileCount))}</span>
        </div>
        <textarea
          value={commitMessage}
          onChange={(event) => setCommitMessage(event.target.value)}
          placeholder={t.commitMessage}
          aria-label={t.commitMessage}
          aria-describedby={instructions ? instructionsId : undefined}
          rows={4}
          autoFocus
          className="w-full resize-none rounded-md border border-border-subtle bg-app px-2.5 py-2 text-xs text-text-100 outline-none placeholder:text-text-500 focus:border-accent"
        />
        {instructions ? (
          <p id={instructionsId} className="whitespace-pre-wrap text-xs leading-5 text-text-400">
            {instructions}
          </p>
        ) : null}
        {snapshot.stagedFileCount === 0 ? (
          <p className="text-[11px] leading-4 text-text-500">{t.stageFirst}</p>
        ) : null}
        <div className="flex gap-1.5">
          <button
            type="button"
            onClick={onClose}
            className="min-h-7 rounded-md px-2 text-xs text-text-200 transition-colors hover:bg-control-hover hover:text-text-100"
          >
            {t.cancel}
          </button>
          <div className="flex-1" />
          <button
            type="button"
            disabled={!canCommit || Boolean(pending)}
            onClick={() => {
              onCommit(commitMessage.trim());
            }}
            className="min-h-7 rounded-md bg-accent px-3 text-xs text-accent-fg disabled:opacity-45"
          >
            {t.commit}
          </button>
          <button
            type="button"
            disabled={!snapshot.branch || Boolean(pending)}
            onClick={onPush}
            className="min-h-7 rounded-md bg-control-hover px-3 text-xs text-text-100 disabled:opacity-45"
          >
            {t.push}
          </button>
        </div>
      </div>
    </Modal>
  );
}
