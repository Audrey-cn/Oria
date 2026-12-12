import type { IpcRenderer } from 'electron';
import type {
  AppProtocolEnvelope,
  AppProtocolCursor,
  AppProtocolReplay,
  CapabilitySnapshot,
  ThreadDetailSnapshot,
  ThreadSnapshot,
} from '../modules/app-protocol/types';
import { serializeAppProtocolEnvelope } from '../shared/app-protocol-envelope';
import { ch } from '../shared/ipc-channels'; // T-6: bare-literal guard

export function createAppProtocolApi(ipcRenderer: IpcRenderer) {
  return {
    getSnapshot: async () =>
      serializeAppProtocolEnvelope(await ipcRenderer.invoke(ch('app-protocol:get-snapshot'))),
    listThreads: () =>
      ipcRenderer.invoke(ch('app-protocol:list-threads')) as Promise<ThreadSnapshot[]>,
    getThread: (threadId: string) =>
      ipcRenderer.invoke(ch('app-protocol:get-thread'), threadId) as Promise<
        ThreadDetailSnapshot | undefined
      >,
    getCapabilities: () =>
      ipcRenderer.invoke(ch('app-protocol:get-capabilities')) as Promise<CapabilitySnapshot>,
    reconnect: async (cursor: AppProtocolCursor) => {
      const replay = (await ipcRenderer.invoke(
        ch('app-protocol:reconnect'),
        cursor
      )) as AppProtocolReplay;
      return {
        reset: replay.reset,
        cursor: replay.cursor,
        events: replay.events.map(serializeAppProtocolEnvelope),
      };
    },
    onSnapshotChanged: (callback: (snapshot: AppProtocolEnvelope) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, snapshot: unknown) => {
        try {
          callback(serializeAppProtocolEnvelope(snapshot));
        } catch {
          // Malformed main-to-renderer state fails closed at the preload boundary.
        }
      };
      ipcRenderer.on('app-protocol:snapshot-changed', handler);
      return () => ipcRenderer.removeListener('app-protocol:snapshot-changed', handler);
    },
  };
}
