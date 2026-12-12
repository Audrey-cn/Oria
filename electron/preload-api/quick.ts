import type { IpcRenderer, IpcRendererEvent } from 'electron';
import type { AgentDeltaEvent, AgentErrorEvent, AgentFinishEvent } from './agent';

// Local bare-literal guard. Inlining `ch` here keeps the quick-preload entry
// free of the shared `ipc-channels` module so the preload bundle stays a single
// self-contained file. Sandboxed preloads (`sandbox: true`) cannot require()
// code-split chunks, so any module shared across preload entries would break
// the preload at startup (the renderer then falls back to the dev mock).
export function ch(name: string): string {
  return name;
}

export function onQuickIpcEvent<T>(
  ipcRenderer: IpcRenderer,
  channel: string,
  callback: (data: T) => void
): () => void {
  const handler = (_event: IpcRendererEvent, data: T) => callback(data);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
}

export function createQuickApi(ipcRenderer: IpcRenderer) {
  return {
    openScreenRecordingPrivacy: () =>
      ipcRenderer.invoke(ch('companion:open-screen-privacy')) as Promise<void>,
    voiceInput: {
      start: () => ipcRenderer.invoke(ch('voice-input:start')),
      stop: () => ipcRenderer.invoke(ch('voice-input:stop')),
      cancel: () => ipcRenderer.invoke(ch('voice-input:cancel')),
      isAvailable: () => ipcRenderer.invoke(ch('voice-input:is-available')),
    },
    ping: () => ipcRenderer.invoke(ch('ping')) as Promise<string>,
    sendQuickMessage: (message: string) => ipcRenderer.invoke(ch('quick:send-message'), message),
    toggleQuickWindow: () => ipcRenderer.send(ch('toggle:quick-window')),
    theme: {
      /** Authoritative AppSettings theme snapshot ('light' | 'dark' | 'auto'). */
      get: () =>
        ipcRenderer.invoke(ch('chrome:get-theme')) as Promise<{ mode: 'light' | 'dark' | 'auto' }>,
      /** Fired when any window changes the app theme (main-window sync). */
      onChanged: (callback: (payload: { mode: 'light' | 'dark' | 'auto' }) => void) =>
        onQuickIpcEvent(ipcRenderer, 'chrome:theme-changed', callback),
    },
    agent: {
      onDelta: (callback: (data: AgentDeltaEvent) => void) =>
        onQuickIpcEvent(ipcRenderer, 'agent:delta', callback),
      onFinish: (callback: (data: AgentFinishEvent) => void) =>
        onQuickIpcEvent(ipcRenderer, 'agent:finish', callback),
      onError: (callback: (data: AgentErrorEvent) => void) =>
        onQuickIpcEvent(ipcRenderer, 'agent:error', callback),
    },
  };
}
