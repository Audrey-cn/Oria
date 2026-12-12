import type { GatewayStartupDecision } from './daemon-probe';

// The supervisor also runs headless. Publishing its mode must not initialize
// Electron IPC, the window registry or native SQLite bindings.
type Mode = GatewayStartupDecision['mode'];
const modes = new Map<string, Mode>();

export function publishDaemonSyncMode(userDataPath: string, mode: Mode): void {
  if (mode === 'embedded-fallback') modes.delete(userDataPath);
  else modes.set(userDataPath, mode);
}

export function readDaemonSyncMode(userDataPath: string): Mode {
  return modes.get(userDataPath) ?? 'embedded-fallback';
}
