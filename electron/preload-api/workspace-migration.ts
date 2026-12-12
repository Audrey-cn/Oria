import type { IpcRenderer } from 'electron';
import type {
  WorkspaceMigrationApi,
  WorkspaceMigrationImportOptions,
} from '../../src/types/electron-api-features';
import { ch } from '../shared/ipc-channels';

export function createWorkspaceMigrationApi(ipcRenderer: IpcRenderer): WorkspaceMigrationApi {
  return {
    scan: () => ipcRenderer.invoke(ch('workspace-migration:scan')),
    import: (input?: WorkspaceMigrationImportOptions) =>
      ipcRenderer.invoke(ch('workspace-migration:import'), input),
  };
}
