// 镜像自 Codex v26.818.41509 · 逻辑重写 / 文案逐字转录
// localConversationPage.createPrModal / createPullRequest* 对话框（B6-1）：
// 标题/字段/按钮/门槛/成功态文案逐字转录 zh-CN bundle（en 取同源
// defaultMessage）；组件逻辑按 Oria Modal 原语重写。
// createPrModal.includeLocalChanges 未绑定：勾选需"提交并推送本地更改"的
// 提交信息自动生成语义（Codex 由变更摘要生成），Oria 无该后端 —— 见
// B6-1 验收记录 §复用对账。
import { GitPullRequest } from 'lucide-react';
import { useEffect, useId, useState } from 'react';
import { useAppStore } from '../../../stores/useAppStore';
import type { AppSettings } from '../../../types';
import Modal from '../../../shared/ui/Modal';
import type { EnvironmentSummarySnapshot } from './EnvironmentSummarySection';

export interface CreatePrInput {
  title?: string;
  body?: string;
  draft: boolean;
}

export interface CreatePrOutcome {
  ok: boolean;
  url?: string;
  error?: string;
}

const copy = {
  zh: {
    title: '创建 PR',
    titleField: '标题',
    titlePlaceholder: '标题',
    message: '消息',
    messagePlaceholder: '描述（留空将自动生成）',
    newBranch: '新分支',
    branchArrow: '→',
    missingBaseBranch: '-',
    missingHeadBranch: '-',
    confirm: '创建拉取请求',
    createDraft: '创建草稿 PR',
    openInBrowser: '在浏览器中打开 PR',
    cancel: '取消',
    installGh: '安装 GitHub CLI (gh) 以创建 PR',
    branchMissing: '分支信息不可用',
    switchBranch: '在创建 PR 前先检出功能分支',
    error: '无法创建拉取请求',
    creating: '正在创建 PR…',
    successNamed: '已为 {branch} 创建 {prLabel}',
    prLabel: '拉取请求',
  },
  en: {
    title: 'Create PR',
    titleField: 'Title',
    titlePlaceholder: 'Title',
    message: 'Message',
    messagePlaceholder: 'Description (leave empty to generate)',
    newBranch: 'New branch',
    branchArrow: '→',
    missingBaseBranch: '-',
    missingHeadBranch: '-',
    confirm: 'Create PR',
    createDraft: 'Create draft PR',
    openInBrowser: 'Open PR in browser',
    cancel: 'Cancel',
    installGh: 'Install GitHub CLI (gh) to create PRs',
    branchMissing: 'Branch information unavailable',
    switchBranch: 'Checkout a feature branch before creating a PR',
    error: 'Failed to create pull request',
    creating: 'Creating PR…',
    successNamed: 'Created {prLabel} for {branch}',
    prLabel: 'pull request',
  },
} as const;

type Gate = 'installGh' | 'branchMissing' | 'switchBranch' | null;

function resolveGate(snapshot: EnvironmentSummarySnapshot): Gate {
  if (snapshot.ghReady === false) return 'installGh';
  if (!snapshot.branch) return 'branchMissing';
  if (snapshot.defaultBranch && snapshot.branch === snapshot.defaultBranch) return 'switchBranch';
  return null;
}

interface CreatePullRequestDialogProps {
  isOpen: boolean;
  onClose: () => void;
  language: AppSettings['language'];
  snapshot: EnvironmentSummarySnapshot;
  onCreate: (input: CreatePrInput) => Promise<CreatePrOutcome> | void;
  onOpenUrl: (url: string) => void;
}

export function CreatePullRequestDialog({
  isOpen,
  onClose,
  language,
  snapshot,
  onCreate,
  onOpenUrl,
}: CreatePullRequestDialogProps) {
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const instructions = useAppStore((state) => state.settings.gitPrInstructions)?.trim();
  const instructionsId = useId();
  const [submitting, setSubmitting] = useState(false);
  const [outcome, setOutcome] = useState<CreatePrOutcome | null>(null);
  const t = copy[language === 'zh' ? 'zh' : 'en'];

  useEffect(() => {
    if (isOpen) {
      setTitle('');
      setBody('');
      setSubmitting(false);
      setOutcome(null);
    }
  }, [isOpen]);

  const gate = resolveGate(snapshot);
  const gateText =
    gate === 'installGh'
      ? t.installGh
      : gate === 'branchMissing'
        ? t.branchMissing
        : t.switchBranch;

  // Codex git-settings「创建草稿拉取请求」默认值（设置页真实绑定）。
  const defaultDraft = useAppStore((state) => state.settings.gitCreateDraftPrDefault);

  const submit = async (draft: boolean) => {
    if (submitting || gate) return;
    setSubmitting(true);
    setOutcome(null);
    try {
      const result = await onCreate({
        title: title.trim() || undefined,
        body: body.trim() || undefined,
        draft,
      });
      setOutcome(result ?? { ok: false, error: t.error });
    } catch (error) {
      setOutcome({ ok: false, error: error instanceof Error ? error.message : t.error });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal isOpen={isOpen} onClose={onClose} title={t.title}>
      <div className="space-y-3">
        {outcome?.ok ? (
          <div className="space-y-3" data-create-pr-success>
            <p className="text-xs text-text-100" role="status">
              {t.successNamed.replace('{branch}', snapshot.branch).replace('{prLabel}', t.prLabel)}
            </p>
            <div className="flex justify-end gap-1.5">
              <button
                type="button"
                onClick={() => {
                  if (outcome.url) onOpenUrl(outcome.url);
                  onClose();
                }}
                className="min-h-7 rounded-md bg-accent px-3 text-xs text-accent-fg"
              >
                {t.openInBrowser}
              </button>
            </div>
          </div>
        ) : gate ? (
          <div className="space-y-3" data-create-pr-gate>
            <div className="flex items-center gap-1.5 text-xs text-text-400" role="status">
              <GitPullRequest size={14} className="shrink-0" />
              <span>{gateText}</span>
            </div>
            <div className="flex justify-end gap-1.5">
              <button
                type="button"
                onClick={onClose}
                className="min-h-7 rounded-md px-2 text-xs text-text-200 transition-colors hover:bg-control-hover hover:text-text-100"
              >
                {t.cancel}
              </button>
            </div>
          </div>
        ) : (
          <>
            <div
              className="flex min-w-0 items-center gap-1.5 text-xs text-text-400"
              data-create-pr-branch-row
            >
              <GitPullRequest size={14} className="shrink-0" />
              <span className="shrink-0">{t.newBranch}</span>
              <span className="truncate">{snapshot.branch || t.missingHeadBranch}</span>
              <span className="text-border-subtle">{t.branchArrow}</span>
              <span className="truncate">{snapshot.defaultBranch || t.missingBaseBranch}</span>
            </div>
            <input
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              placeholder={t.titlePlaceholder}
              aria-label={t.titleField}
              aria-describedby={instructions ? instructionsId : undefined}
              autoFocus
              className="w-full rounded-md border border-border-subtle bg-app px-2.5 py-2 text-xs text-text-100 outline-none placeholder:text-text-500 focus:border-accent"
            />
            <textarea
              value={body}
              onChange={(event) => setBody(event.target.value)}
              placeholder={t.messagePlaceholder}
              aria-label={t.message}
              aria-describedby={instructions ? instructionsId : undefined}
              rows={4}
              className="w-full resize-none rounded-md border border-border-subtle bg-app px-2.5 py-2 text-xs text-text-100 outline-none placeholder:text-text-500 focus:border-accent"
            />
            {instructions ? (
              <p
                id={instructionsId}
                className="whitespace-pre-wrap text-xs leading-5 text-text-400"
              >
                {instructions}
              </p>
            ) : null}
            {outcome && !outcome.ok ? (
              <div
                role="alert"
                className="rounded-md border border-border-subtle bg-app px-2.5 py-2"
                data-create-pr-error
              >
                <p className="text-xs text-text-200">{t.error}</p>
                {outcome.error ? (
                  <p className="mt-0.5 text-[11px] leading-4 text-text-500">{outcome.error}</p>
                ) : null}
              </div>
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
              {/* Codex git-settings「创建草稿拉取请求」默认开：主操作改为草稿。 */}
              <button
                type="button"
                disabled={submitting}
                onClick={() => void submit(!defaultDraft)}
                className={`min-h-7 rounded-md px-3 text-xs disabled:opacity-45 ${
                  defaultDraft ? 'bg-control-hover text-text-100' : 'bg-control-hover text-text-100'
                }`}
              >
                {t.createDraft}
              </button>
              <button
                type="button"
                disabled={submitting}
                onClick={() => void submit(defaultDraft)}
                className="min-h-7 rounded-md bg-accent px-3 text-xs text-accent-fg disabled:opacity-45"
              >
                {submitting ? t.creating : defaultDraft ? t.createDraft : t.confirm}
              </button>
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}
