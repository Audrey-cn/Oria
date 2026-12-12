/** @vitest-environment jsdom */
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  useMainScrollController,
  distanceFromBottom,
  isNearScrollBottom,
  scrollTopForDistanceFromBottom,
} from '../../src/modules/chat-shell/components/useMainScrollController';

describe('main scroll controller metrics', () => {
  it('calculates distance from the bottom of the scroll viewport', () => {
    expect(
      distanceFromBottom({
        scrollHeight: 1200,
        scrollTop: 700,
        clientHeight: 400,
      })
    ).toBe(100);
  });

  it('treats slightly overscrolled metrics as zero distance', () => {
    expect(
      distanceFromBottom({
        scrollHeight: 1000,
        scrollTop: 700,
        clientHeight: 360,
      })
    ).toBe(0);
  });

  it('detects whether the viewport is close enough to follow new output', () => {
    expect(
      isNearScrollBottom(
        {
          scrollHeight: 1500,
          scrollTop: 940,
          clientHeight: 480,
        },
        96
      )
    ).toBe(true);

    expect(
      isNearScrollBottom(
        {
          scrollHeight: 1500,
          scrollTop: 860,
          clientHeight: 480,
        },
        96
      )
    ).toBe(false);
  });

  it('restores a scrollTop from a preserved bottom distance', () => {
    expect(
      scrollTopForDistanceFromBottom(
        {
          scrollHeight: 1800,
          scrollTop: 0,
          clientHeight: 500,
        },
        120
      )
    ).toBe(1180);
  });
});

describe('main scroll controller user intent', () => {
  let host: HTMLDivElement;
  let root: Root;
  let mounted: boolean;
  let controller: ReturnType<typeof useMainScrollController>;
  let viewport: HTMLElement;
  let content: HTMLElement;
  let frames: Map<number, FrameRequestCallback>;
  let nextFrame: number;
  let sessionId: string;
  let testSequence = 0;
  let metrics: { width: number; height: number; contentHeight: number; top: number };
  let observers: Array<{
    targets: Set<Element>;
    disconnected: boolean;
    callback: ResizeObserverCallback;
  }>;

  function Harness() {
    controller = useMainScrollController({ sessionId, hasMessages: true, bottomInset: 176 });
    return createElement(
      'section',
      {
        ref: (node: HTMLElement | null) => {
          controller.scrollRef.current = node;
          if (!node) return;
          viewport = node;
          Object.defineProperties(node, {
            clientWidth: { configurable: true, get: () => metrics.width },
            offsetWidth: { configurable: true, get: () => metrics.width + 16 },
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
          node.getBoundingClientRect = () =>
            ({ top: 0, right: metrics.width + 16, left: 0, height: metrics.height }) as DOMRect;
          node.scrollTo = ((options: ScrollToOptions) => {
            node.scrollTop = options.top ?? 0;
          }) as typeof node.scrollTo;
        },
        onScroll: controller.handleScroll,
      },
      createElement('div', { ref: controller.contentRef, 'data-message-list-content': true })
    );
  }

  function flushFrames() {
    const pending = [...frames.values()];
    frames.clear();
    pending.forEach((callback) => callback(0));
  }

  function resizeContent() {
    for (const observer of observers) {
      if (observer.targets.has(content) && !observer.disconnected) {
        observer.callback([{ target: content } as ResizeObserverEntry], {} as ResizeObserver);
      }
    }
  }

  function dispatchTouch(type: string, y: number) {
    const event = new Event(type, { bubbles: true });
    Object.defineProperty(event, 'touches', { value: [{ clientY: y }] });
    viewport.dispatchEvent(event);
  }

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    metrics = { width: 880, height: 600, contentHeight: 4000, top: 3400 };
    frames = new Map();
    observers = [];
    nextFrame = 0;
    sessionId = `main-test-${++testSequence}`;
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      frames.set(++nextFrame, callback);
      return nextFrame;
    });
    vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id));
    vi.stubGlobal(
      'ResizeObserver',
      class {
        record: (typeof observers)[number];
        constructor(callback: ResizeObserverCallback) {
          this.record = { targets: new Set(), disconnected: false, callback };
          observers.push(this.record);
        }
        observe(target: Element) {
          this.record.targets.add(target);
        }
        disconnect() {
          this.record.disconnected = true;
        }
      }
    );
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    mounted = true;
    act(() => root.render(createElement(Harness)));
    content = host.querySelector('[data-message-list-content]')!;
    act(() => {
      controller.restoreSessionScroll();
      flushFrames();
    });
  });

  afterEach(() => {
    if (mounted) act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  });

  it('keeps following when a code block grows more than 64px before its scroll event', () => {
    act(() => {
      metrics.contentHeight += 240;
      viewport.dispatchEvent(new Event('scroll'));
    });
    expect(controller.followLatestRef.current).toBe(true);
    act(() => {
      resizeContent();
      flushFrames();
    });
    expect(metrics.top).toBe(3640);
    expect(controller.showJumpToLatest).toBe(false);
  });

  it('follows asynchronous content resizes without a message prop change', () => {
    act(() => {
      metrics.contentHeight += 280;
      resizeContent();
      flushFrames();
    });
    expect(metrics.top).toBe(3680);
    expect(controller.followLatestRef.current).toBe(true);
  });

  it('does not cancel a pending content follow for a passive downward scroll event', () => {
    act(() => {
      metrics.contentHeight += 240;
      resizeContent();
      metrics.top += 20;
      viewport.dispatchEvent(new Event('scroll'));
      flushFrames();
    });
    expect(metrics.top).toBe(3640);
    expect(controller.followLatestRef.current).toBe(true);
  });

  it('allows an automatic follow already in progress to cross the bottom threshold', () => {
    act(() => {
      metrics.contentHeight += 240;
      controller.scrollToLatest('auto');
    });
    expect(metrics.top).toBe(3640);
  });

  it('keeps following when a collapsed block clamps the viewport to a shorter bottom', () => {
    act(() => {
      viewport.dispatchEvent(new Event('scrollend'));
      metrics.contentHeight = 3760;
      metrics.top = 3160;
      viewport.dispatchEvent(new Event('scroll'));
      resizeContent();
      flushFrames();
    });
    expect(controller.followLatestRef.current).toBe(true);
    expect(controller.showJumpToLatest).toBe(false);
  });

  it('immediately releases on a small upward wheel gesture and cancels queued following', () => {
    act(() => {
      controller.scheduleLiveFollowToLatest();
      viewport.dispatchEvent(new WheelEvent('wheel', { deltaY: -4 }));
      metrics.top = 3396;
      viewport.dispatchEvent(new Event('scroll'));
      flushFrames();
      controller.scrollToLatest('auto');
    });
    expect(metrics.top).toBe(3396);
    expect(controller.followLatestRef.current).toBe(false);
    expect(controller.showJumpToLatest).toBe(true);
  });

  it('releases on an upward touch scroll before the next content resize', () => {
    act(() => {
      dispatchTouch('touchstart', 100);
      dispatchTouch('touchmove', 116);
      metrics.top = 3384;
      metrics.contentHeight += 200;
      resizeContent();
      flushFrames();
    });
    expect(controller.followLatestRef.current).toBe(false);
    expect(metrics.top).toBe(3384);
  });

  it('releases when the user drags the scrollbar upward', () => {
    act(() => {
      viewport.dispatchEvent(
        new MouseEvent('pointerdown', { bubbles: true, clientX: 890, clientY: 555 })
      );
      window.dispatchEvent(new MouseEvent('pointermove', { clientX: 890, clientY: 540 }));
      metrics.top = 3380;
      viewport.dispatchEvent(new Event('scroll'));
      metrics.contentHeight += 200;
      resizeContent();
      flushFrames();
    });
    expect(controller.followLatestRef.current).toBe(false);
    expect(metrics.top).toBe(3380);
  });

  it('keeps a released follow lock through late programmatic scroll events near the bottom', () => {
    act(() => {
      controller.scrollToLatest('smooth');
      viewport.dispatchEvent(new WheelEvent('wheel', { deltaY: -8 }));
      // A scroll queued by the previous scrollTo can arrive before native wheel movement.
      viewport.dispatchEvent(new Event('scroll'));
      metrics.contentHeight += 220;
      resizeContent();
      flushFrames();
    });
    expect(controller.followLatestRef.current).toBe(false);
    expect(metrics.top).toBe(3400);
    act(() => {
      controller.scrollToLatest('smooth');
      flushFrames();
    });
    expect(controller.followLatestRef.current).toBe(true);
    expect(metrics.top).toBe(3620);
  });

  it('resumes following when the user deliberately scrolls down to the bottom', () => {
    act(() => {
      viewport.dispatchEvent(new WheelEvent('wheel', { deltaY: -100 }));
      metrics.top = 3300;
      viewport.dispatchEvent(new Event('scroll'));
      viewport.dispatchEvent(new WheelEvent('wheel', { deltaY: 100 }));
      metrics.top = 3400;
      viewport.dispatchEvent(new Event('scroll'));
    });
    expect(controller.followLatestRef.current).toBe(true);
    expect(controller.showJumpToLatest).toBe(false);
  });

  it('restores a historical reading position after visiting another session', () => {
    const originalSession = sessionId;
    act(() => {
      viewport.dispatchEvent(new WheelEvent('wheel', { deltaY: -200 }));
      metrics.top = 1600;
      viewport.dispatchEvent(new Event('scroll'));
      sessionId = 'other';
      root.render(createElement(Harness));
    });
    act(() => {
      controller.restoreSessionScroll();
      flushFrames();
    });
    expect(metrics.top).toBe(3400);
    act(() => {
      sessionId = originalSession;
      root.render(createElement(Harness));
    });
    act(() => {
      controller.restoreSessionScroll();
      flushFrames();
    });
    expect(metrics.top).toBe(1600);
    expect(controller.followLatestRef.current).toBe(false);
  });

  it('does not run a follow queued for a previous session after switching sessions', () => {
    act(() => {
      controller.scheduleLiveFollowToLatest();
      sessionId = 'other';
      metrics.top = 1200;
      root.render(createElement(Harness));
    });
    act(flushFrames);
    expect(metrics.top).toBe(1200);
  });

  it('disconnects observers, removes intent listeners and cancels pending frames on unmount', () => {
    const remove = vi.spyOn(viewport, 'removeEventListener');
    const removeWindow = vi.spyOn(window, 'removeEventListener');
    act(() => {
      controller.scheduleLiveFollowToLatest();
      root.unmount();
      mounted = false;
      flushFrames();
    });
    expect(observers.every((observer) => observer.disconnected)).toBe(true);
    expect(remove.mock.calls.map(([type]) => type)).toEqual(
      expect.arrayContaining(['wheel', 'pointerdown', 'touchmove'])
    );
    expect(removeWindow.mock.calls.map(([type]) => type)).toEqual(
      expect.arrayContaining(['pointermove', 'pointerup', 'pointercancel'])
    );
    viewport.dispatchEvent(new WheelEvent('wheel', { deltaY: -20 }));
    expect(controller.followLatestRef.current).toBe(true);
    expect(metrics.top).toBe(3400);
    expect(frames.size).toBe(0);
  });
});
