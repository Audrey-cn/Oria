import { ipcMain } from 'electron';
import { compileLatex, isTectonicAvailable, getLatexTemplate } from './service';

export function registerLatexIpc(): void {
  ipcMain.handle('latex:compile', async (_event, source: string, outputDir?: string) => {
    try {
      return await compileLatex(source, outputDir);
    } catch (error) {
      return {
        success: false,
        pdfPath: null,
        log: error instanceof Error ? error.message : String(error),
        errors: [{ line: 0, message: error instanceof Error ? error.message : String(error) }],
        warnings: [],
      };
    }
  });

  ipcMain.handle('latex:check-available', async () => {
    try {
      return await isTectonicAvailable();
    } catch {
      return false;
    }
  });

  ipcMain.handle('latex:get-template', async (_event, name: string) => {
    try {
      return await getLatexTemplate(name);
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  });
}
