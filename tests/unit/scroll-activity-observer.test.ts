import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { initScrollActivityObserver } from '../../src/shared/lib/scrollActivityObserver';

function createScroller() {
  return document.body.appendChild(document.createElement('div'));
}

function scroll(element: Element) {
  element.dispatchEvent(new Event('scroll', { bubbles: false }));
}

function wheel(element: Element) {
  element.dispatchEvent(new WheelEvent('wheel', { deltaY: 40, bubbles: true }));
}

describe('scrollActivityObserver', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    initScrollActivityObserver();
  });

  afterEach(() => {
    vi.runOnlyPendingTimers();
    vi.useRealTimers();
    document.body.replaceChildren();
  });

  it('reveals the scrollbar only on scroll following user input inside the container', () => {
    const container = createScroller();
    const child = container.appendChild(document.createElement('div'));
    const unrelated = createScroller();

    scroll(container);
    expect(container.getAttribute('data-scrolling')).toBeNull();

    wheel(child);
    expect(container.getAttribute('data-scrolling')).toBeNull();
    scroll(unrelated);
    expect(unrelated.getAttribute('data-scrolling')).toBeNull();

    scroll(container);
    expect(container.getAttribute('data-scrolling')).toBe('true');

    vi.advanceTimersByTime(700);
    expect(container.getAttribute('data-scrolling')).toBe('false');

    scroll(container);
    expect(container.getAttribute('data-scrolling')).toBe('false');
  });

  it('refreshes each scroller’s idle timer independently', () => {
    const first = createScroller();
    const second = createScroller();

    wheel(first);
    scroll(first);
    vi.advanceTimersByTime(200);
    wheel(second);
    scroll(second);
    expect(first.getAttribute('data-scrolling')).toBe('true');
    expect(second.getAttribute('data-scrolling')).toBe('true');

    vi.advanceTimersByTime(400);
    wheel(second);
    scroll(second);
    vi.advanceTimersByTime(100);
    expect(first.getAttribute('data-scrolling')).toBe('false');
    expect(second.getAttribute('data-scrolling')).toBe('true');

    vi.advanceTimersByTime(599);
    expect(second.getAttribute('data-scrolling')).toBe('true');
    vi.advanceTimersByTime(1);
    expect(second.getAttribute('data-scrolling')).toBe('false');
  });
});
