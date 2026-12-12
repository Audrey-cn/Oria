import { oriaStarterRoutines } from '../lib/oriaStarterRoutines';
import './LaunchTaskDraftNotice.css';

export interface LaunchTaskDraftConflict {
  routineId: string;
  prompt: string;
}

export interface LaunchTaskDraftNoticeProps {
  /** UI language: 'zh' or 'en' (anything else falls back to English). */
  language: string;
  /** Current composer draft text. */
  draft: string;
  /** Precomputed routine conflict supplied by the parent (if any). */
  conflict?: LaunchTaskDraftConflict | null;
  /** Called when the user asks to append the routine prompt into the draft. */
  onAppend: () => void;
  /** Called when the user keeps the draft as-is. */
  onKeep: () => void;
  /** Shown as the primary action for an exact daily-brief match. */
  setupAction?: string;
  /** Opened lazily only after the user clicks the setup action. */
  onSetup?: () => void;
}

const COPY = {
  zh: {
    matchedNote: '草稿，未开启',
    conflictHint: '你已经有一份草稿。要把这个任务加到末尾吗？',
    append: '追加到草稿',
    keep: '保留原稿',
  },
  en: {
    matchedNote: 'draft, not enabled',
    conflictHint: 'You already have a draft. Add this routine to it?',
    append: 'Append to draft',
    keep: 'Keep original',
  },
} as const;

/** The onboarding routine whose exact draft match can open the routine composer. */
export const LAUNCH_TASK_SETUP_ROUTINE_ID = 'daily-brief';
/** Never sent to the assistant: this is only the routine's execution prompt. */
export const LAUNCH_TASK_SETUP_PROMPT = {
  zh: '汇总今天的重点和待办事项，生成一份简明早报。',
  en: 'Summarize today’s priorities and to-dos into a concise morning brief.',
} as const;

/**
 * True only when the draft is exactly the starter routine's preset text.
 * A draft with manual edits (or extra content) never matches.
 */
export function matchesLaunchTaskSetupPreset(
  draft: string,
  prompt: string | undefined,
  routineId: string | undefined
): boolean {
  if (routineId !== LAUNCH_TASK_SETUP_ROUTINE_ID) return false;
  const text = draft.trim();
  return !!text && text === (prompt ?? '').trim();
}

/**
 * Merge a routine prompt into the composer draft while preserving the original
 * text and never duplicating content that is already there.
 */
export function mergeLaunchTaskDraft(current: string, prompt: string): string {
  const target = prompt.trim();
  if (!target) return current;
  if (!current.trim()) return prompt;
  if (current.includes(prompt) || current.includes(target)) return current;
  return `${current.trimEnd()}\n\n${prompt}`;
}

/**
 * Shows which starter routine the composer draft already matches (or which
 * routine the parent flagged as a conflict). Pure rendering: it performs no
 * side effects and never appends into the draft on its own.
 */
export function LaunchTaskDraftNotice({
  language,
  draft,
  conflict,
  onAppend,
  onKeep,
  setupAction,
  onSetup,
}: LaunchTaskDraftNoticeProps) {
  const copy = COPY[language === 'zh' ? 'zh' : 'en'];
  const routine = oriaStarterRoutines.find((r) =>
    conflict
      ? conflict.routineId === r.id
      : draft.includes(r.zhPrompt) || draft.includes(r.enPrompt)
  );
  if (!routine && !conflict) return null;
  const title = language === 'zh' ? routine?.zhTitle : routine?.enTitle;
  const note = copy.matchedNote;
  return (
    <div
      className="launch-task-draft-notice"
      role="status"
      aria-live="polite"
      data-routine-id={routine?.id}
    >
      {conflict && <p className="launch-task-draft-notice__hint">{copy.conflictHint}</p>}
      <p className="launch-task-draft-notice__note">{title ? `${title} · ${note}` : note}</p>
      {conflict ? (
        <div className="launch-task-draft-notice__actions">
          <button type="button" className="launch-task-draft-notice__append" onClick={onAppend}>
            {copy.append}
          </button>
          <button type="button" className="launch-task-draft-notice__keep" onClick={onKeep}>
            {copy.keep}
          </button>
        </div>
      ) : (
        setupAction &&
        onSetup && (
          <div className="launch-task-draft-notice__actions">
            <button
              type="button"
              className="launch-task-draft-notice__setup"
              data-launch-task-setup
              onClick={onSetup}
            >
              {setupAction}
            </button>
          </div>
        )
      )}
    </div>
  );
}
