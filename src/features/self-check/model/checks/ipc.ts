import type { SelfCheckItem } from '../types';
import { passItem, failItem, skipItem, getElectronApi, elapsed } from '../check-utils';

export async function checkIpcRoundtrip(): Promise<SelfCheckItem> {
  const start = performance.now();
  const api = getElectronApi();
  if (!api || typeof api.ping !== 'function') {
    return skipItem(
      'ipc-ping',
      'ipc',
      'IPC ping',
      'Sends ping and expects pong',
      'IPC is unavailable in browser preview.'
    );
  }

  try {
    const result = await (api.ping as () => Promise<string>)();
    if (result === 'pong') {
      return passItem(
        'ipc-ping',
        'ipc',
        'IPC ping',
        'Sends ping and expects pong',
        'Received pong',
        elapsed(start)
      );
    }
    return failItem(
      'ipc-ping',
      'ipc',
      'IPC ping',
      'Sends ping and expects pong',
      `Expected pong, got ${String(result)}`,
      'Check main-process IPC handlers.',
      elapsed(start)
    );
  } catch (error) {
    return failItem(
      'ipc-ping',
      'ipc',
      'IPC ping',
      'Sends ping and expects pong',
      error instanceof Error ? error.message : String(error),
      'Check preload and IPC wiring.',
      elapsed(start)
    );
  }
}
