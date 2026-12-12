/**
 * progress-primitives — Antigravity-aligned structured live status, ordered
 * step checklist, and multi-choice clarification contracts.
 *
 * Pure validation and state normalization in @oria/agent-core so every model
 * backend (regardless of size or vendor) emits consistent, legible progress UI.
 */

export type ProgressStepStatus = 'pending' | 'in_progress' | 'done' | 'skipped' | 'failed';

export interface ProgressStepItem {
  title: string;
  status: ProgressStepStatus;
}

export interface ProgressFocusState {
  focus: string;
  updatedAt: string;
}

export interface ProgressStepsSnapshot {
  steps: ProgressStepItem[];
  totalCount: number;
  completedCount: number;
  inProgressCount: number;
  failedCount: number;
  percent: number;
  updatedAt: string;
}

export interface ClarificationQuestionItem {
  question: string;
  options: string[];
  isMultiSelect: boolean;
}

export interface ClarificationPromptPayload {
  questions: ClarificationQuestionItem[];
  createdAt: string;
}

const VALID_STEP_STATUSES = new Set<ProgressStepStatus>([
  'pending',
  'in_progress',
  'done',
  'skipped',
  'failed',
]);

const MAX_FOCUS_CHARS = 120;
const MAX_STEPS = 12;
const MAX_STEP_TITLE_CHARS = 120;
const MAX_QUESTIONS = 4;
const MIN_OPTIONS_PER_QUESTION = 2;
const MAX_OPTIONS_PER_QUESTION = 8;

export function validateFocusUpdate(rawFocus: unknown): ProgressFocusState {
  if (typeof rawFocus !== 'string') {
    throw new Error('update_focus requires a non-empty string "focus".');
  }
  const focus = rawFocus.trim().replace(/\s+/g, ' ');
  if (!focus) {
    throw new Error('update_focus requires a non-empty string "focus".');
  }
  if (focus.length > MAX_FOCUS_CHARS) {
    throw new Error(`update_focus "focus" must be at most ${MAX_FOCUS_CHARS} characters.`);
  }
  return {
    focus,
    updatedAt: new Date().toISOString(),
  };
}

export function validateStepsUpdate(rawSteps: unknown): ProgressStepsSnapshot {
  if (!Array.isArray(rawSteps) || rawSteps.length === 0) {
    throw new Error('update_steps requires a non-empty "steps" array (1 to 12 items).');
  }
  if (rawSteps.length > MAX_STEPS) {
    throw new Error(`update_steps supports at most ${MAX_STEPS} steps.`);
  }

  const steps: ProgressStepItem[] = [];
  let completedCount = 0;
  let inProgressCount = 0;
  let failedCount = 0;

  for (let i = 0; i < rawSteps.length; i += 1) {
    const item = rawSteps[i];
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new Error(`update_steps steps[${i}] must be an object with "title" and "status".`);
    }
    const rec = item as Record<string, unknown>;
    const title = typeof rec.title === 'string' ? rec.title.trim().replace(/\s+/g, ' ') : '';
    if (!title || title.length > MAX_STEP_TITLE_CHARS) {
      throw new Error(
        `update_steps steps[${i}].title must be a non-empty string (<= ${MAX_STEP_TITLE_CHARS} chars).`
      );
    }
    const status = rec.status as ProgressStepStatus;
    if (typeof status !== 'string' || !VALID_STEP_STATUSES.has(status)) {
      throw new Error(
        `update_steps steps[${i}].status must be one of: pending, in_progress, done, skipped, failed.`
      );
    }
    if (status === 'done' || status === 'skipped') completedCount += 1;
    else if (status === 'in_progress') inProgressCount += 1;
    else if (status === 'failed') failedCount += 1;
    steps.push({ title, status });
  }

  const totalCount = steps.length;
  const percent = Math.round((completedCount / totalCount) * 100);

  return {
    steps,
    totalCount,
    completedCount,
    inProgressCount,
    failedCount,
    percent,
    updatedAt: new Date().toISOString(),
  };
}

export function validateClarificationQuestions(rawQuestions: unknown): ClarificationPromptPayload {
  if (!Array.isArray(rawQuestions) || rawQuestions.length === 0) {
    throw new Error('ask_question requires a non-empty "questions" array.');
  }
  if (rawQuestions.length > MAX_QUESTIONS) {
    throw new Error(`ask_question supports at most ${MAX_QUESTIONS} questions per call.`);
  }

  const questions: ClarificationQuestionItem[] = [];
  for (let i = 0; i < rawQuestions.length; i += 1) {
    const item = rawQuestions[i];
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new Error(`ask_question questions[${i}] must be an object.`);
    }
    const rec = item as Record<string, unknown>;
    const question = typeof rec.question === 'string' ? rec.question.trim() : '';
    if (!question) {
      throw new Error(`ask_question questions[${i}].question must be a non-empty string.`);
    }
    if (
      !Array.isArray(rec.options) ||
      rec.options.length < MIN_OPTIONS_PER_QUESTION ||
      rec.options.length > MAX_OPTIONS_PER_QUESTION
    ) {
      throw new Error(
        `ask_question questions[${i}].options must contain between ${MIN_OPTIONS_PER_QUESTION} and ${MAX_OPTIONS_PER_QUESTION} strings.`
      );
    }
    const options: string[] = [];
    for (let j = 0; j < rec.options.length; j += 1) {
      const opt = typeof rec.options[j] === 'string' ? rec.options[j].trim() : '';
      if (!opt) {
        throw new Error(`ask_question questions[${i}].options[${j}] must be a non-empty string.`);
      }
      options.push(opt);
    }
    const isMultiSelect = rec.isMultiSelect === true || rec.is_multi_select === true;
    questions.push({ question, options, isMultiSelect });
  }

  return {
    questions,
    createdAt: new Date().toISOString(),
  };
}
