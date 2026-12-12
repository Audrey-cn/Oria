import type { IpcRenderer } from 'electron';
import { ch } from '../shared/ipc-channels'; // T-6: bare-literal guard

export function createCodeParserApi(ipcRenderer: IpcRenderer) {
  return {
    parseFile: (filePath: string) => ipcRenderer.invoke(ch('code-parser:parse-file'), filePath),
    parseDirectory: (dirPath: string, maxFiles?: number) =>
      ipcRenderer.invoke(ch('code-parser:parse-directory'), dirPath, maxFiles),
    getSupportedExtensions: () => ipcRenderer.invoke(ch('code-parser:supported-extensions')),
    listDirectory: (dirPath: string) =>
      ipcRenderer.invoke(ch('code-parser:list-directory'), dirPath),
  };
}
