import { ipcMain } from 'electron';
import { listPresetAgents, getPresetAgent } from '../../modules/preset-agents';

/** IPC for the preset-agent catalog (for a future picker UI). */
export function registerPresetAgentHandlers(): void {
  ipcMain.handle('preset-agents:list', async () => listPresetAgents());
  ipcMain.handle('preset-agents:get', async (_event, id: string) => getPresetAgent(id) ?? null);
}
