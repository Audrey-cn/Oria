import { useEffect, useCallback } from 'react';

export interface ShortcutsConfig {
  onNewConversation?: () => void;
  onSearchConversations?: () => void;
  onToggleSidebar?: () => void;
  onToggleTerminal?: () => void;
  onToggleWorkspace?: () => void;
  onOpenSettings?: () => void;
  onCommandPalette?: () => void;
  onToggleActivity?: () => void;
  onEscape?: () => void;
}

interface ShortcutDefinition {
  key: string;
  ctrlOrMeta: boolean;
  shift: boolean;
  alt: boolean;
  handler: (() => void) | undefined;
  allowInInput: boolean;
}

export function useKeyboardShortcuts(config: ShortcutsConfig): void {
  const buildShortcuts = useCallback(
    (): ShortcutDefinition[] => [
      {
        key: 'n',
        ctrlOrMeta: true,
        shift: false,
        alt: false,
        handler: config.onNewConversation,
        allowInInput: false,
      },
      {
        key: 'k',
        ctrlOrMeta: true,
        shift: false,
        alt: false,
        handler: config.onSearchConversations,
        allowInInput: false,
      },
      {
        key: 'b',
        ctrlOrMeta: true,
        shift: false,
        alt: false,
        handler: config.onToggleSidebar,
        allowInInput: false,
      },
      {
        key: 'j',
        ctrlOrMeta: true,
        shift: false,
        alt: false,
        handler: config.onToggleTerminal,
        allowInInput: false,
      },
      {
        key: '.',
        ctrlOrMeta: true,
        shift: false,
        alt: false,
        handler: config.onToggleWorkspace,
        allowInInput: false,
      },
      {
        key: ',',
        ctrlOrMeta: true,
        shift: false,
        alt: false,
        handler: config.onOpenSettings,
        allowInInput: false,
      },
      {
        key: 'p',
        ctrlOrMeta: true,
        shift: true,
        alt: false,
        handler: config.onCommandPalette,
        allowInInput: false,
      },
      {
        // R2: Codex `codex.command.togglePriorityFilter` = CmdOrCtrl+Alt+U
        // (contract §1.3) — the sidebar Activity view toggle.
        key: 'u',
        ctrlOrMeta: true,
        shift: false,
        alt: true,
        handler: config.onToggleActivity,
        allowInInput: false,
      },
      {
        key: 'Escape',
        ctrlOrMeta: false,
        shift: false,
        alt: false,
        handler: config.onEscape,
        allowInInput: true,
      },
    ],
    [
      config.onNewConversation,
      config.onSearchConversations,
      config.onToggleSidebar,
      config.onToggleTerminal,
      config.onToggleWorkspace,
      config.onOpenSettings,
      config.onCommandPalette,
      config.onToggleActivity,
      config.onEscape,
    ]
  );

  useEffect(() => {
    if (typeof window === 'undefined' || typeof document === 'undefined') return;
    const handleKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement;
      const isInput =
        target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable;

      const shortcuts = buildShortcuts();

      for (const shortcut of shortcuts) {
        if (!shortcut.handler) continue;

        const keyMatch = event.key === shortcut.key;
        if (!keyMatch) continue;

        const modifierMatch = shortcut.ctrlOrMeta
          ? event.ctrlKey || event.metaKey
          : !event.ctrlKey && !event.metaKey;
        if (!modifierMatch) continue;

        const shiftMatch = shortcut.shift ? event.shiftKey : !event.shiftKey;
        if (!shiftMatch) continue;

        const altMatch = shortcut.alt ? event.altKey : !event.altKey;
        if (!altMatch) continue;

        if (isInput && !shortcut.allowInInput) continue;

        event.preventDefault();
        shortcut.handler();
        return;
      }
    };

    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [buildShortcuts]);
}
