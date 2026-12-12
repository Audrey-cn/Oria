import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ClarifyReceipt, getClarifyReceiptAnswer } from '../../src/shared/ui/ClarifyReceipt';

describe('resolved clarify receipt', () => {
  it('collapses the answered runtime result to one localized line without a form', () => {
    const answer = getClarifyReceiptAnswer(
      'clarify',
      'complete',
      JSON.stringify({
        responses: [{ status: 'answered', question: 'Where?', user_response: 'Staging' }],
        outcome: 'submitted',
      })
    );
    expect(answer).toBe('Staging');
    const en = renderToStaticMarkup(<ClarifyReceipt answer={answer!} language="en" />);
    const zh = renderToStaticMarkup(<ClarifyReceipt answer={answer!} language="zh" />);
    expect(en).toContain('Selected: Staging');
    expect(zh).toContain('已选择：Staging');
    expect(en).not.toContain('<form');
    expect(en).not.toContain('<button');
    expect(en).not.toContain('Where?');
    expect(en).toContain('truncate');
  });

  it('keeps every answered question and readable multi-select choices', () => {
    expect(
      getClarifyReceiptAnswer('clarify', 'complete', {
        outcome: 'submitted',
        responses: [
          { status: 'answered', user_response: ['Linux', 'macOS'] },
          { status: 'skipped', user_response: null },
          { status: 'answered', user_response: 'Ship\n tomorrow' },
        ],
      })
    ).toBe('Linux, macOS · Ship tomorrow');
  });

  it.each([
    ['running', { responses: [{ status: 'answered', user_response: 'Staging' }] }],
    ['error', { responses: [{ status: 'answered', user_response: 'Staging' }] }],
    ['complete', { error: 'Unavailable', user_response: 'Staging' }],
    ['complete', { responses: [{ status: 'skipped', user_response: null }], outcome: 'dismissed' }],
    ['complete', { responses: [{ status: 'unanswered', user_response: 'Staging' }] }],
    ['complete', '{broken json'],
    ['complete', { responses: [{ status: 'answered', user_response: { secret: 'hidden' } }] }],
  ])(
    'preserves the full tool row when %s does not provide a confirmed answer',
    (status, result) => {
      expect(getClarifyReceiptAnswer('clarify', status, result)).toBeNull();
    }
  );

  it('accepts legacy answered results without interpreting unrelated tools', () => {
    expect(getClarifyReceiptAnswer('clarify', 'complete', { user_response: 'Production' })).toBe(
      'Production'
    );
    expect(getClarifyReceiptAnswer('clarify', 'complete', { answer: '["A","B"]' })).toBe('A, B');
    expect(getClarifyReceiptAnswer('secret', 'complete', { user_response: 'token' })).toBeNull();
  });
});
