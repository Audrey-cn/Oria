import type { IpcRenderer, IpcRendererEvent } from 'electron';
import type {
  ComputerWindowMode,
  ComputerWindowOpenOptions,
  ComputerWindowState,
  ComputerWindowStatus,
} from '../shared/computer-window';
import { ch } from '../shared/ipc-channels'; // T-6: bare-literal guard
import type {
  CompanionEndpoint,
  CompanionHost,
  CompanionHostWithStatus,
  CompanionScreenOptions,
  CompanionScreenStatus,
} from '../shared/companion-screen';
import type { SharedDesktopStartOptions, SharedDesktopStatus } from '../shared/shared-desktop';

// Only these methods are exposed in the standalone viewer's isolated world.
export function createComputerWindowApi(ipcRenderer: IpcRenderer) {
  return {
    companionScreenStatus: (): Promise<CompanionScreenStatus> =>
      ipcRenderer.invoke(ch('sandbox:companion-screen-status')),
    companionScreenConnect: (options: CompanionScreenOptions): Promise<CompanionScreenStatus> =>
      ipcRenderer.invoke(ch('sandbox:companion-screen-connect'), options),
    companionScreenSaveCredential: (
      input: CompanionEndpoint & { password: string; remember: boolean }
    ): Promise<boolean> =>
      ipcRenderer.invoke(ch('sandbox:companion-screen-save-credential'), input),
    companionScreenClearCredential: (endpoint: CompanionEndpoint): Promise<boolean> =>
      ipcRenderer.invoke(ch('sandbox:companion-screen-clear-credential'), endpoint),
    computerWindowClose: (): Promise<ComputerWindowStatus> =>
      ipcRenderer.invoke(ch('sandbox:computer-window-close')),
    computerWindowStatus: (): Promise<ComputerWindowStatus> =>
      ipcRenderer.invoke(ch('sandbox:computer-window-status')),
    computerWindowSetMode: (mode: ComputerWindowMode): Promise<ComputerWindowStatus> =>
      ipcRenderer.invoke(ch('sandbox:computer-window-set-mode'), mode),
    computerWindowSetConnection: (connected: boolean): Promise<void> =>
      ipcRenderer.invoke(ch('sandbox:computer-window-set-connection'), connected),
    onComputerWindowMode: (callback: (mode: ComputerWindowMode) => void) => {
      const handler = (_event: IpcRendererEvent, mode: ComputerWindowMode) => callback(mode);
      ipcRenderer.on('sandbox:computer-window-mode', handler);
      return () => ipcRenderer.removeListener('sandbox:computer-window-mode', handler);
    },
  };
}

export function createSandboxApi(ipcRenderer: IpcRenderer) {
  return {
    ...createComputerWindowApi(ipcRenderer),
    computerWindowOpen: (options: ComputerWindowOpenOptions): Promise<ComputerWindowStatus> =>
      ipcRenderer.invoke(ch('sandbox:computer-window-open'), options),
    onComputerWindowState: (callback: (state: ComputerWindowState) => void) => {
      const handler = (_event: IpcRendererEvent, state: ComputerWindowState) => callback(state);
      ipcRenderer.on('sandbox:computer-window-state', handler);
      return () => ipcRenderer.removeListener('sandbox:computer-window-state', handler);
    },
    validateCommand: (command: string) =>
      ipcRenderer.invoke(ch('sandbox:validate-command'), command),
    validateFilePath: (filePath: string, workingDir: string) =>
      ipcRenderer.invoke(ch('sandbox:validate-file-path'), filePath, workingDir),
    getConfig: () => ipcRenderer.invoke(ch('sandbox:get-config')),
    setConfig: (config: Record<string, unknown>) =>
      ipcRenderer.invoke(ch('sandbox:set-config'), config),
    dockerAvailable: () => ipcRenderer.invoke(ch('sandbox:docker-available')),
    companionHosts: (): Promise<CompanionHost[]> =>
      ipcRenderer.invoke(ch('sandbox:companion-hosts')),
    companionProbeHost: (
      endpoint: CompanionEndpoint
    ): Promise<Pick<CompanionHostWithStatus, 'reachable' | 'resolvedAddress'>> =>
      ipcRenderer.invoke(ch('sandbox:companion-probe-host'), endpoint),
    companionProbeHosts: (): Promise<CompanionHostWithStatus[]> =>
      ipcRenderer.invoke(ch('sandbox:companion-probe-hosts')),
    companionScreenConnect: (options: CompanionScreenOptions): Promise<CompanionScreenStatus> =>
      ipcRenderer.invoke(ch('sandbox:companion-screen-connect'), options),
    bootstrapRemoteVnc: (endpoint: CompanionEndpoint): Promise<CompanionScreenStatus> =>
      ipcRenderer.invoke(ch('sandbox:companion-screen-bootstrap'), endpoint),
    companionScreenDisconnect: (expected?: CompanionEndpoint): Promise<CompanionScreenStatus> =>
      ipcRenderer.invoke(ch('sandbox:companion-screen-disconnect'), expected),
    desktopStatus: (): Promise<SharedDesktopStatus> =>
      ipcRenderer.invoke(ch('sandbox:desktop-status')),
    desktopStart: (options?: SharedDesktopStartOptions): Promise<SharedDesktopStatus> =>
      ipcRenderer.invoke(ch('sandbox:desktop-start'), options),
    desktopStop: (): Promise<SharedDesktopStatus> => ipcRenderer.invoke(ch('sandbox:desktop-stop')),
    dockerRun: (options: {
      image: string;
      command: string[];
      workDir?: string;
      timeoutMs?: number;
      memoryMb?: number;
      networkDisabled?: boolean;
    }) => ipcRenderer.invoke(ch('sandbox:docker-run'), options),
  };
}
