/** @vitest-environment jsdom */

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/stores/useAppStore', () => ({ useAppStore: vi.fn() }));
vi.mock('react-router', () => ({ useLocation: () => ({ pathname: '/' }) }));

import { useAppStore } from '../../src/stores/useAppStore';
import { FindInPageBar } from '../../src/shared/ui/FindInPageBar';
import {
  claimChatThreadFind,
  isChatThreadFindClaimed,
} from '../../src/shared/hooks/thread-find-claim';

describe('FindInPageBar chat-thread claim', () => {
  let root: Root;
  let host: HTMLDivElement;

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('requestAnimationFrame', () => 1);
    vi.mocked(useAppStore).mockReturnValue({ settings: { language: 'zh' } } as never);
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    document.body.replaceChildren();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  function dispatchCmdF() {
    const event = new KeyboardEvent('keydown', { key: 'f', metaKey: true, cancelable: true });
    window.dispatchEvent(event);
    return event;
  }

  it('does not steal focus from settings and releases the shortcut on close', () => {
    act(() => root.render(<FindInPageBar />));
    const panel = document.createElement('section');
    panel.setAttribute('data-settings-shell', '');
    document.body.append(panel);
    act(() => {
      expect(dispatchCmdF().defaultPrevented).toBe(false);
    });
    expect(host.querySelector('input')).toBeNull();
    panel.remove();
    act(() => {
      expect(dispatchCmdF().defaultPrevented).toBe(true);
    });
    expect(host.querySelector('input')).not.toBeNull();
  });

  it('opens the page find bar on Cmd+F when no chat view claims the chord', async () => {
    await act(async () => {
      root.render(<FindInPageBar />);
    });
    await act(async () => {
      dispatchCmdF();
    });
    expect(host.querySelector('input[role="searchbox"]')).not.toBeNull();
  });

  it('yields Cmd+F without preventDefault while a chat view claims the chord', async () => {
    const release = claimChatThreadFind();
    try {
      expect(isChatThreadFindClaimed()).toBe(true);
      await act(async () => {
        root.render(<FindInPageBar />);
      });

      let event: KeyboardEvent | undefined;
      await act(async () => {
        event = dispatchCmdF();
      });
      expect(event!.defaultPrevented).toBe(false);
      expect(host.querySelector('input[role="searchbox"]')).toBeNull();
    } finally {
      release();
    }
    expect(isChatThreadFindClaimed()).toBe(false);
  });

  it('opens again after the claim is released', async () => {
    const release = claimChatThreadFind();
    await act(async () => {
      root.render(<FindInPageBar />);
    });
    await act(async () => {
      dispatchCmdF();
    });
    expect(host.querySelector('input[role="searchbox"]')).toBeNull();

    release();
    await act(async () => {
      dispatchCmdF();
    });
    expect(host.querySelector('input[role="searchbox"]')).not.toBeNull();
  });

  it('releases idempotently so double release keeps the counter balanced', () => {
    const release = claimChatThreadFind();
    expect(isChatThreadFindClaimed()).toBe(true);
    release();
    release();
    expect(isChatThreadFindClaimed()).toBe(false);
  });
});
