import { INVOKE_CHANNELS, SEND_CHANNELS } from '../../../electron/shared/ipc-channels';

// Local object constant: string-valued properties (same shape as the
// main-process ORIA_CORE_RUNTIME_CHANNELS map).
const LOCAL_CHANNELS = {
  openTab: 'preload-local:open-tab',
  closeTab: 'preload-local:close-tab',
};

ipcRenderer.invoke(LOCAL_CHANNELS.openTab);
ipcRenderer.invoke(LOCAL_CHANNELS['closeTab']);
// Imported registry object: bracket access resolves to the key itself,
// because registry keys ARE the channel names.
ipcRenderer.invoke(INVOKE_CHANNELS['oria-engine:get-status']);
ipcRenderer.send(SEND_CHANNELS['toggle:quick-window']);
// Unknown object constant must be reported as unresolved, not silently dropped.
ipcRenderer.invoke(UNKNOWN_CHANNELS['missing-channel']);
