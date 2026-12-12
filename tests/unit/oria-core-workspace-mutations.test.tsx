import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import {
  useOriaCoreFileEditor,
  oriaCoreFileEditorKey,
  discardOriaCoreFileDraft,
} from '../../src/modules/oria-shell/hooks/useOriaCoreFileEditor';
import { oriaCoreInvalidationBus } from '../../src/modules/oria-shell/model/oriaCoreInvalidationBus';

afterEach(() => {
  cleanup();
  oriaCoreInvalidationBus.resetForTests();
  vi.useRealTimers();
});

it('publishes successful editor saves to workspace consumers, and keeps failures local', async () => {
  vi.useFakeTimers();
  const key = oriaCoreFileEditorKey('live-save-test', '/workspace', '/workspace/a.ts');
  const listener = vi.fn();
  const unsubscribe = oriaCoreInvalidationBus.subscribe(['workspace'], listener);
  const { result } = renderHook(() => useOriaCoreFileEditor(key, 'before'));
  act(() => result.current.setContent('after'));
  await act(async () => {
    await result.current.save(async () => ({ success: true }));
  });
  await act(async () => vi.advanceTimersByTimeAsync(200));
  expect(listener).toHaveBeenCalledTimes(1);
  act(() => result.current.setContent('pending'));
  await act(async () => {
    await result.current.save(async () => ({ success: false, error: 'denied' }));
  });
  await act(async () => vi.advanceTimersByTimeAsync(200));
  expect(listener).toHaveBeenCalledTimes(1);
  expect(result.current.content).toBe('pending');
  expect(result.current.dirty).toBe(true);
  act(() => discardOriaCoreFileDraft(key));
  unsubscribe();
});
