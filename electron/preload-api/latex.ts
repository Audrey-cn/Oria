import type { IpcRenderer } from 'electron';
import { ch } from '../shared/ipc-channels'; // T-6: bare-literal guard

export interface LatexCompilationResult {
  success: boolean;
  pdfPath: string | null;
  log: string;
  errors: Array<{ line: number; message: string }>;
  warnings: Array<{ line: number; message: string }>;
}

export function createLatexApi(ipcRenderer: IpcRenderer) {
  return {
    compile: (source: string, outputDir?: string): Promise<LatexCompilationResult> =>
      ipcRenderer.invoke(ch('latex:compile'), source, outputDir),
    checkAvailable: (): Promise<boolean> => ipcRenderer.invoke(ch('latex:check-available')),
    getTemplate: (name: string): Promise<string> =>
      ipcRenderer.invoke(ch('latex:get-template'), name),
  };
}
