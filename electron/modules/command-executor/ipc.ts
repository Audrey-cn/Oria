import { ipcMain } from 'electron';
import { commandExecutorService } from './service';
import type { CommandExecution } from './service';

function rendererCommandExecutionRejected(command: string, cwd: string): CommandExecution {
  const now = Date.now();
  return {
    id: 'renderer-command-executor-disabled',
    command,
    cwd,
    status: 'failed',
    exitCode: null,
    stdout: '',
    stderr: 'Command executor execution is not available from the renderer.',
    startedAt: now,
    completedAt: now,
    pid: null,
  };
}

export function registerCommandExecutorIpc(): void {
  ipcMain.handle('command-executor:execute', async (_event, command: string, cwd: string) => {
    return rendererCommandExecutionRejected(command, cwd);
  });

  ipcMain.handle('command-executor:cancel', async (_event, id: string) => {
    return commandExecutorService.cancelCommand(id);
  });

  ipcMain.handle('command-executor:get-status', async (_event, id: string) => {
    return commandExecutorService.getCommandStatus(id);
  });

  ipcMain.handle('command-executor:list-active', async () => {
    return commandExecutorService.listActiveCommands();
  });

  ipcMain.handle('command-executor:update-config', async () => {
    return {
      ok: false,
      error: 'Command executor configuration is not available from the renderer.',
    };
  });

  ipcMain.handle('command-executor:get-config', async () => {
    return commandExecutorService.getConfig();
  });
}
