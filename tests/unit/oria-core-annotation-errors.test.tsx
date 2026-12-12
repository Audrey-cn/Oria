// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import type { MouseEvent } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { useOriaCoreAnnotation } from '../../src/modules/oria-shell/hooks/useOriaCoreAnnotation';

function setup(
  resolveElement: (
    x: number,
    y: number
  ) => Promise<{ tagName: string; selector: string; text: string } | null>
) {
  const onError = vi.fn();
  const onBrowserEvidence = vi.fn();
  const container = document.createElement('div');
  const hook = renderHook(
    ({ activeUrl }) =>
      useOriaCoreAnnotation({
        language: 'en',
        activeUrl,
        activeTitle: 'Preview',
        viewportLabel: 'Responsive',
        containerRef: { current: container },
        resolveElement,
        onError,
        onBrowserEvidence,
      }),
    { initialProps: { activeUrl: 'http://localhost:3000/one' } }
  );
  const click = () => {
    act(() => hook.result.current.toggleCommentMode());
    act(() =>
      hook.result.current.handleContainerClick({
        target: container,
        clientX: 5,
        clientY: 10,
      } as unknown as MouseEvent)
    );
  };
  return { ...hook, click, onError, onBrowserEvidence };
}

describe('Hermes annotation failures and stale hit tests', () => {
  it('surfaces rejected hit tests while keeping the current annotation editable', async () => {
    const hook = setup(() => Promise.reject(new Error('hit test denied')));
    hook.click();
    await act(async () => undefined);
    expect(hook.onError).toHaveBeenCalledWith('hit test denied');
    expect(hook.result.current.editingAnnotation).not.toBeNull();
  });

  it('handles a synchronous hit test failure without throwing from the click handler', async () => {
    const hook = setup(() => {
      throw new Error('view closed');
    });
    expect(() => hook.click()).not.toThrow();
    await act(async () => undefined);
    expect(hook.onError).toHaveBeenCalledWith('view closed');
    expect(hook.result.current.editingAnnotation).not.toBeNull();
  });

  it('clears a draft on navigation and ignores its late target result', async () => {
    let resolve!: (value: { tagName: string; selector: string; text: string }) => void;
    const hook = setup(
      () =>
        new Promise((done) => {
          resolve = done;
        })
    );
    hook.click();
    act(() => hook.result.current.setEditingText('old page note'));
    hook.rerender({ activeUrl: 'http://localhost:3000/two' });
    await act(async () => resolve({ tagName: 'button', selector: '#old', text: 'Old target' }));
    expect(hook.result.current.editingAnnotation).toBeNull();
    act(() => hook.result.current.saveAnnotation());
    expect(hook.onBrowserEvidence).not.toHaveBeenCalled();
    expect(hook.onError).not.toHaveBeenCalled();
  });

  it('ignores a failed hit test after its draft is cancelled', async () => {
    let reject!: (error: Error) => void;
    const hook = setup(
      () =>
        new Promise((_done, fail) => {
          reject = fail;
        })
    );
    hook.click();
    act(() => hook.result.current.cancelEditing());
    await act(async () => reject(new Error('late view close')));
    expect(hook.onError).not.toHaveBeenCalled();
    expect(hook.result.current.editingAnnotation).toBeNull();
  });
});
