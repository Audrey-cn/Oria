import { app, ipcMain, type IpcMainInvokeEvent } from 'electron';
import { ch } from '../../shared/ipc-channels';
import { windowRegistryService } from '../window-registry';
import { getSecretVaultService } from './index';

function mainWindowVault(event: IpcMainInvokeEvent) {
  const sender = event?.sender;
  if (
    !sender ||
    sender.isDestroyed() ||
    !event.senderFrame ||
    event.senderFrame !== sender.mainFrame ||
    windowRegistryService.getByWebContentsId(sender.id)?.type !== 'main'
  ) {
    throw new Error('Main window access required.');
  }
  return getSecretVaultService();
}

export function registerSecretVaultIpc(): void {
  ipcMain.handle(ch('vault:lookup-secret'), (event, input) =>
    mainWindowVault(event).lookupSecret(input)
  );
  ipcMain.handle(ch('vault:store-secret'), (event, input) =>
    mainWindowVault(event).storeSecret(input)
  );
  ipcMain.handle(ch('vault:authorize-bot'), (event, input) =>
    mainWindowVault(event).authorizeBot(input)
  );
  ipcMain.handle(ch('vault:revoke-secret'), (event, input) =>
    mainWindowVault(event).revokeSecret(input)
  );
  ipcMain.handle(ch('vault:list-secrets'), (event) => mainWindowVault(event).listSecrets());
  app.once('will-quit', () => getSecretVaultService().clearSessionSecrets());
}
