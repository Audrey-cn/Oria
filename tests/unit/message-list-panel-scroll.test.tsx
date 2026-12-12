/** @vitest-environment jsdom */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useMainScrollController } from '../../src/modules/chat-shell/components/useMainScrollController';

describe('message list right-panel resize scrolling', () => {
  let host: HTMLDivElement;
  let root: Root;
  let controller: ReturnType<typeof useMainScrollController>;
  let resize: () => void;
  let frames: Map<number, FrameRequestCallback>;
  let nextFrame: number;
  let rightInset: number;
  let sessionId: string;
  let testSequence = 0;
  let metrics: { width: number; height: number; contentHeight: number; top: number };

  function Harness() {
    controller = useMainScrollController({
      sessionId,
      hasMessages: true,
      bottomInset: 176,
      contentRightInset: rightInset,
    });
    return (
      <section
        ref={(node) => {
          controller.scrollRef.current = node;
          if (!node) return;
          Object.defineProperties(node, {
            clientWidth: { configurable: true, get: () => metrics.width },
            clientHeight: { configurable: true, get: () => metrics.height },
            scrollHeight: { configurable: true, get: () => metrics.contentHeight },
            scrollTop: {
              configurable: true,
              get: () => metrics.top,
              set: (top: number) => {
                metrics.top = Math.max(0, Math.min(top, metrics.contentHeight - metrics.height));
              },
            },
          });
          node.scrollTo = ((options: ScrollToOptions) => {
            node.scrollTop = options.top ?? 0;
          }) as typeof node.scrollTo;
        }}
        onScroll={controller.handleScroll}
      />
    );
  }

  function flushFrames() {
    const pending = [...frames.values()];
    frames.clear();
    pending.forEach((callback) => callback(0));
  }

  function userScroll(top: number) {
    metrics.top = top;
    controller.handleScroll();
  }

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    metrics = { width: 880, height: 600, contentHeight: 4000, top: 0 };
    frames = new Map();
    nextFrame = 0;
    rightInset = 0;
    sessionId = `panel-test-${++testSequence}`;
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      frames.set(++nextFrame, callback);
      return nextFrame;
    });
    vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id));
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(callback: ResizeObserverCallback) {
          resize = () => callback([], this as unknown as ResizeObserver);
        }
        observe() {}
        disconnect() {}
      }
    );
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    act(() => root.render(<Harness />));
    act(() => {
      controller.restoreSessionScroll();
      flushFrames();
    });
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  });

  it('preserves a scrolled conversation when opening and closing the right panel', () => {
    act(() => userScroll(1600));
    act(() => {
      metrics.width = 720;
      metrics.contentHeight = 4800;
      metrics.top = 0;
      resize();
      flushFrames();
    });
    expect(metrics.top).toBe(1600);
    expect(controller.scrollTop).toBe(1600);
    act(() => {
      metrics.width = 880;
      metrics.contentHeight = 4000;
      metrics.top = 0;
      resize();
      flushFrames();
    });
    expect(metrics.top).toBe(1600);
  });

  it('preserves the visible message when earlier rows wrap onto more lines', () => {
    const row = document.createElement('div');
    row.setAttribute('data-message-id', 'reading');
    controller.scrollRef.current!.append(row);
    let rowOffset = 1580;
    row.getBoundingClientRect = () =>
      ({
        top: rowOffset - metrics.top,
        bottom: rowOffset - metrics.top + 100,
      }) as DOMRect;
    act(() => userScroll(1600));
    act(() => {
      metrics.width = 720;
      metrics.contentHeight = 4800;
      rowOffset += 350;
      resize();
      flushFrames();
    });
    expect(metrics.top).toBe(1950);
    expect(row.getBoundingClientRect().top).toBe(-20);
  });

  it('keeps a bottom-pinned conversation at the new bottom after width reflow', () => {
    act(() => userScroll(3400));
    act(() => {
      metrics.width = 720;
      metrics.contentHeight = 4800;
      metrics.top = 0;
      resize();
      flushFrames();
    });
    expect(metrics.top).toBe(4200);
    expect(controller.followLatestRef.current).toBe(true);
  });

  it('restores reading position when returning from a full-width workspace panel', () => {
    act(() => userScroll(1600));
    act(() => {
      metrics.width = 0;
      metrics.top = 0;
      resize();
      flushFrames();
    });
    act(() => {
      metrics.width = 880;
      metrics.top = 0;
      resize();
      flushFrames();
    });
    expect(metrics.top).toBe(1600);
  });

  it('preserves the same reading position when a content inset changes', () => {
    act(() => userScroll(1600));
    act(() => {
      metrics.contentHeight = 4800;
      metrics.top = 0;
      rightInset = 280;
      root.render(<Harness />);
    });
    act(flushFrames);
    expect(metrics.top).toBe(1600);
  });

  it('lets a user scroll override a pending resize restoration', () => {
    act(() => userScroll(1600));
    act(() => {
      metrics.width = 720;
      metrics.contentHeight = 4800;
      resize();
      userScroll(2100);
      flushFrames();
    });
    expect(metrics.top).toBe(2100);
    expect(controller.followLatestRef.current).toBe(false);
    act(() => {
      metrics.width = 700;
      metrics.top = 0;
      resize();
      flushFrames();
    });
    expect(metrics.top).toBe(2100);
  });

  it('cancels pending bottom follow when the user scrolls up during resize', () => {
    act(() => userScroll(3400));
    act(() => {
      metrics.height = 500;
      resize();
      userScroll(2100);
      flushFrames();
    });
    expect(metrics.top).toBe(2100);
  });
});
