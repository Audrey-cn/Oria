import type { IpcRenderer } from 'electron';
import type { RsiReviewApi } from '../../src/types/electron-api-features';
import { ch } from '../shared/ipc-channels';

export function createRsiReviewApi(ipcRenderer: IpcRenderer): RsiReviewApi {
  return {
    rsiListProposals: () => ipcRenderer.invoke(ch('rsi:list-proposals')),
    rsiScanProposals: () => ipcRenderer.invoke(ch('rsi:scan-proposals')),
    rsiResolveProposal: (id, action) => ipcRenderer.invoke(ch('rsi:resolve-proposal'), id, action),
  };
}
