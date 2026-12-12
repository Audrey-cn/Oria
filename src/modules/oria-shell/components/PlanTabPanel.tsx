// NC 特有功能（不参与镜像对账）：Oria Core 执行计划（PlanStep）的右栏 tab 呈现。
// Codex 侧栏 tab 集无 plan tab（plan 仅存在于其摘要面板 section，见右栏契约 §0）。
import { useState } from 'react';
import {
  CheckCircle2,
  Circle,
  Loader2,
  MessageSquarePlus,
  Minus,
  Play,
  XCircle,
} from 'lucide-react';
import type { WorkbenchStep } from '../../../entities/run';

interface PlanTabPanelProps {
  language: 'zh' | 'en';
  steps: readonly WorkbenchStep[];
  /**
   * 'direct' awaits runtime acceptance before showing sent confirmation;
   * 'draft' fills the composer input without falsely claiming the turn started.
   */
  dispatchMode?: 'direct' | 'draft';
  onProceed?: () => void | boolean | Promise<void | boolean>;
  onRequestChanges?: (feedback: string) => void | boolean | Promise<void | boolean>;
}

const copy = {
  zh: {
    title: '执行计划',
    empty: '暂无执行计划',
    complete: '已完成',
    inProgress: '进行中',
    pending: '待处理',
    failed: '失败',
    skipped: '已跳过',
    annotate: '批注此步',
    notePlaceholder: '输入你对这一步的修改意见…',
    proceed: '批准执行',
    proceedDraft: '填入执行指令',
    requestChanges: '发送批注修改',
    requestChangesDraft: '将批注填入输入框',
    approved: '已发送执行指令',
    approvedDraft: '已填入输入框，请按发送',
    feedbackSent: '已发送批注反馈',
    feedbackDraft: '批注已填入输入框，请按发送',
    dispatchFailed: '发送失败，请重试',
  },
  en: {
    title: 'Execution Plan',
    empty: 'No execution plan',
    complete: 'Done',
    inProgress: 'In progress',
    pending: 'Pending',
    failed: 'Failed',
    skipped: 'Skipped',
    annotate: 'Comment on step',
    notePlaceholder: 'Add feedback or adjustment for this step…',
    proceed: 'Proceed',
    proceedDraft: 'Fill approval in composer',
    requestChanges: 'Request changes',
    requestChangesDraft: 'Fill comments in composer',
    approved: 'Execution approved',
    approvedDraft: 'Added to composer — press Send',
    feedbackSent: 'Feedback sent',
    feedbackDraft: 'Comments added to composer — press Send',
    dispatchFailed: 'Failed to dispatch — please retry',
  },
};

function StepIcon({ step }: { step: WorkbenchStep }) {
  if (step.failed) return <XCircle size={14} className="shrink-0 text-danger" />;
  if (step.skipped) return <Minus size={14} className="shrink-0 text-text-500" />;
  if (step.completed) return <CheckCircle2 size={14} className="shrink-0 text-success" />;
  if (step.inProgress) return <Loader2 size={14} className="shrink-0 animate-spin text-accent" />;
  return <Circle size={14} className="shrink-0 text-text-500" />;
}

function stepStatusLabel(step: WorkbenchStep, lang: 'zh' | 'en'): string {
  const t = copy[lang];
  if (step.failed) return t.failed;
  if (step.skipped) return t.skipped;
  if (step.completed) return t.complete;
  if (step.inProgress) return t.inProgress;
  return t.pending;
}

export function PlanTabPanel({
  language,
  steps,
  dispatchMode = 'direct',
  onProceed,
  onRequestChanges,
}: PlanTabPanelProps) {
  const t = copy[language];
  const isDraftMode = dispatchMode === 'draft';
  const [editingKey, setEditingKey] = useState<string | null>(null);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [submitting, setSubmitting] = useState(false);
  const [actionNotice, setActionNotice] = useState('');
  const [actionError, setActionError] = useState('');

  if (steps.length === 0) {
    return (
      <div className="flex h-full flex-col items-center justify-center px-6 text-center">
        <Circle size={24} className="mb-2 text-text-500" />
        <div className="text-xs text-text-500">{t.empty}</div>
      </div>
    );
  }

  const completedCount = steps.filter(
    (step) => step.completed && !step.failed && !step.skipped
  ).length;
  const allCompleted = completedCount === steps.length;
  const activeNotes = steps
    .map((step, index) => {
      const key = String(step.id ?? index);
      const note = notes[key]?.trim();
      return note ? { index: index + 1, description: step.description, note } : null;
    })
    .filter(
      (entry): entry is { index: number; description: string; note: string } => entry !== null
    );

  const prioritizeChanges = Boolean(onRequestChanges && activeNotes.length > 0);
  const primaryAction = 'bg-accent font-medium text-accent-fg transition-opacity hover:opacity-90';
  const secondaryAction =
    'border border-border-subtle bg-control text-text-200 transition-colors hover:bg-control-hover hover:text-text-100';

  const handleRequestChanges = async () => {
    if (!onRequestChanges || activeNotes.length === 0 || submitting) return;
    const header =
      language === 'zh'
        ? '请根据以下计划批注调整执行方案：'
        : 'Please revise the execution plan based on these step comments:';
    const lines = activeNotes.map(
      (item) =>
        `- ${language === 'zh' ? '步骤' : 'Step'} ${item.index} (${item.description}): ${item.note}`
    );
    setSubmitting(true);
    setActionError('');
    try {
      const ok = await onRequestChanges(`${header}\n${lines.join('\n')}`);
      if (ok === false) {
        setActionError(t.dispatchFailed);
        return;
      }
      if (!isDraftMode) {
        setNotes({});
      }
      setEditingKey(null);
      setActionNotice(isDraftMode ? t.feedbackDraft : t.feedbackSent);
    } catch {
      setActionError(t.dispatchFailed);
    } finally {
      setSubmitting(false);
    }
  };

  const handleProceed = async () => {
    if (!onProceed || submitting) return;
    setSubmitting(true);
    setActionError('');
    try {
      const ok = await onProceed();
      if (ok === false) {
        setActionError(t.dispatchFailed);
        return;
      }
      setActionNotice(isDraftMode ? t.approvedDraft : t.approved);
    } catch {
      setActionError(t.dispatchFailed);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="flex h-full flex-col overflow-hidden" data-plan-tab-panel>
      <div className="flex-1 overflow-y-auto p-3">
        <div className="mb-2 flex items-center justify-between">
          <span className="text-xs font-medium text-text-300">{t.title}</span>
          <span className="text-[10px] text-text-500">
            {completedCount}/{steps.length}
          </span>
        </div>
        <div className="flex flex-col gap-1">
          {steps.map((step, index) => {
            const key = String(step.id ?? index);
            const note = notes[key] ?? '';
            const isEditing = editingKey === key;
            return (
              <div
                key={key}
                className={`rounded-md px-2 py-1.5 text-xs ${
                  step.inProgress ? 'bg-accent/5' : step.completed ? 'opacity-60' : ''
                }`}
              >
                <div className="flex items-start gap-2">
                  <StepIcon step={step} />
                  <div className="min-w-0 flex-1">
                    <span
                      className={`block leading-4 ${step.completed ? 'text-text-400 line-through' : 'text-text-200'}`}
                    >
                      {step.description}
                    </span>
                    <span className="text-[10px] text-text-500">
                      {stepStatusLabel(step, language)}
                    </span>
                  </div>
                  {onRequestChanges && !step.completed ? (
                    <button
                      type="button"
                      aria-label={`${t.annotate} ${index + 1}`}
                      title={t.annotate}
                      className={`shrink-0 cursor-pointer rounded p-1 text-text-400 transition-colors hover:bg-control-hover hover:text-text-100 ${
                        note.trim() ? 'text-accent' : ''
                      }`}
                      onClick={() => setEditingKey(isEditing ? null : key)}
                    >
                      <MessageSquarePlus size={12} aria-hidden="true" />
                    </button>
                  ) : null}
                </div>
                {isEditing ? (
                  <textarea
                    rows={2}
                    value={note}
                    placeholder={t.notePlaceholder}
                    aria-label={`${t.annotate} ${index + 1}`}
                    onChange={(event) =>
                      setNotes((prev) => ({ ...prev, [key]: event.target.value }))
                    }
                    className="mt-1.5 w-full resize-none rounded border border-border-subtle bg-control px-2 py-1 text-[11px] text-text-100 outline-none focus:border-accent"
                  />
                ) : note.trim() ? (
                  <div className="mt-1 rounded border border-accent/25 bg-accent/5 px-2 py-1 text-[11px] text-text-200">
                    {note}
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      </div>
      {(onProceed || onRequestChanges) && !allCompleted ? (
        <div
          className="flex flex-wrap items-center justify-between gap-2 border-t border-border-subtle px-3 py-2"
          data-plan-approval-bar
        >
          {actionError ? (
            <span role="alert" className="text-[11px] text-danger">
              {actionError}
            </span>
          ) : actionNotice ? (
            <span className="text-[11px] text-text-400">{actionNotice}</span>
          ) : (
            <span className="text-[11px] text-text-500">
              {activeNotes.length > 0
                ? language === 'zh'
                  ? `已添加 ${activeNotes.length} 条批注`
                  : `${activeNotes.length} comment(s)`
                : ''}
            </span>
          )}
          <div className="flex items-center gap-1.5">
            {prioritizeChanges ? (
              <button
                type="button"
                disabled={submitting}
                onClick={() => void handleRequestChanges()}
                className={`cursor-pointer rounded-md px-2.5 py-1 text-xs disabled:opacity-50 ${primaryAction}`}
              >
                {isDraftMode ? t.requestChangesDraft : t.requestChanges}
              </button>
            ) : null}
            {onProceed ? (
              <button
                type="button"
                disabled={submitting}
                onClick={() => void handleProceed()}
                className={`inline-flex cursor-pointer items-center gap-1 rounded-md px-2.5 py-1 text-xs disabled:opacity-50 ${prioritizeChanges ? secondaryAction : primaryAction}`}
              >
                <Play size={11} aria-hidden="true" />
                <span>{isDraftMode ? t.proceedDraft : t.proceed}</span>
              </button>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}
