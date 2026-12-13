import type { IpcRenderer } from 'electron';
import type { KnowledgeSourcesApi } from '../../src/types/knowledge-sources';
import { ch } from '../shared/ipc-channels';

export function createKnowledgeSourcesApi(ipcRenderer: IpcRenderer): KnowledgeSourcesApi {
  return {
    list: (profile) => ipcRenderer.invoke(ch('knowledge:list'), profile),
    preview: (profile) => ipcRenderer.invoke(ch('knowledge:preview'), profile),
    discard: (token) => ipcRenderer.invoke(ch('knowledge:discard'), token),
    attach: (profile, token, canCreate) =>
      ipcRenderer.invoke(ch('knowledge:attach'), profile, token, canCreate),
    detach: (profile, id) => ipcRenderer.invoke(ch('knowledge:detach'), profile, id),
    search: (profile, id, query) => ipcRenderer.invoke(ch('knowledge:search'), profile, id, query),
    read: (profile, id, path) => ipcRenderer.invoke(ch('knowledge:read'), profile, id, path),
    create: (profile, id, title, text) =>
      ipcRenderer.invoke(ch('knowledge:create'), profile, id, title, text),
    onChanged: (listener) => {
      const forward = (_event: Electron.IpcRendererEvent, profile: string | null) =>
        listener(profile);
      ipcRenderer.on(ch('knowledge:changed'), forward);
      return () => ipcRenderer.removeListener(ch('knowledge:changed'), forward);
    },
  };
}
