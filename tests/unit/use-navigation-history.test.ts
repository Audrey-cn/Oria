// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useNavigationHistory } from '@/modules/oria-shell/hooks/useNavigationHistory';

describe('useNavigationHistory', () => {
  it('初始无历史：activeSessionId=null → canGoBack=false, canGoForward=false', () => {
    const { result } = renderHook(() => useNavigationHistory(null));

    expect(result.current.canGoBack).toBe(false);
    expect(result.current.canGoForward).toBe(false);
  });

  it('单会话无后退：activeSessionId="a" → canGoBack=false, canGoForward=false', () => {
    const { result } = renderHook(() => useNavigationHistory('a'));

    expect(result.current.canGoBack).toBe(false);
    expect(result.current.canGoForward).toBe(false);
  });

  it('多会话可后退：先 "a" 再 "b" → canGoBack=true, canGoForward=false; goBack()="a", goBack后 canGoForward=true', () => {
    const { result, rerender } = renderHook(({ id }) => useNavigationHistory(id), {
      initialProps: { id: 'a' as string | null },
    });

    // First session 'a' — at tail, nothing behind
    expect(result.current.canGoBack).toBe(false);
    expect(result.current.canGoForward).toBe(false);

    // Switch to 'b'
    rerender({ id: 'b' });

    expect(result.current.canGoBack).toBe(true);
    expect(result.current.canGoForward).toBe(false);

    // goBack should return 'a'
    let returned: string | null = null;
    act(() => {
      returned = result.current.goBack();
    });
    expect(returned).toBe('a');
    expect(result.current.canGoBack).toBe(false);
    expect(result.current.canGoForward).toBe(true);
  });

  it('前进到尾："a"→"b"→"c"→goBack→goBack→goForward→goForward → canGoForward=false', () => {
    const { result, rerender } = renderHook(({ id }) => useNavigationHistory(id), {
      initialProps: { id: 'a' as string | null },
    });

    rerender({ id: 'b' });
    rerender({ id: 'c' });

    // At tail of [a,b,c], pointer=2
    expect(result.current.canGoBack).toBe(true);
    expect(result.current.canGoForward).toBe(false);

    // goBack → pointer=1, at 'b'
    act(() => {
      result.current.goBack();
    });
    expect(result.current.canGoBack).toBe(true);
    expect(result.current.canGoForward).toBe(true);

    // goBack → pointer=0, at 'a'
    act(() => {
      result.current.goBack();
    });
    expect(result.current.canGoBack).toBe(false);
    expect(result.current.canGoForward).toBe(true);

    // goForward → pointer=1, at 'b'
    act(() => {
      result.current.goForward();
    });
    expect(result.current.canGoForward).toBe(true);

    // goForward → pointer=2, at 'c' (tail)
    act(() => {
      result.current.goForward();
    });
    expect(result.current.canGoForward).toBe(false);
  });

  it('截断 forward 分支："a"→"b"→goBack→"c" → canGoForward=false（"b" 被截断）', () => {
    const { result, rerender } = renderHook(({ id }) => useNavigationHistory(id), {
      initialProps: { id: 'a' as string | null },
    });

    rerender({ id: 'b' });
    // history: [a,b], pointer=1

    act(() => {
      result.current.goBack();
    });
    // history: [a,b], pointer=0
    expect(result.current.canGoForward).toBe(true);

    // Push 'c' — truncates forward branch [b]
    rerender({ id: 'c' });
    // history: [a,c], pointer=1

    expect(result.current.canGoBack).toBe(true);
    expect(result.current.canGoForward).toBe(false);

    // goForward should return null (nothing ahead)
    let returned: string | null = null;
    act(() => {
      returned = result.current.goForward();
    });
    expect(returned).toBeNull();
  });
});
