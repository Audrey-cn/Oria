import type { IpcRenderer } from 'electron';
import { ch } from '../shared/ipc-channels'; // T-6: bare-literal guard

export interface PlatformInfo {
  os: 'windows' | 'macos' | 'linux';
  arch: 'x64' | 'arm64' | 'ia32';
  distro?: string;
  version?: string;
  isWSL: boolean;
  hasDocker: boolean;
  hasGit: boolean;
  hasNode: boolean;
  hasPython: boolean;
}

export function createPlatformDetectApi(ipcRenderer: IpcRenderer) {
  return {
    getInfo: (): Promise<PlatformInfo> => ipcRenderer.invoke(ch('platform-detect:info')),
    checkDependency: (name: string) =>
      ipcRenderer.invoke(ch('platform-detect:check-dependency'), name),
    suggestInstallations: (missing: string[]) =>
      ipcRenderer.invoke(ch('platform-detect:suggest-installations'), missing),
  };
}
