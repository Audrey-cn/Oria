import { ipcMain } from 'electron';
import { readdirSync } from 'fs';
import { join } from 'path';
import { codeParserService } from './service';

const IGNORE_DIRS = new Set([
  '.git',
  'node_modules',
  'dist',
  'build',
  '.next',
  '.nuxt',
  'out',
  '.cache',
  '.vscode',
  '.idea',
  '__pycache__',
  '.tox',
  'venv',
  '.env',
  'coverage',
  '.turbo',
  '.vercel',
]);

interface FileEntry {
  name: string;
  path: string;
  type: 'file' | 'directory';
}

export function registerCodeParserIpc(): void {
  ipcMain.handle('code-parser:parse-file', async (_event, filePath: string) => {
    try {
      const definitions = await codeParserService.parseFile(filePath);
      return { ok: true, definitions };
    } catch (error) {
      return {
        ok: false,
        definitions: [],
        error: error instanceof Error ? error.message : String(error),
      };
    }
  });

  ipcMain.handle(
    'code-parser:parse-directory',
    async (_event, dirPath: string, maxFiles?: number) => {
      try {
        const results = await codeParserService.parseDirectory(dirPath, maxFiles);
        return { ok: true, results };
      } catch (error) {
        return {
          ok: false,
          results: [],
          error: error instanceof Error ? error.message : String(error),
        };
      }
    }
  );

  ipcMain.handle('code-parser:supported-extensions', async () => {
    try {
      return { ok: true, extensions: codeParserService.getSupportedExtensions() };
    } catch (error) {
      return {
        ok: false,
        extensions: [],
        error: error instanceof Error ? error.message : String(error),
      };
    }
  });

  ipcMain.handle('code-parser:list-directory', async (_event, dirPath: string) => {
    try {
      const entries = readdirSync(dirPath, { withFileTypes: true });
      return entries
        .filter((e) => !e.name.startsWith('.') && !IGNORE_DIRS.has(e.name))
        .map(
          (e): FileEntry => ({
            name: e.name,
            path: join(dirPath, e.name),
            type: e.isDirectory() ? 'directory' : 'file',
          })
        );
    } catch {
      return [];
    }
  });
}
