import { describe, expect, it, vi } from 'vitest';
import { runConfirmedAction } from '../../src/features/settings-maintenance/model/confirmedAction';

describe('Settings dangerous actions', () => {
  it('does not run the action when confirmation is declined', async () => {
    const action = vi.fn();

    await expect(runConfirmedAction(async () => false, action)).resolves.toBe(false);
    expect(action).not.toHaveBeenCalled();
  });

  it('runs the action exactly once after confirmation', async () => {
    const action = vi.fn();

    await expect(runConfirmedAction(async () => true, action)).resolves.toBe(true);
    expect(action).toHaveBeenCalledTimes(1);
  });

  it('propagates action failures', async () => {
    const failure = new Error('delete failed');

    await expect(
      runConfirmedAction(
        async () => true,
        async () => {
          throw failure;
        }
      )
    ).rejects.toBe(failure);
  });
});
