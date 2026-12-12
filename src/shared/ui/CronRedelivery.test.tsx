import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { CronRedelivery } from './CronRedelivery';

const redeliverHubCronJob = vi.fn();

function stubApi() {
  (globalThis as unknown as { window: unknown }).window = Object.assign(
    (globalThis as unknown as { window?: unknown }).window ?? globalThis,
    {
      electronAPI: {
        oriaCore: {
          redeliverHubCronJob,
          triggerHubCronJob: vi.fn(() => {
            throw new Error('trigger must never be called from redelivery');
          }),
        },
      },
    }
  );
}

afterEach(() => {
  cleanup();
  redeliverHubCronJob.mockReset();
  vi.restoreAllMocks();
});

describe('CronRedelivery', () => {
  it('renders the saved delivery target and states in both languages', () => {
    stubApi();
    const { rerender } = render(
      <CronRedelivery
        language="zh"
        profile={null}
        jobId="job-1"
        deliveryName="飞书群 A"
        redelivery={{ executionId: 'exec-1', state: 'available' }}
      />
    );
    expect(screen.getByText('飞书群 A')).toBeTruthy();
    expect(screen.getByTestId('cron-redelivery-state').textContent).toContain('可补发');
    rerender(
      <CronRedelivery
        language="en"
        profile={null}
        jobId="job-1"
        deliveryName="Feishu A"
        redelivery={{ executionId: 'exec-1', state: 'available' }}
      />
    );
    expect(screen.getByTestId('cron-redelivery-state').textContent).toContain('Ready to resend');
  });

  it('resends only after explicit confirmation and never triggers a run', async () => {
    stubApi();
    redeliverHubCronJob.mockResolvedValue({ id: 'job-1' });
    const onRefresh = vi.fn();
    render(
      <CronRedelivery
        language="en"
        profile="work"
        jobId="job-1"
        deliveryName="Inbox"
        redelivery={{ executionId: 'exec-1', state: 'available' }}
        onRefresh={onRefresh}
      />
    );
    // No send before the confirmation step.
    expect(screen.queryByTestId('cron-redelivery-send')).toBeNull();
    fireEvent.click(screen.getByTestId('cron-redelivery-start'));
    expect(screen.getByTestId('cron-redelivery-confirm').textContent).toContain(
      'Resend the original result only'
    );
    fireEvent.click(screen.getByTestId('cron-redelivery-send'));
    await waitFor(() => expect(redeliverHubCronJob).toHaveBeenCalledTimes(1));
    expect(redeliverHubCronJob).toHaveBeenCalledWith({
      profile: 'work',
      id: 'job-1',
      executionId: 'exec-1',
    });
    expect(onRefresh).toHaveBeenCalled();
  });

  it('guards against double submits and ignores repeated clicks while sending', async () => {
    stubApi();
    let release: (value: unknown) => void = () => {};
    redeliverHubCronJob.mockImplementation(
      () =>
        new Promise((resolve) => {
          release = resolve;
        })
    );
    render(
      <CronRedelivery
        language="en"
        profile={null}
        jobId="job-1"
        deliveryName="Inbox"
        redelivery={{ executionId: 'exec-1', state: 'available' }}
      />
    );
    fireEvent.click(screen.getByTestId('cron-redelivery-start'));
    const send = screen.getByTestId('cron-redelivery-send') as HTMLButtonElement;
    fireEvent.click(send);
    fireEvent.click(send);
    fireEvent.click(send);
    expect(redeliverHubCronJob).toHaveBeenCalledTimes(1);
    expect(send.disabled).toBe(true);
    release({});
    await waitFor(() =>
      expect(screen.getByTestId('cron-redelivery-state').getAttribute('data-state')).toBe('unknown')
    );
    expect(screen.queryByTestId('cron-redelivery-start')).toBeNull();
  });

  it('cancels the confirmation without resending', () => {
    stubApi();
    render(
      <CronRedelivery
        language="en"
        profile={null}
        jobId="job-1"
        deliveryName="Inbox"
        redelivery={{ executionId: 'exec-1', state: 'available' }}
      />
    );
    fireEvent.click(screen.getByTestId('cron-redelivery-start'));
    fireEvent.click(screen.getByTestId('cron-redelivery-cancel'));
    expect(redeliverHubCronJob).not.toHaveBeenCalled();
    expect(screen.getByTestId('cron-redelivery-start')).toBeTruthy();
  });

  it('never auto-resends without a confirmation and blocks non-available states', () => {
    stubApi();
    const onRefresh = vi.fn();
    const { rerender } = render(
      <CronRedelivery
        language="en"
        profile={null}
        jobId="job-1"
        deliveryName="Inbox"
        redelivery={{ executionId: 'exec-1', state: 'pending' }}
        onRefresh={onRefresh}
      />
    );
    expect(screen.queryByTestId('cron-redelivery-start')).toBeNull();
    expect(screen.getByTestId('cron-redelivery-blocked').textContent).toContain(
      'Nothing is resent automatically'
    );
    rerender(
      <CronRedelivery
        language="en"
        profile={null}
        jobId="job-1"
        deliveryName="Inbox"
        redelivery={{ executionId: 'exec-1', state: 'delivered' }}
        onRefresh={onRefresh}
      />
    );
    // "delivered" reports the ledger receipt, not a confirmed arrival.
    expect(screen.getByTestId('cron-redelivery-state').textContent).toContain(
      'not a confirmed arrival'
    );
    expect(screen.queryByTestId('cron-redelivery-start')).toBeNull();
    expect(redeliverHubCronJob).not.toHaveBeenCalled();
  });

  it('shows the empty and disabled paths without offering a resend', () => {
    stubApi();
    const { rerender } = render(
      <CronRedelivery language="zh" profile={null} jobId="job-1" deliveryName="收件箱" />
    );
    expect(screen.getByTestId('cron-redelivery-none').textContent).toContain('没有可补发的原结果');
    rerender(
      <CronRedelivery
        language="zh"
        profile={null}
        jobId="job-1"
        deliveryName="收件箱"
        redelivery={{ executionId: 'exec-1', state: 'available' }}
        disabled
      />
    );
    expect((screen.getByTestId('cron-redelivery-start') as HTMLButtonElement).disabled).toBe(true);
  });

  it('keeps the dialog usable when the resend request fails, and refreshes state', async () => {
    stubApi();
    redeliverHubCronJob.mockRejectedValue(new Error('connection lost'));
    const onRefresh = vi.fn();
    render(
      <CronRedelivery
        language="en"
        profile={null}
        jobId="job-1"
        deliveryName="Inbox"
        redelivery={{ executionId: 'exec-1', state: 'unknown' }}
        onRefresh={onRefresh}
      />
    );
    fireEvent.click(screen.getByTestId('cron-redelivery-refresh'));
    expect(onRefresh).toHaveBeenCalledTimes(1);
    // Unknown state: no auto-resend, and the lost-contact notice is shown.
    expect(screen.getByTestId('cron-redelivery-blocked').textContent).toContain(
      'could not be confirmed'
    );
    expect(redeliverHubCronJob).not.toHaveBeenCalled();
  });
});
