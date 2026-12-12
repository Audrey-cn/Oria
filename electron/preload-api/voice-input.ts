import type { IpcRenderer, IpcRendererEvent } from 'electron';
import { ch } from '../shared/ipc-channels'; // T-6: bare-literal guard

export function createVoiceInputApi(ipcRenderer: IpcRenderer) {
  return {
    start: (): Promise<{ ok: boolean; transcript?: string; error?: string }> =>
      ipcRenderer.invoke(ch('voice-input:start')),
    startWithPreview: (
      requestId: string
    ): Promise<{ ok: boolean; transcript?: string; error?: string }> =>
      ipcRenderer.invoke(ch('voice-input:start-preview'), requestId),
    onPreview: (callback: (update: { requestId: string; text: string }) => void) => {
      const listener = (_event: IpcRendererEvent, update: { requestId: string; text: string }) =>
        callback(update);
      ipcRenderer.on(ch('voice-input:preview'), listener);
      return () => ipcRenderer.removeListener(ch('voice-input:preview'), listener);
    },
    cancel: (): Promise<void> => ipcRenderer.invoke(ch('voice-input:cancel')),
    stop: (): Promise<void> => ipcRenderer.invoke(ch('voice-input:stop')),
    isAvailable: (): Promise<boolean> => ipcRenderer.invoke(ch('voice-input:is-available')),
    transcribe: (input: {
      audioBase64: string;
      endpoint: string;
      model: string;
      apiKey?: string;
      partial?: boolean;
    }) =>
      ipcRenderer.invoke(ch('voice-input:transcribe'), input) as Promise<{
        ok: boolean;
        transcript?: string;
        error?: string;
      }>,
    testEndpoint: (input: { endpoint: string; apiKey?: string }) =>
      ipcRenderer.invoke(ch('voice-input:test-endpoint'), input) as Promise<{
        ok: boolean;
        models?: string[];
        error?: string;
      }>,
  };
}
