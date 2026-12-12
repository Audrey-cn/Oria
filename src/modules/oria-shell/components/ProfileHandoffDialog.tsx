import { useBrowserViewOcclusion } from '../../../shared/lib/browserViewOcclusion';
import { motion } from 'motion/react';
import { FilePlus2, X } from 'lucide-react';
import { useState } from 'react';

import type { AppSettings } from '../../../types';
import type { OriaCoreProfileHandoffPhase, OriaCoreProfileHandoffPreview } from '../model/types';

interface ProfileHandoffDialogProps {
  preview: OriaCoreProfileHandoffPreview;
  phase: OriaCoreProfileHandoffPhase;
  selectedAttachments: Array<{ id: string; filename: string }>;
  onAttachmentsChange(attachments: Array<{ id: string; filename: string }>): Promise<boolean>;
  onConfirm(): Promise<string | null>;
  onCancel(): Promise<boolean>;
  onOpenTarget(): Promise<boolean>;
  language: AppSettings['language'];
}

const ATTACHMENT_ID = /^sha256:[a-f0-9]{64}$/;

function agentName(profile: string | null): string {
  if (!profile) return 'Default Agent';
  return `${profile.charAt(0).toUpperCase()}${profile.slice(1)} Agent`;
}

function DetailList({ title, items }: { title: string; items: readonly string[] }) {
  return (
    <section>
      <h3 className="text-xs font-semibold uppercase tracking-wide text-text-400">{title}</h3>
      {items.length ? (
        <ul className="mt-1 space-y-1 text-sm leading-5 text-text-200">
          {items.map((item) => (
            <li key={item} className="before:mr-2 before:text-text-500 before:content-['•']">
              {item}
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-1 text-sm text-text-500">—</p>
      )}
    </section>
  );
}

export function ProfileHandoffDialog({
  preview,
  phase,
  selectedAttachments,
  onAttachmentsChange,
  onConfirm,
  onCancel,
  onOpenTarget,
  language,
}: ProfileHandoffDialogProps) {
  useBrowserViewOcclusion(true);
  const [isSelecting, setIsSelecting] = useState(false);
  const zh = language === 'zh';
  const labels = zh
    ? {
        title: '转交给其他 Agent',
        objective: '目标',
        originalRequest: '原始请求',
        facts: '已确认事实',
        decisions: '决策',
        completed: '已完成',
        remaining: '待办',
        risks: '风险',
        attachments: '已批准附件',
        addAttachments: '选择附件',
        available: '目标 Profile 可用',
        unavailable: '目标 Profile 不可用',
        sameWorkspace: '同一工作区',
        differentWorkspace: '不同工作区',
        expires: '失效时间',
        cancel: '取消',
        confirm: '确认转交',
        committing: '正在转交…',
        recovery: '转交已提交，但新对话未能自动打开。',
        openTarget: '打开目标对话',
        remove: '移除附件',
      }
    : {
        title: 'Hand off to another Agent',
        objective: 'Objective',
        originalRequest: 'Original request',
        facts: 'Confirmed facts',
        decisions: 'Decisions',
        completed: 'Completed work',
        remaining: 'Remaining work',
        risks: 'Risks',
        attachments: 'Approved attachments',
        addAttachments: 'Select attachments',
        available: 'Target Profile available',
        unavailable: 'Target Profile unavailable',
        sameWorkspace: 'Same workspace',
        differentWorkspace: 'Different workspace',
        expires: 'Expires',
        cancel: 'Cancel',
        confirm: 'Confirm handoff',
        committing: 'Committing…',
        recovery: 'The handoff was committed, but the target conversation did not open.',
        openTarget: 'Open target conversation',
        remove: 'Remove attachment',
      };

  const selectAttachments = async () => {
    const selectFiles = window.electronAPI.filesystem?.selectFiles;
    if (!selectFiles || isSelecting) return;
    setIsSelecting(true);
    try {
      const selected = (await selectFiles()).filter(
        (attachment) => ATTACHMENT_ID.test(attachment.id) && attachment.filename.trim()
      );
      const next = new Map(selectedAttachments.map((attachment) => [attachment.id, attachment]));
      selected.forEach((attachment) => next.set(attachment.id, attachment));
      await onAttachmentsChange([...next.values()]);
    } finally {
      setIsSelecting(false);
    }
  };

  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      transition={{ duration: 0.25, ease: [0.23, 1, 0.32, 1] }}
      className="fixed inset-0 z-modal flex items-center justify-center scrim-modal"
    >
      <motion.div
        initial={{ opacity: 0, scale: 0.95 }}
        animate={{ opacity: 1, scale: 1 }}
        transition={{ duration: 0.18, ease: [0.23, 1, 0.32, 1] }}
        data-oria-core-profile-handoff-dialog
        role="dialog"
        aria-modal="true"
        aria-labelledby="oria-core-profile-handoff-title"
        className="max-h-[86vh] w-[560px] max-w-[92vw] overflow-y-auto rounded-2xl border border-border surface-panel-elevated p-5 shadow-modal"
      >
        <h2 id="oria-core-profile-handoff-title" className="text-sm font-semibold text-text-100">
          {labels.title}
        </h2>
        <div className="mt-3 flex items-center gap-3 rounded-lg bg-control/45 px-3 py-2 text-sm">
          <span className="font-medium text-text-200">{agentName(preview.source.profile)}</span>
          <span aria-hidden="true" className="text-text-500">
            →
          </span>
          <span className="font-medium text-accent-brand">{agentName(preview.targetProfile)}</span>
        </div>

        <div className="mt-4 grid gap-4 sm:grid-cols-2">
          <section>
            <h3 className="text-xs font-semibold uppercase tracking-wide text-text-400">
              {labels.objective}
            </h3>
            <p className="mt-1 text-sm leading-5 text-text-200">{preview.context.objective}</p>
          </section>
          <section>
            <h3 className="text-xs font-semibold uppercase tracking-wide text-text-400">
              {labels.originalRequest}
            </h3>
            <p className="mt-1 text-sm leading-5 text-text-200">
              {preview.context.originalRequest}
            </p>
          </section>
          <DetailList title={labels.facts} items={preview.context.facts} />
          <DetailList title={labels.decisions} items={preview.context.decisions} />
          <DetailList title={labels.completed} items={preview.context.completed} />
          <DetailList title={labels.remaining} items={preview.context.remaining} />
          <DetailList title={labels.risks} items={preview.context.risks} />
        </div>

        <section className="mt-4 rounded-lg border border-border-subtle p-3">
          <div className="flex items-center justify-between gap-3">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-text-400">
              {labels.attachments}
            </h3>
            <button
              type="button"
              data-oria-core-handoff-add-attachments
              disabled={isSelecting || phase !== 'review'}
              onClick={() => void selectAttachments()}
              className="inline-flex items-center gap-1.5 rounded-md bg-control px-2.5 py-1.5 text-xs text-text-300 hover:bg-control-hover disabled:opacity-50"
            >
              <FilePlus2 size={13} />
              {labels.addAttachments}
            </button>
          </div>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {selectedAttachments.length ? (
              selectedAttachments.map((attachment) => (
                <span
                  key={attachment.id}
                  className="inline-flex max-w-[260px] items-center gap-1.5 rounded-md bg-control px-2 py-1 text-xs text-text-300"
                >
                  <span className="truncate">{attachment.filename}</span>
                  <button
                    type="button"
                    aria-label={`${labels.remove}: ${attachment.filename}`}
                    disabled={phase !== 'review'}
                    onClick={() =>
                      void onAttachmentsChange(
                        selectedAttachments.filter((item) => item.id !== attachment.id)
                      )
                    }
                    className="rounded p-0.5 text-text-500 hover:bg-control-hover hover:text-text-200"
                  >
                    <X size={12} />
                  </button>
                </span>
              ))
            ) : (
              <span className="text-xs text-text-500">—</span>
            )}
          </div>
        </section>

        <div className="mt-4 flex flex-wrap gap-2 text-xs text-text-400">
          <span className="rounded-md bg-control px-2 py-1">
            {preview.capabilities.profileAvailable ? labels.available : labels.unavailable}
          </span>
          <span className="rounded-md bg-control px-2 py-1">
            {preview.capabilities.sameWorkspace ? labels.sameWorkspace : labels.differentWorkspace}
          </span>
          <span className="rounded-md bg-control px-2 py-1">
            {labels.expires}: {new Date(preview.expiresAt).toLocaleString()}
          </span>
        </div>

        {phase === 'recovery-required' ? (
          <div className="mt-4 rounded-lg border border-warning/40 bg-warning/10 p-3 text-sm text-text-200">
            <p>{labels.recovery}</p>
            <button
              type="button"
              onClick={() => void onOpenTarget()}
              className="mt-2 rounded-md bg-accent px-3 py-1.5 text-sm text-accent-fg hover:bg-accent-hover"
            >
              {labels.openTarget}
            </button>
          </div>
        ) : null}

        <div className="mt-5 flex items-center justify-end gap-2">
          <button
            type="button"
            disabled={phase === 'committing' || phase === 'preparing'}
            onClick={() => void onCancel()}
            className="h-8 rounded-md bg-control px-3 text-sm text-text-300 hover:bg-control-hover disabled:opacity-50"
          >
            {labels.cancel}
          </button>
          {phase !== 'recovery-required' ? (
            <button
              type="button"
              autoFocus
              disabled={phase !== 'review' || !preview.capabilities.profileAvailable}
              onClick={() => void onConfirm()}
              className="h-8 rounded-md bg-accent px-3 text-sm text-accent-fg hover:bg-accent-hover disabled:opacity-50"
            >
              {phase === 'committing' ? labels.committing : labels.confirm}
            </button>
          ) : null}
        </div>
      </motion.div>
    </motion.div>
  );
}
