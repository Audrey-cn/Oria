/** @vitest-environment jsdom */
import { act, type ComponentProps } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MessageList } from '../../src/modules/chat-shell/components/MessageList';
import type { ChatMessage } from '../../src/entities/session';

vi.mock('../../src/features/usage-tracking', () => ({
  UsageWelcomeDashboard: () => <div data-usage-welcome />,
}));

const message = (id: string, role: ChatMessage['role']): ChatMessage => ({
  id,
  role,
  content: id,
  timestamp: new Date('2026-11-29T00:00:00Z'),
});
const history = [message('old-user', 'user'), message('old-answer', 'assistant')];

describe('MessageList latest active turn runway', () => {
  let host: HTMLDivElement;
  let root: Root;
  let turnHeight: number;
  let frames: Map<number, FrameRequestCallback>;
  let nextFrame: number;
  let observers: Array<{
    targets: Set<Element>;
    callback: ResizeObserverCallback;
    disconnected: boolean;
  }>;

  async function renderList(props: Partial<ComponentProps<typeof MessageList>> = {}) {
    await act(async () => {
      root.render(
        <MessageList
          sessionId="conversation"
          messages={history}
          isResponding={false}
          isStreaming={false}
          streamingText=""
          language="en"
          bottomInset={176}
          {...props}
        />
      );
    });
  }

  function runway() {
    return host.querySelector<HTMLElement>('[data-latest-turn-runway]');
  }

  function resizeTurns() {
    const turns = host.querySelector('[data-message-turns]')!;
    for (const observer of observers) {
      if (observer.targets.has(turns) && !observer.disconnected) {
        observer.callback([{ target: turns } as ResizeObserverEntry], {} as ResizeObserver);
      }
    }
  }

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    turnHeight = 80;
    frames = new Map();
    nextFrame = 0;
    observers = [];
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
          this.record = { targets: new Set(), callback, disconnected: false };
          observers.push(this.record);
        }
        observe(target: Element) {
          this.record.targets.add(target);
        }
        unobserve(target: Element) {
          this.record.targets.delete(target);
        }
        disconnect() {
          this.record.disconnected = true;
        }
      }
    );
    Object.defineProperty(HTMLElement.prototype, 'scrollTo', {
      configurable: true,
      value: function (this: HTMLElement, options: ScrollToOptions) {
        this.scrollTop = options.top ?? 0;
      },
    });
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(function () {
      return this.hasAttribute('data-message-scroll') ? 600 : 0;
    });
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function () {
      const top = this.dataset.messageId === 'new-user' ? 188 : 0;
      const height = this.hasAttribute('data-message-turns') ? 188 + turnHeight : 40;
      return {
        top,
        bottom: top + height,
        height,
        left: 0,
        right: 760,
        width: 760,
        x: 0,
        y: top,
        toJSON() {},
      };
    });
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    delete (HTMLElement.prototype as { scrollTo?: unknown }).scrollTo;
  });

  it('keeps completed history compact until a new user turn is sent', async () => {
    await renderList();
    expect(runway()).toBeNull();
    await renderList({ messages: [...history, message('new-user', 'user')], isResponding: true });
    expect(runway()?.dataset.latestTurnRunway).toBe('new-user');
    expect(runway()?.style.minHeight).toBe('144px');
    expect(host.querySelector<HTMLElement>('[data-message-id="old-user"]')?.style.minHeight).toBe(
      ''
    );
    expect(host.querySelector<HTMLElement>('[data-message-id="old-answer"]')?.style.minHeight).toBe(
      ''
    );
  });

  it('gives a just-submitted user turn room before the streaming flag arrives', async () => {
    await renderList({ messages: [...history, message('new-user', 'user')] });
    expect(runway()?.style.minHeight).toBe('144px');
  });

  it('compresses the cushion as the live answer grows, including asynchronous block resizes', async () => {
    await renderList({
      messages: [...history, message('new-user', 'user')],
      isResponding: true,
      isStreaming: true,
      streamingText: 'A short answer',
    });
    expect(runway()?.style.minHeight).toBe('144px');
    act(() => {
      turnHeight = 240;
      resizeTurns();
    });
    expect(runway()?.style.minHeight).toBe('65px');
    act(() => {
      turnHeight = 700;
      resizeTurns();
    });
    expect(runway()?.style.minHeight).toBe('0px');
  });

  it('retains short-turn breathing room after completion without applying it on a history visit', async () => {
    const current = [...history, message('new-user', 'user')];
    await renderList({ messages: current, isResponding: true });
    await renderList({ messages: [...current, message('new-answer', 'assistant')] });
    expect(runway()?.style.minHeight).toBe('144px');
    await renderList({ sessionId: 'history-session', messages: history });
    expect(runway()).toBeNull();
    await renderList({ messages: [...current, message('new-answer', 'assistant')] });
    expect(runway()).toBeNull();
  });

  it('releases all size observers when the list unmounts', async () => {
    await renderList({ messages: [...history, message('new-user', 'user')], isResponding: true });
    act(() => root.unmount());
    expect(observers.every((observer) => observer.disconnected)).toBe(true);
    expect(frames.size).toBe(0);
    // The shared afterEach can safely unmount the already-unmounted root.
  });
});
