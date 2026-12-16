import type { IpcRenderer } from 'electron';
import { onIpcEvent } from './helpers';
import { ch } from '../shared/ipc-channels'; // T-6: bare-literal guard

// The preload runs in a renderer, while the Electron TypeScript project uses Node libs.
declare const window: EventTarget;

export interface NotificationNavigation {
  kind: 'open-session';
  sessionId: string;
}

export interface ShellModeNavigation {
  kind: 'switch-mode';
  mode: 'workbench' | 'bots';
}

export interface OpenSettingsNavigation {
  kind: 'open-settings';
}

export interface OpenTaskInboxNavigation {
  kind: 'open-task-inbox';
  taskId?: string;
}

type Navigation =
  NotificationNavigation | ShellModeNavigation | OpenSettingsNavigation | OpenTaskInboxNavigation;

export function createNotificationsApi(ipcRenderer: IpcRenderer) {
  let pendingMode: ShellModeNavigation['mode'] | undefined;
  let modeListener: ((mode: ShellModeNavigation['mode']) => void) | undefined;
  let settingsReady = false;
  let pendingSettings = false;
  let pendingInbox: OpenTaskInboxNavigation | undefined;
  let inboxListener: ((navigation: OpenTaskInboxNavigation) => void) | undefined;
  const openSettings = () => window.dispatchEvent(new CustomEvent('oria:open-settings'));
  window.addEventListener(
    'oria:settings-navigation-ready',
    () => {
      settingsReady = true;
      if (pendingSettings) openSettings();
      pendingSettings = false;
    },
    { once: true }
  );
  // Native navigation can arrive while the main renderer is still mounting its shell.
  onIpcEvent<Navigation>(ipcRenderer, 'notifications:navigate', (navigation) => {
    if (navigation.kind === 'open-settings') {
      // Replay a cold-start request once the shell has installed its listener.
      pendingSettings = !settingsReady;
      openSettings();
    } else if (navigation.kind === 'open-task-inbox') {
      // The inbox lives in the Bots shell: switch there first, then open it.
      if (modeListener) {
        pendingMode = undefined;
        modeListener('bots');
      } else {
        pendingMode = 'bots';
      }
      if (inboxListener) inboxListener(navigation);
      else pendingInbox = navigation;
    } else if (navigation.kind === 'switch-mode') {
      if (modeListener) {
        pendingMode = undefined;
        modeListener(navigation.mode);
      } else {
        pendingMode = navigation.mode;
      }
    }
  });
  return {
    show: (options: {
      title: string;
      body: string;
      type?: 'info' | 'success' | 'warning' | 'error' | 'task-complete' | 'approval-request';
      silent?: boolean;
      sessionId?: string;
    }) => ipcRenderer.invoke(ch('notifications:show'), options),
    isSupported: () => ipcRenderer.invoke(ch('notifications:is-supported')),
    onNavigate: (callback: (navigation: NotificationNavigation) => void) =>
      onIpcEvent<Navigation>(ipcRenderer, 'notifications:navigate', (navigation) => {
        if (navigation.kind === 'open-session') callback(navigation);
      }),
    /** Tell main which Bot thread is on screen so task notifications skip it. */
    setBotTaskViewing: (viewing: { sessionId?: string | null; groupId?: string | null }) => {
      // Best-effort hint; a missing send surface must never break the renderer.
      try {
        ipcRenderer.send?.(ch('bot-task-notifications:set-viewing'), {
          sessionId: viewing?.sessionId ?? null,
          groupId: viewing?.groupId ?? null,
        });
      } catch {
        // ignore
      }
    },
    onOpenTaskInbox: (callback: (navigation: OpenTaskInboxNavigation) => void) => {
      inboxListener = callback;
      if (pendingInbox) {
        const navigation = pendingInbox;
        pendingInbox = undefined;
        queueMicrotask(() => callback(navigation));
      }
      return () => {
        if (inboxListener === callback) inboxListener = undefined;
      };
    },
    onSwitchMode: (callback: (mode: ShellModeNavigation['mode']) => void) => {
      modeListener = callback;
      if (pendingMode) {
        // Apply the tray intent after the shell's landing-mode layout effects.
        queueMicrotask(() => {
          if (modeListener !== callback || !pendingMode) return;
          const mode = pendingMode;
          pendingMode = undefined;
          callback(mode);
        });
      }
      return () => {
        if (modeListener === callback) modeListener = undefined;
      };
    },
  };
}
