/** @vitest-environment jsdom */

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ThreadFindBar } from '../../src/modules/chat-shell/components/ThreadFindBar';

interface RenderOptions {
  language?: 'zh' | 'en';
  query?: string;
  matchCount?: number;
  activeIndex?: number;
  focusToken?: number;
  onQueryChange?: ReturnType<typeof vi.fn>;
  onStep?: ReturnType<typeof vi.fn>;
  onClose?: ReturnType<typeof vi.fn>;
}

describe('ThreadFindBar', () => {
  let root: Root;
  let host: HTMLDivElement;

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    document.body.replaceChildren();
    vi.unstubAllGlobals();
  });

  async function renderBar(options: RenderOptions = {}) {
    const props = {
      language: 'zh' as const,
      query: '',
      matchCount: 0,
      activeIndex: 0,
      focusToken: 0,
      onQueryChange: vi.fn(),
      onStep: vi.fn(),
      onClose: vi.fn(),
      ...options,
    };
    await act(async () => {
      root.render(<ThreadFindBar {...props} />);
    });
    return props;
  }

  function input() {
    return host.querySelector<HTMLInputElement>('input[role="searchbox"]')!;
  }

  function countText() {
    return host.querySelector('span[aria-live="polite"]')?.textContent ?? '';
  }

  function buttonByLabel(label: string) {
    return host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
  }

  it('renders zh labels and placeholder', async () => {
    await renderBar();
    expect(host.querySelector('[role="search"]')?.getAttribute('aria-label')).toBe('在聊天中查找');
    expect(input().placeholder).toBe('搜索聊天…');
    expect(buttonByLabel('上一个结果')).not.toBeNull();
    expect(buttonByLabel('下一个结果')).not.toBeNull();
    expect(buttonByLabel('关闭查找')).not.toBeNull();
  });

  it('renders en labels and placeholder', async () => {
    await renderBar({ language: 'en' });
    expect(host.querySelector('[role="search"]')?.getAttribute('aria-label')).toBe('Find in chat');
    expect(input().placeholder).toBe('Search chat…');
    expect(buttonByLabel('Previous result')).not.toBeNull();
    expect(buttonByLabel('Next result')).not.toBeNull();
    expect(buttonByLabel('Close find')).not.toBeNull();
  });

  it('shows the localized match counter', async () => {
    await renderBar({ query: 'ship', matchCount: 3, activeIndex: 2 });
    expect(countText()).toBe('2 / 3 个结果');

    await renderBar({ language: 'en', query: 'ship', matchCount: 3, activeIndex: 2 });
    expect(countText()).toBe('2 / 3 results');
  });

  it('shows the no-results label in danger tone', async () => {
    await renderBar({ query: 'zzz', matchCount: 0 });
    expect(countText()).toBe('0 个结果');

    const span = host.querySelector('span[aria-live="polite"]')!;
    expect(span.className).toContain('text-danger');
  });

  it('clamps the active index into the visible counter', async () => {
    await renderBar({ query: 'x', matchCount: 2, activeIndex: 0 });
    expect(countText()).toBe('1 / 2 个结果');

    await renderBar({ query: 'x', matchCount: 2, activeIndex: 9 });
    expect(countText()).toBe('2 / 2 个结果');
  });

  it('keeps prev/next disabled and shows no counter without a query', async () => {
    await renderBar();
    expect(buttonByLabel('上一个结果').disabled).toBe(true);
    expect(buttonByLabel('下一个结果').disabled).toBe(true);
    expect(countText()).toBe('');
  });

  it('steps forward on Enter and backward on Shift+Enter', async () => {
    const props = await renderBar({ query: 'ship', matchCount: 2, activeIndex: 1 });
    const el = input();

    await act(async () => {
      el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    expect(props.onStep).toHaveBeenCalledWith(true);

    await act(async () => {
      el.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, bubbles: true })
      );
    });
    expect(props.onStep).toHaveBeenLastCalledWith(false);
  });

  it('reports query edits and closes via the X button', async () => {
    const props = await renderBar({ query: 'ship', matchCount: 1, activeIndex: 1 });

    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        'value'
      )!.set!;
      setter.call(input(), 'codex');
      input().dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(props.onQueryChange).toHaveBeenCalledWith('codex');

    await act(async () => {
      buttonByLabel('关闭查找').click();
    });
    expect(props.onClose).toHaveBeenCalledTimes(1);
  });

  it('steps from the prev/next buttons only when a query exists', async () => {
    const props = await renderBar({ query: 'ship', matchCount: 2, activeIndex: 1 });

    await act(async () => {
      buttonByLabel('下一个结果').click();
    });
    expect(props.onStep).toHaveBeenCalledWith(true);

    await act(async () => {
      buttonByLabel('上一个结果').click();
    });
    expect(props.onStep).toHaveBeenLastCalledWith(false);
  });

  it('focuses and reselects the input on mount and on focus tokens', async () => {
    await renderBar({ focusToken: 0 });
    expect(document.activeElement).toBe(input());

    await act(async () => {
      input().blur();
    });
    expect(document.activeElement).not.toBe(input());

    await renderBar({ focusToken: 1 });
    expect(document.activeElement).toBe(input());
  });
});
