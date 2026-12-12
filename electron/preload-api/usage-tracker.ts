import type { IpcRenderer } from 'electron';
import { ch } from '../shared/ipc-channels'; // T-6: bare-literal guard

export function createUsageTrackerApi(ipcRenderer: IpcRenderer) {
  return {
    getRecords: (sessionId?: string, limit?: number) =>
      ipcRenderer.invoke(ch('usage-tracker:get-records'), sessionId, limit),
    getSummary: (period?: 'today' | 'week' | 'month' | 'all') =>
      ipcRenderer.invoke(ch('usage-tracker:get-summary'), period),
    getTotalCost: (period?: 'today' | 'week' | 'month' | 'all') =>
      ipcRenderer.invoke(ch('usage-tracker:get-total-cost'), period),
  };
}
