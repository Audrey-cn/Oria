import { describe, expect, it, vi } from 'vitest';
import { evaluateAttemptRecovery } from '../../electron/modules/bot-task-ledger/admission-recovery';
import {
  createComputerIndicator,
  escapeIndicatorHtml,
  renderComputerIndicatorHtml,
} from '../../electron/app/computer-indicator';

describe('Wave 22: Blueprint 100% Closure (Admission Recovery + OS Computer Indicator)', () => {
  it('verifies native admissionId receipts before deciding adopt/settle/pause/retry', () => {
    expect(
      evaluateAttemptRecovery(
        { taskId: 't1', attemptIndex: 1, admissionId: 'adm-1', hasSideEffects: true },
        { admissionId: 'adm-1', status: 'running' }
      ).action
    ).toBe('adopt');

    expect(
      evaluateAttemptRecovery(
        { taskId: 't1', attemptIndex: 1, admissionId: 'adm-1', hasSideEffects: true },
        { admissionId: 'adm-1', status: 'completed', outputSummary: 'Done' }
      )
    ).toMatchObject({ action: 'settle', outputSummary: 'Done' });

    expect(
      evaluateAttemptRecovery(
        { taskId: 't1', attemptIndex: 1, admissionId: 'adm-1', hasSideEffects: true },
        null
      ).action
    ).toBe('pause-unknown');

    expect(
      evaluateAttemptRecovery({ taskId: 't2', attemptIndex: 1, hasSideEffects: false }, null).action
    ).toBe('retry');
  });

  it('escapes HTML safely and manages non-focus-stealing showInactive OS indicator lifecycle', () => {
    expect(escapeIndicatorHtml('<script>alert("x")</script>')).toBe(
      '&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;'
    );
    const html = renderComputerIndicatorHtml([
      { id: 'b1', botName: 'Oria', actionLabel: 'Clicking <button>' },
    ]);
    expect(html).toContain('Oria');
    expect(html).toContain('Clicking &lt;button&gt;');

    const loadURL = vi.fn(async () => {});
    const showInactive = vi.fn();
    const hide = vi.fn();
    const destroy = vi.fn();
    const createWindow = vi.fn(
      () =>
        ({
          loadURL,
          showInactive,
          hide,
          destroy,
          isDestroyed: () => false,
        }) as unknown as Electron.BrowserWindow
    );

    const indicator = createComputerIndicator({
      createWindow,
      getPrimaryWorkArea: () => ({ x: 0, y: 25, width: 1440, height: 875 }),
    });

    indicator.update([{ id: 'b1', botName: 'Oria', actionLabel: 'Browsing' }]);
    expect(createWindow).toHaveBeenCalledTimes(1);
    expect(showInactive).toHaveBeenCalledTimes(1);
    expect(indicator.isVisible()).toBe(true);

    indicator.update([]);
    expect(hide).toHaveBeenCalledTimes(1);
    expect(indicator.isVisible()).toBe(false);

    indicator.destroy();
    expect(destroy).toHaveBeenCalledTimes(1);
  });
});
