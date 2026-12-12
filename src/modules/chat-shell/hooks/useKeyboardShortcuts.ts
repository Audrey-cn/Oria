import { useEffect, useCallback } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useKeybindingStore } from '../../../stores/useKeybindingStore';
import { getAction, type ActionId } from '../../../shared/keybindings/registry';

export interface ShortcutConfig {
  key: string;
  ctrl?: boolean;
  meta?: boolean;
  alt?: boolean;
  shift?: boolean;
  allowInInput?: boolean;
  handler: () => void;
  description: string;
}

export function useKeyboardShortcuts(shortcuts: ShortcutConfig[]) {
  const handleKeyDown = useCallback(
    (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      const target = event.target as HTMLElement;
      const isInput =
        target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable;
      for (const shortcut of shortcuts) {
        const ctrlOrMeta = shortcut.ctrl || shortcut.meta;
        const matchCtrlOrMeta = ctrlOrMeta
          ? event.ctrlKey || event.metaKey
          : !event.ctrlKey && !event.metaKey;
        const matchAlt = shortcut.alt ? event.altKey : !event.altKey;
        const matchShift = shortcut.shift ? event.shiftKey : !event.shiftKey;
        if (!matchCtrlOrMeta || !matchShift || !matchAlt) continue;

        const key = shortcut.key.toLowerCase();
        if (isInput && !shortcut.allowInInput && key !== 'escape') continue;

        let matchKey = event.key.toLowerCase() === key;
        // macOS Option can produce a composed character in event.key.
        if (shortcut.alt && /^[a-z0-9]$/.test(key)) {
          const code = /^[a-z]$/.test(key) ? `Key${key.toUpperCase()}` : `Digit${key}`;
          matchKey ||= event.code === code;
        }
        if (!matchKey) continue;

        event.preventDefault();
        shortcut.handler();
        return;
      }
    },
    [shortcuts]
  );

  useEffect(() => {
    // 非 DOM 渲染环境（SSR / node 测试）无真正事件挂载点 → 静默无绑定，
    // 与 oriaCoreShell 既有 window/document 守卫同式（batches 测试环境 window 无 .addEventListener）。
    if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return;
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [handleKeyDown]);
}

// ─── Action-based shortcuts (reads bindings from useKeybindingStore) ────────────

interface ActionShortcut {
  actionId: ActionId;
  handler: () => void;
}

/**
 * Like useKeyboardShortcuts but resolves key bindings from the keybinding store.
 * Call sites specify action IDs (from the registry) and handlers; the store
 * provides the effective key combo (user override or default).
 */
export function useActionShortcuts(actions: ActionShortcut[]) {
  const [getBinding] = useKeybindingStore(useShallow((s) => [s.getBinding, s.overrides] as const));

  const shortcuts: ShortcutConfig[] = actions.map(({ actionId, handler }) => {
    const combo = getBinding(actionId);
    return {
      ...combo,
      allowInInput: getAction(actionId).allowInInput,
      handler,
      description: actionId, // description is only used for debugging
    };
  });

  useKeyboardShortcuts(shortcuts);
}
