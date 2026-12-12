import type { IpcRenderer } from 'electron';
import type { ON_CHANNELS } from '../shared/ipc-channels';

type MenuEventChannel = Extract<keyof typeof ON_CHANNELS, `menu:${string}`>;

/** Native application menu requests carry no payload. */
export function createMenuEventsApi(ipcRenderer: IpcRenderer) {
  const subscribe = (channel: MenuEventChannel) => (callback: () => void) => {
    const listener = () => callback();
    ipcRenderer.on(channel, listener);
    return () => {
      ipcRenderer.removeListener(channel, listener);
    };
  };

  return {
    onOpenFolderRequested: subscribe('menu:open-folder-requested'),
    onOpenUpdatesRequested: subscribe('menu:open-updates-requested'),
    onOpenSettingsRequested: subscribe('menu:open-settings'),
    onNewChatRequested: subscribe('menu:new-chat'),
    onToggleSidebarRequested: subscribe('menu:toggle-sidebar'),
    onCommandPaletteRequested: subscribe('menu:command-palette'),
  };
}
