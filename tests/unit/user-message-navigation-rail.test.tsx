/** @vitest-environment jsdom */

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { UserMessageNavigationRail } from '../../src/modules/chat-shell/components/UserMessageNavigationRail';
import type { ChatMessage } from '../../src/entities/session';

function userMessage(id: string, content = `message ${id}`): ChatMessage {
  return { id, role: 'user', content, timestamp: new Date() };
}

function domRect(left: number) {
  return {
    left,
    top: 0,
    right: left + 800,
    bottom: 800,
    width: 800,
    height: 800,
    x: left,
    y: 0,
    toJSON: () => ({}),
  } as DOMRect;
}

function setupScrollHost(contentLeft = 220) {
  const scrollEl = document.createElement('div');
  const contentEl = document.createElement('div');
  contentEl.setAttribute('data-message-list-content', '');
  contentEl.getBoundingClientRect = () => domRect(contentLeft);
  scrollEl.append(contentEl);
  scrollEl.getBoundingClientRect = () => domRect(0);
  return { scrollEl, contentEl };
}

function dispatch(node: HTMLElement, type: string, init: MouseEventInit = {}) {
  node.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, ...init }));
}

describe('UserMessageNavigationRail', () => {
  let root: Root;
  let host: HTMLDivElement;
  let onNavigate: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        disconnect() {}
      }
    );
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    onNavigate = vi.fn();
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    document.body.replaceChildren();
    vi.unstubAllGlobals();
  });

  async function renderRail(
    messages: ChatMessage[],
    options: { language?: 'zh' | 'en'; contentLeft?: number } = {}
  ) {
    const { scrollEl } = setupScrollHost(options.contentLeft ?? 220);
    await act(async () => {
      root.render(
        <UserMessageNavigationRail
          messages={messages}
          language={options.language ?? 'zh'}
          scrollRef={{ current: scrollEl }}
          onNavigate={onNavigate}
        />
      );
    });
    return { scrollEl };
  }

  function buttons() {
    return [
      ...host.querySelectorAll<HTMLButtonElement>('[data-thread-user-message-navigation-item-id]'),
    ];
  }

  function card() {
    return document.body.querySelector('[data-thread-user-message-navigation-tooltip-preview]');
  }

  it('renders nothing when there are no user messages', async () => {
    await renderRail([]);
    expect(host.querySelector('nav')).toBeNull();
  });

  it('renders one button per user message with 1-based aria-labels', async () => {
    await renderRail(Array.from({ length: 5 }, (_, i) => userMessage(`u${i + 1}`)));
    const items = buttons();
    expect(items).toHaveLength(5);
    expect(items[0].getAttribute('aria-label')).toBe('跳转到用户消息 1');
    expect(items[4].getAttribute('aria-label')).toBe('跳转到用户消息 5');
    expect(host.querySelector('nav')?.getAttribute('aria-label')).toBe('用户消息');
  });

  it('uses the English labels for en language', async () => {
    await renderRail(
      Array.from({ length: 4 }, (_, i) => userMessage(`u${i + 1}`)),
      {
        language: 'en',
      }
    );
    expect(buttons()[0].getAttribute('aria-label')).toBe('Jump to user message 1');
    expect(host.querySelector('nav')?.getAttribute('aria-label')).toBe('User messages');
  });

  it('seeds aria-current on the last user message before the observer reports', async () => {
    await renderRail(Array.from({ length: 4 }, (_, i) => userMessage(`u${i + 1}`)));
    const items = buttons();
    expect(items.filter((item) => item.hasAttribute('aria-current'))).toHaveLength(1);
    expect(items[3].getAttribute('aria-current')).toBe('true');
  });

  it('renders position markers inside every button', async () => {
    await renderRail(Array.from({ length: 4 }, (_, i) => userMessage(`u${i + 1}`)));
    for (const button of buttons()) {
      const slot = button.querySelector(':scope > span');
      expect(slot).not.toBeNull();
      expect(slot?.firstElementChild?.classList.contains('usrnm-marker')).toBe(true);
      expect(slot?.querySelector('.usrnm-marker-line')).not.toBeNull();
    }
  });

  it('navigates with smooth behavior on click', async () => {
    await renderRail(Array.from({ length: 4 }, (_, i) => userMessage(`u${i + 1}`)));
    act(() => dispatch(buttons()[1], 'click'));
    expect(onNavigate).toHaveBeenCalledTimes(1);
    expect(onNavigate).toHaveBeenCalledWith('u2', 'smooth');
  });

  it('opens the preview card with the message content on hover (pointermove anchor)', async () => {
    const messages = Array.from({ length: 4 }, (_, i) =>
      userMessage(`u${i + 1}`, i === 2 ? 'content-3\nsecond line' : `content-${i + 1}`)
    );
    await renderRail(messages);
    const list = host.querySelector('[data-floating-navigation-rail-list]') as HTMLElement;
    const third = buttons()[2];
    const elementFromPoint =
      typeof document.elementFromPoint === 'function'
        ? document.elementFromPoint.bind(document)
        : null;
    if (elementFromPoint) {
      vi.spyOn(document, 'elementFromPoint').mockReturnValue(third);
    } else {
      Object.defineProperty(document, 'elementFromPoint', {
        value: () => third,
        configurable: true,
      });
    }

    act(() => dispatch(list, 'pointermove', { button: -1, buttons: 0, clientY: 25 }));
    const openCard = card();
    expect(openCard).not.toBeNull();
    expect(openCard?.textContent).toBe('content-3\nsecond line');
    expect(openCard?.firstElementChild?.classList.contains('line-clamp-3')).toBe(true);
    expect(openCard?.getAttribute('role')).toBe('tooltip');

    if (!elementFromPoint) {
      Object.defineProperty(document, 'elementFromPoint', { value: undefined, configurable: true });
    }
  });

  it('opens the preview card via keyboard focus and falls back to the noContent label', async () => {
    const messages = Array.from({ length: 4 }, (_, i) =>
      userMessage(`u${i + 1}`, i === 1 ? '' : `content-${i + 1}`)
    );
    await renderRail(messages);
    act(() => buttons()[1].focus());
    expect(card()?.textContent).toContain('（无内容）');
  });

  it('hides internal user context from previews and uses the empty label without mutating messages', async () => {
    const context =
      '<oria-bot-delegation-context>\ninternal routing\n</oria-bot-delegation-context>';
    const messages = [
      userMessage('visible', `Visible request\n\n${context}`),
      userMessage('only', context),
    ];
    const original = messages.map(({ content }) => content);
    await renderRail(messages, { language: 'en' });
    act(() => buttons()[0].focus());
    expect(card()?.textContent).toContain('Visible request');
    expect(card()?.textContent).not.toContain('internal routing');
    act(() => buttons()[1].focus());
    expect(card()?.textContent).toContain('(no content)');
    expect(card()?.textContent).not.toContain('oria-bot-delegation-context');
    expect(messages.map(({ content }) => content)).toEqual(original);
  });

  it('closes the preview card when focus moves out of the rail', async () => {
    await renderRail(Array.from({ length: 4 }, (_, i) => userMessage(`u${i + 1}`)));
    act(() => buttons()[0].focus());
    expect(card()).not.toBeNull();
    act(() => buttons()[0].blur());
    expect(card()).toBeNull();
  });

  it('enters scrub mode on pointer down and follows the pointer to adjacent items', async () => {
    await renderRail(Array.from({ length: 5 }, (_, i) => userMessage(`u${i + 1}`)));
    const list = host.querySelector('[data-floating-navigation-rail-list]') as HTMLElement;
    const items = buttons();
    const second = items[1];
    const elementFromPoint =
      typeof document.elementFromPoint === 'function'
        ? document.elementFromPoint.bind(document)
        : null;
    if (elementFromPoint) {
      vi.spyOn(document, 'elementFromPoint').mockReturnValue(second);
    } else {
      Object.defineProperty(document, 'elementFromPoint', {
        value: () => second,
        configurable: true,
      });
    }

    act(() => dispatch(items[0], 'pointerdown', { button: 0, buttons: 1, clientY: 2 }));
    expect(list.getAttribute('data-scrubbing')).toBe('true');
    expect(items[0].getAttribute('data-scrub-target')).toBe('true');

    act(() => dispatch(list, 'pointermove', { button: 0, buttons: 1, clientY: 12 }));
    expect(items[1].getAttribute('data-scrub-target')).toBe('true');
    expect(onNavigate).toHaveBeenCalledTimes(1);
    expect(onNavigate).toHaveBeenCalledWith('u2', 'auto');

    // The click that follows a scrub gesture is suppressed.
    act(() => dispatch(second, 'pointerup', { button: 0, buttons: 0 }));
    act(() => dispatch(second, 'click'));
    expect(onNavigate).toHaveBeenCalledTimes(1);

    if (!elementFromPoint) {
      Object.defineProperty(document, 'elementFromPoint', { value: undefined, configurable: true });
    }
  });

  it('stays hidden when the content column overlaps the rail lane', async () => {
    await renderRail(
      Array.from({ length: 4 }, (_, i) => userMessage(`u${i + 1}`)),
      {
        contentLeft: 20,
      }
    );
    expect(host.querySelector('nav')).toBeNull();
  });
});
