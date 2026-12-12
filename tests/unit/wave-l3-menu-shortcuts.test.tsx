/** @vitest-environment jsdom */

import { EventEmitter } from 'node:events';
import type { IpcRenderer } from 'electron';
import { act, cleanup, fireEvent, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createMenuEventsApi } from '../../electron/preload-api/menu-events';
import {
  useActionShortcuts,
  useKeyboardShortcuts,
} from '../../src/modules/chat-shell/hooks/useKeyboardShortcuts';
import { useMenuRequestEvents } from '../../src/shared/hooks/useMenuRequestEvents';
import { useKeybindingStore } from '../../src/stores/useKeybindingStore';

afterEach(() => {
  cleanup();
  useKeybindingStore.getState().clearAll();
  vi.unstubAllGlobals();
});

describe('Wave L3-A shortcuts', () => {
  it.each([
    ['b', '∫', 'KeyB'],
    ['2', '™', 'Digit2'],
    ['s', 'S', ''],
  ])('matches Option+Cmd+%s using the physical code or key fallback', (key, eventKey, code) => {
    const handler = vi.fn();
    renderHook(() =>
      useKeyboardShortcuts([{ key, meta: true, alt: true, handler, description: 'Test shortcut' }])
    );

    expect(fireEvent.keyDown(window, { key: eventKey, code, metaKey: true, altKey: true })).toBe(
      false
    );
    expect(handler).toHaveBeenCalledOnce();
  });

  it('applies live overrides and rejects Ctrl or Cmd for an unmodified binding', () => {
    const handler = vi.fn();
    renderHook(() => useActionShortcuts([{ actionId: 'new-chat', handler }]));

    fireEvent.keyDown(window, { key: 'n', ctrlKey: true });
    expect(handler).toHaveBeenCalledOnce();
    act(() => useKeybindingStore.getState().setOverride('new-chat', { key: 'F2' }));

    fireEvent.keyDown(window, { key: 'n', ctrlKey: true });
    fireEvent.keyDown(window, { key: 'F2', ctrlKey: true });
    fireEvent.keyDown(window, { key: 'F2', metaKey: true });
    expect(handler).toHaveBeenCalledOnce();

    fireEvent.keyDown(window, { key: 'F2' });
    expect(handler).toHaveBeenCalledTimes(2);
  });

  it('honors the registry permission to trigger a shortcut in an input', () => {
    const handler = vi.fn();
    renderHook(() => useActionShortcuts([{ actionId: 'stop-generation', handler }]));
    const input = document.createElement('input');
    document.body.append(input);
    try {
      fireEvent.keyDown(input, { key: 'c', metaKey: true });
      expect(handler).toHaveBeenCalledOnce();
    } finally {
      input.remove();
    }
  });
});

describe('Wave L3-A native menu requests', () => {
  it('routes all four channels through the preload bridge and cleans up on unmount', () => {
    const ipcRenderer = new EventEmitter();
    vi.stubGlobal('electronAPI', createMenuEventsApi(ipcRenderer as unknown as IpcRenderer));
    const onOpenSettings = vi.fn();
    const onNewChat = vi.fn();
    const onToggleSidebar = vi.fn();
    const onCommandPalette = vi.fn();
    const { unmount } = renderHook(() =>
      useMenuRequestEvents({ onOpenSettings, onNewChat, onToggleSidebar, onCommandPalette })
    );
    const requests = [
      ['menu:open-settings', onOpenSettings],
      ['menu:new-chat', onNewChat],
      ['menu:toggle-sidebar', onToggleSidebar],
      ['menu:command-palette', onCommandPalette],
    ] as const;

    for (const [channel, callback] of requests) {
      ipcRenderer.emit(channel, {});
      expect(callback).toHaveBeenCalledExactlyOnceWith();
    }

    unmount();
    for (const [channel, callback] of requests) {
      ipcRenderer.emit(channel, {});
      expect(callback).toHaveBeenCalledOnce();
    }
  });
});
