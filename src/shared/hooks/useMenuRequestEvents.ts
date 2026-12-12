import { useEffect, useRef } from 'react';

export interface MenuRequestEventsOptions {
  /** File > Open Folder… — run the shell's open-folder / add-workspace flow. */
  onOpenFolder?: () => void;
  /** Check for Updates… — open the settings panel on the About section. */
  onOpenUpdates?: () => void;
  onOpenSettings?: () => void;
  onNewChat?: () => void;
  onToggleSidebar?: () => void;
  onCommandPalette?: () => void;
}

type MenuEventSubscription = (callback: () => void) => () => void;

/** Subscribe on mount and dispatch native menu requests to the latest callbacks. */
export function useMenuRequestEvents(options: MenuRequestEventsOptions): void {
  const optionsRef = useRef(options);

  useEffect(() => {
    optionsRef.current = options;
  }, [options]);

  useEffect(() => {
    const api = typeof window !== 'undefined' ? window.electronAPI : undefined;
    const unsubscribes: Array<() => void> = [];

    const subscribe = (
      register: MenuEventSubscription | undefined,
      name: keyof MenuRequestEventsOptions
    ) => {
      if (register && optionsRef.current[name]) {
        unsubscribes.push(register(() => optionsRef.current[name]?.()));
      }
    };

    subscribe(api?.onOpenFolderRequested, 'onOpenFolder');
    subscribe(api?.onOpenUpdatesRequested, 'onOpenUpdates');
    subscribe(api?.onOpenSettingsRequested, 'onOpenSettings');
    subscribe(api?.onNewChatRequested, 'onNewChat');
    subscribe(api?.onToggleSidebarRequested, 'onToggleSidebar');
    subscribe(api?.onCommandPaletteRequested, 'onCommandPalette');

    return () => {
      for (const unsubscribe of unsubscribes) {
        unsubscribe();
      }
    };
  }, []);
}
