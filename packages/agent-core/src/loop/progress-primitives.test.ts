import { describe, it, expect } from 'vitest';
import {
  validateClarificationQuestions,
  validateFocusUpdate,
  validateStepsUpdate,
} from './progress-primitives';

describe('Progress & clarification primitives', () => {
  it('validates update_focus and rejects empty or oversized focus strings', () => {
    const ok = validateFocusUpdate('  Inspecting   auth   flow  ');
    expect(ok.focus).toBe('Inspecting auth flow');
    expect(() => validateFocusUpdate('   ')).toThrow(/non-empty/);
    expect(() => validateFocusUpdate('a'.repeat(121))).toThrow(/at most 120/);
  });

  it('validates update_steps and computes accurate progress metrics', () => {
    const snap = validateStepsUpdate([
      { title: 'Read codebase', status: 'done' },
      { title: 'Implement fix', status: 'in_progress' },
      { title: 'Skip optional bench', status: 'skipped' },
      { title: 'Run CI', status: 'pending' },
    ]);
    expect(snap.totalCount).toBe(4);
    expect(snap.completedCount).toBe(2);
    expect(snap.inProgressCount).toBe(1);
    expect(snap.percent).toBe(50);

    expect(() => validateStepsUpdate([])).toThrow(/non-empty/);
    expect(() => validateStepsUpdate([{ title: 'Bad', status: 'unknown_status' }])).toThrow(
      /status must be one of/
    );
  });

  it('validates ask_question payloads and enforces option count bounds', () => {
    const payload = validateClarificationQuestions([
      {
        question: 'Which wire format should be default?',
        options: ['OpenAI Compatible (Recommended)', 'Anthropic Messages'],
        isMultiSelect: false,
      },
    ]);
    expect(payload.questions).toHaveLength(1);
    expect(payload.questions[0].isMultiSelect).toBe(false);

    expect(() =>
      validateClarificationQuestions([{ question: 'Too few?', options: ['Only one'] }])
    ).toThrow(/between 2 and 8/);
  });
});
