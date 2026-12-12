import { useState } from 'react';
import type { HarnessQuestionEvent } from './types';

export interface ClarificationQuestionCardProps {
  payload: HarnessQuestionEvent | null;
  embedded?: boolean;
  onSubmitAnswer: (formattedAnswer: string) => void;
  onFillDraft?: (answer: string) => void;
  onDismiss: () => void;
  language?: 'zh' | 'en';
}

export function ClarificationQuestionCard({ payload, ...props }: ClarificationQuestionCardProps) {
  if (!payload?.questions.length) return null;
  return <ClarificationQuestionForm key={payload.createdAt} payload={payload} {...props} />;
}

function ClarificationQuestionForm({
  payload,
  onSubmitAnswer,
  onFillDraft,
  onDismiss,
  language = 'zh',
  embedded = false,
}: Omit<ClarificationQuestionCardProps, 'payload'> & { payload: HarnessQuestionEvent }) {
  const [selections, setSelections] = useState<Record<number, string[]>>({});
  const [customNote, setCustomNote] = useState('');

  const chinese = language === 'zh';

  const toggleOption = (qIndex: number, option: string, isMultiSelect: boolean) => {
    setSelections((prev) => {
      const current = prev[qIndex] ?? [];
      if (isMultiSelect) {
        const next = current.includes(option)
          ? current.filter((item) => item !== option)
          : [...current, option];
        return { ...prev, [qIndex]: next };
      }
      return { ...prev, [qIndex]: [option] };
    });
  };

  const dismiss = () => {
    setSelections({});
    setCustomNote('');
    onDismiss();
  };

  const applyAnswer = (onAnswer: (answer: string) => void) => {
    const lines = payload.questions.map((q, idx) => {
      const picked = selections[idx] ?? [];
      const answer = picked.join(', ') || (chinese ? '(未选择)' : '(No option selected)');
      return `${idx + 1}. ${q.question} → ${answer}`;
    });
    if (customNote.trim()) {
      lines.push(chinese ? `补充说明：${customNote.trim()}` : `Note: ${customNote.trim()}`);
    }
    onAnswer(lines.join('\n'));
    dismiss();
  };

  return (
    <div
      data-testid="clarification-question-card"
      className={
        embedded
          ? 'workbench-inline-question text-xs'
          : 'mx-auto mb-2 w-full max-w-3xl rounded-xl border border-[var(--oria-border-subtle)] bg-[var(--oria-surface-elevated)] p-3.5 text-xs text-[var(--oria-text-primary)] [box-shadow:var(--oria-card-top-sheen),var(--shadow-popover)]'
      }
    >
      <div className="mb-2 flex items-center justify-end gap-3 [&>span]:mr-auto">
        <span className={embedded ? 'sr-only' : 'font-semibold'}>
          {chinese ? '请确认选项' : 'Choose options'}
        </span>
        <button
          type="button"
          onClick={dismiss}
          className="rounded text-[var(--oria-text-secondary)] hover:text-[var(--oria-text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-ring"
        >
          {chinese ? '忽略' : 'Dismiss'}
        </button>
      </div>

      <div className="space-y-3">
        {payload.questions.map((q, qIdx) => {
          const picked = selections[qIdx] ?? [];
          return (
            <div key={`${qIdx}-${q.question}`} className="space-y-1.5">
              <div className="font-medium">
                {qIdx + 1}. {q.question}
                {q.isMultiSelect ? (
                  <span className="ml-1.5 text-[11px] text-[var(--oria-text-secondary)]">
                    {chinese ? '(可多选)' : '(Select multiple)'}
                  </span>
                ) : null}
              </div>
              <div className="flex flex-wrap gap-1.5">
                {q.options.map((opt) => {
                  const active = picked.includes(opt);
                  return (
                    <button
                      key={opt}
                      type="button"
                      aria-pressed={active}
                      onClick={() => toggleOption(qIdx, opt, q.isMultiSelect)}
                      className={`rounded-lg border px-2.5 py-1 text-left transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-ring ${
                        active
                          ? 'border-[var(--oria-accent)] bg-[var(--oria-accent-muted)] text-[var(--oria-text-primary)]'
                          : 'border-[var(--oria-border-subtle)] bg-[var(--oria-control-bg)] text-[var(--oria-text-secondary)] hover:bg-[var(--oria-control-hover)]'
                      }`}
                    >
                      {opt}
                    </button>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-2">
        <input
          type="text"
          value={customNote}
          onChange={(e) => setCustomNote(e.target.value)}
          placeholder={chinese ? '可选补充说明...' : 'Optional note...'}
          className="min-w-0 flex-1 rounded-lg border border-[var(--oria-border-subtle)] bg-[var(--oria-control-bg)] px-2.5 py-1.5 text-xs text-[var(--oria-text-primary)] outline-none placeholder:text-[var(--oria-text-secondary)] focus:border-[var(--oria-accent)]"
        />
        {onFillDraft ? (
          <button
            type="button"
            onClick={() => applyAnswer(onFillDraft)}
            className="rounded-lg px-2.5 py-1.5 text-[var(--oria-text-secondary)] hover:bg-[var(--oria-control-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-ring"
          >
            {chinese ? '填入草稿' : 'Edit in draft'}
          </button>
        ) : null}
        <button
          type="button"
          onClick={() => applyAnswer(onSubmitAnswer)}
          className="rounded-lg bg-[var(--oria-accent)] px-3 py-1.5 font-medium text-[var(--oria-accent-fg)] hover:bg-[var(--oria-accent-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-ring"
        >
          {chinese ? '确认提交' : 'Send answer'}
        </button>
      </div>
    </div>
  );
}
