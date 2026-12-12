import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { HarnessProgressBar } from '../../src/modules/harness-ui/HarnessProgressBar';
import { ClarificationQuestionCard } from '../../src/modules/harness-ui/ClarificationQuestionCard';
import { BrowserHostFactsBadge } from '../../src/modules/harness-ui/BrowserHostFactsBadge';

describe('Harness Renderer UI components (H6)', () => {
  it('renders HarnessProgressBar collapsed pill and expands ordered steps checklist', () => {
    const onDismiss = vi.fn();
    render(
      <HarnessProgressBar
        focus={{ focus: 'Running unit tests', updatedAt: '2026-12-06T00:00:00Z' }}
        steps={{
          steps: [
            { title: 'Edit core tool', status: 'done' },
            { title: 'Run verification', status: 'in_progress' },
          ],
          totalCount: 2,
          completedCount: 1,
          inProgressCount: 1,
          failedCount: 0,
          percent: 50,
          updatedAt: '2026-12-06T00:00:00Z',
        }}
        onDismiss={onDismiss}
      />
    );

    expect(screen.getByTestId('harness-progress-bar')).toBeTruthy();
    expect(screen.getByText('Running unit tests')).toBeTruthy();
    expect(screen.getByText('1/2 · 50%')).toBeTruthy();

    // Expand checklist
    fireEvent.click(screen.getByText('Running unit tests'));
    expect(screen.getByText('Edit core tool')).toBeTruthy();
    expect(screen.getByText('Run verification')).toBeTruthy();

    fireEvent.click(screen.getByLabelText('Dismiss progress'));
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it('collects selected options and custom note in ClarificationQuestionCard', () => {
    const onSubmitAnswer = vi.fn();
    const onDismiss = vi.fn();

    render(
      <ClarificationQuestionCard
        payload={{
          questions: [
            {
              question: 'Choose API format',
              options: ['OpenAI Compatible', 'Anthropic Messages'],
              isMultiSelect: false,
            },
          ],
          createdAt: '2026-12-06T00:00:00Z',
        }}
        onSubmitAnswer={onSubmitAnswer}
        onDismiss={onDismiss}
      />
    );

    fireEvent.click(screen.getByText('OpenAI Compatible'));
    fireEvent.change(screen.getByPlaceholderText('可选补充说明...'), {
      target: { value: '本地 vLLM 优先' },
    });
    expect(screen.queryByRole('button', { name: '填入草稿' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '确认提交' }));

    expect(onSubmitAnswer).toHaveBeenCalledTimes(1);
    expect(onSubmitAnswer).toHaveBeenCalledWith(
      '1. Choose API format → OpenAI Compatible\n补充说明：本地 vLLM 优先'
    );
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it('fills an editable draft without submitting an answer', () => {
    const onSubmitAnswer = vi.fn();
    const onFillDraft = vi.fn();
    const onDismiss = vi.fn();
    render(
      <ClarificationQuestionCard
        payload={{
          questions: [{ question: 'Choose format', options: ['JSON'], isMultiSelect: false }],
          createdAt: '2026-12-06T00:00:00Z',
        }}
        onSubmitAnswer={onSubmitAnswer}
        onFillDraft={onFillDraft}
        onDismiss={onDismiss}
        language="en"
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'JSON' }));
    fireEvent.click(screen.getByRole('button', { name: 'Edit in draft' }));
    expect(onFillDraft).toHaveBeenCalledExactlyOnceWith('1. Choose format → JSON');
    expect(onSubmitAnswer).not.toHaveBeenCalled();
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it('displays BrowserHostFactsBadge verified counts, unverified-origin warning, and pause banner', () => {
    render(
      <BrowserHostFactsBadge
        hostFacts={{
          visitedOrigins: ['https://shop.example.com'],
          blockedOrigins: [{ origin: 'https://checkout.stripe.com', reason: 'payment_host' }],
          evidenceScreenshots: [
            { path: '/tmp/step-1.png', sha256: 'abc', origin: 'https://shop.example.com' },
          ],
          pauseReason: 'PAYMENT_REQUIRED',
        }}
        claimAudit={{
          claimedOrigins: ['https://shop.example.com', 'https://hallucinated.invalid'],
          unverifiedOrigins: ['https://hallucinated.invalid'],
        }}
      />
    );

    expect(screen.getByTestId('browser-host-facts-badge')).toBeTruthy();
    expect(screen.getByText('https://shop.example.com')).toBeTruthy();
    expect(screen.getByText('取证截图 · 1')).toBeTruthy();
    expect(screen.getByTestId('unverified-origin-warning').textContent).toContain(
      '1 个未核验站点声明'
    );
    expect(screen.getByTestId('browser-pause-banner').textContent).toContain('PAYMENT_REQUIRED');
  });
});
