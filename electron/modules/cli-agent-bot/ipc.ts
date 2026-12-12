import { ipcMain } from 'electron';
import { ch } from '../../shared/ipc-channels';
import { cliAgentBotService } from './service';
import { windowRegistryService } from '../window-registry';

function isMainWindow(
  event: { sender?: { id?: number; isDestroyed?: () => boolean } } | null | undefined
): boolean {
  const sender = event?.sender;
  return (
    sender?.isDestroyed?.() !== true &&
    typeof sender?.id === 'number' &&
    windowRegistryService.getByWebContentsId(sender.id)?.type === 'main'
  );
}

export function registerCliAgentBotIpc(): void {
  ipcMain.handle(ch('cli-agent:get-routing-policy'), async (event) => {
    if (!isMainWindow(event)) throw new Error('Main window access required.');
    return cliAgentBotService.getRoutingPolicy();
  });
  ipcMain.handle(ch('cli-agent:save-routing-policy'), async (event, policy: unknown) => {
    if (!isMainWindow(event)) throw new Error('Main window access required.');
    return cliAgentBotService.saveRoutingPolicy(policy);
  });
  ipcMain.handle(ch('cli-agent:test-engine'), async (event, input: unknown) => {
    if (!isMainWindow(event))
      return { ok: false, latencyMs: 0, error: 'Main window access required.' };
    return cliAgentBotService.testEngine(input);
  });
  ipcMain.handle(ch('cli-agent-bot:detect'), async () => cliAgentBotService.detect());
  ipcMain.handle(ch('cli-agent-bot:run'), async (event, input: unknown) => {
    if (!isMainWindow(event)) return { ok: false, error: 'Main window access required.' };
    return cliAgentBotService.run(input, event.sender);
  });
  ipcMain.handle(ch('cli-agent-bot:cancel'), async (event, runId: unknown) => {
    if (!isMainWindow(event)) return { ok: false };
    return cliAgentBotService.cancel(runId, event.sender.id);
  });
}
