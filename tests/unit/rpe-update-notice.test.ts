import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useRpeUpdateNotice } from '../../src/entities/notification/useRpeUpdateNotice';
import { notificationService } from '../../src/entities/notification/service';
import type { RpeComponentState } from '../../electron/shared/rpe-workflow';

const state = {
  phase: 'idle',
  notice: true,
  available: [{ version: '2.5.1', sha256: 'test-notice' }],
  problem: null,
} as RpeComponentState;
const add = vi.spyOn(notificationService, 'add');
let previous: PropertyDescriptor | undefined;
const component = vi.fn();
let notify: (data: RpeComponentState) => void;
const off = vi.fn();
beforeEach(() => {
  vi.useFakeTimers();
  localStorage.removeItem('oria-rpe-update-seen');
  add.mockImplementation(() => ({}) as ReturnType<typeof notificationService.add>);
  previous = Object.getOwnPropertyDescriptor(window, 'electronAPI');
  Object.defineProperty(window, 'electronAPI', {
    configurable: true,
    value: {
      rpeWorkflow: {
        component,
        onComponentChanged: (callback: typeof notify) => {
          notify = callback;
          return off;
        },
      },
    },
  });
});
afterEach(() => {
  if (previous) Object.defineProperty(window, 'electronAPI', previous);
  else Reflect.deleteProperty(window, 'electronAPI');
  localStorage.removeItem('oria-rpe-update-seen');
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.clearAllMocks();
});
it('makes one quiet notification per build and never initiates installation', async () => {
  component.mockResolvedValue(state);
  const hook = renderHook(() => useRpeUpdateNotice(true));
  await act(async () => vi.advanceTimersByTimeAsync(12000).then(() => {}));
  expect(component).toHaveBeenCalledExactlyOnceWith({ type: 'daily' });
  notify(state);
  expect(add).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ title: 'RPE 2.5.1 可更新', showSystemNotification: false })
  );
  hook.unmount();
  expect(off).toHaveBeenCalledOnce();
  await act(async () => vi.advanceTimersByTimeAsync(7200000).then(() => {}));
  expect(component).toHaveBeenCalledOnce();
});
it('stays quiet on errors, partial downloads, pinned builds or dismissal', async () => {
  component.mockResolvedValue({ ...state, notice: false });
  const hook = renderHook(() => useRpeUpdateNotice(false));
  await act(async () => vi.advanceTimersByTimeAsync(12000).then(() => {}));
  notify({ ...state, phase: 'downloading' });
  notify({ ...state, problem: 'untrusted' });
  notify({ ...state, pinned: true, notice: false });
  expect(add).not.toHaveBeenCalled();
  hook.unmount();
});
