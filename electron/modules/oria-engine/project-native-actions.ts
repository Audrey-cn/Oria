import { stat } from 'node:fs/promises';

import { ipcMain, shell } from 'electron';
import { z } from 'zod';

import type { OriaCoreRuntimeService } from './service-types';
import type { TerminalService } from '../terminal/service';
import { windowRegistryService } from '../window-registry';
import { resolveTerminalWorkspaceDirectory } from '../terminal/workspace-directory';

const projectRefSchema = z
  .object({
    id: z.string().trim().min(1).max(16_384),
    path: z.string().trim().min(1).max(16_384),
    profile: z.string().trim().min(1).max(256).nullable(),
    isAuto: z.boolean(),
  })
  .strict();

const OPEN_PROJECT_FOLDER_CHANNEL = 'oria-engine:open-project-folder';
const CREATE_PROJECT_TERMINAL_CHANNEL = 'oria-engine:create-project-terminal';
const RECONNECT_PROJECT_TERMINAL_CHANNEL = 'oria-engine:reconnect-project-terminal';

export const ORIA_CORE_PROJECT_NATIVE_ACTION_CHANNELS = {
  openProjectFolder: OPEN_PROJECT_FOLDER_CHANNEL,
  createProjectTerminal: CREATE_PROJECT_TERMINAL_CHANNEL,
  reconnectProjectTerminal: RECONNECT_PROJECT_TERMINAL_CHANNEL,
} as const;

const terminalDimensionSchema = z.number().int().min(1).max(1_000);
const createProjectTerminalSchema = z
  .object({
    project: projectRefSchema,
    directory: z.string().min(1).max(16_384).optional(),
    name: z.string().max(128).optional(),
    cols: terminalDimensionSchema.optional(),
    rows: terminalDimensionSchema.optional(),
  })
  .strict();
const reconnectProjectTerminalSchema = z.object({ project: projectRefSchema }).strict();

function requireMainWindow(event: { sender: Electron.WebContents }): void {
  if (
    event.sender.isDestroyed() ||
    windowRegistryService.getByWebContentsId(event.sender.id)?.type !== 'main'
  ) {
    throw new Error('Main window access required.');
  }
}

function projectTerminalScope(profile: string | null, projectId: string): string {
  return `oria-core-project:${profile ?? 'launch'}:${projectId}`;
}

export function registerOriaCoreProjectNativeActions(input: {
  service: Pick<OriaCoreRuntimeService, 'resolveProject'>;
  terminal: Pick<TerminalService, 'createSession' | 'attachTaskSessions'>;
}): () => void {
  ipcMain.handle(OPEN_PROJECT_FOLDER_CHANNEL, async (event, value) => {
    requireMainWindow(event);
    const parsed = projectRefSchema.safeParse(value);
    if (!parsed.success) throw new Error('Invalid Oria Core project folder input.');

    const project = await input.service.resolveProject(event.sender.id, parsed.data);
    const rootStat = await stat(project.root);
    if (!rootStat.isDirectory())
      throw new Error('Oria Core project root must be an existing directory.');
    const error = await shell.openPath(project.root);
    return error ? { ok: false as const, error } : { ok: true as const };
  });
  ipcMain.handle(CREATE_PROJECT_TERMINAL_CHANNEL, async (event, value) => {
    requireMainWindow(event);
    const parsed = createProjectTerminalSchema.safeParse(value);
    if (!parsed.success) throw new Error('Invalid Oria Core project terminal input.');
    const project = await input.service.resolveProject(event.sender.id, parsed.data.project);
    const scope = projectTerminalScope(project.profile, project.projectId);
    return input.terminal.createSession(
      {
        taskSessionId: scope,
        workspaceRoot: project.root,
        cwd: parsed.data.directory
          ? await resolveTerminalWorkspaceDirectory(project.root, parsed.data.directory)
          : project.root,
        ...(parsed.data.name !== undefined ? { name: parsed.data.name } : {}),
        ...(parsed.data.cols !== undefined ? { cols: parsed.data.cols } : {}),
        ...(parsed.data.rows !== undefined ? { rows: parsed.data.rows } : {}),
      },
      event.sender
    );
  });
  ipcMain.handle(RECONNECT_PROJECT_TERMINAL_CHANNEL, async (event, value) => {
    requireMainWindow(event);
    const parsed = reconnectProjectTerminalSchema.safeParse(value);
    if (!parsed.success) throw new Error('Invalid Oria Core project terminal reconnect input.');
    const project = await input.service.resolveProject(event.sender.id, parsed.data.project);
    return {
      sessions: await input.terminal.attachTaskSessions(
        projectTerminalScope(project.profile, project.projectId),
        project.root,
        event.sender
      ),
    };
  });

  return () => {
    ipcMain.removeHandler(ORIA_CORE_PROJECT_NATIVE_ACTION_CHANNELS.openProjectFolder);
    ipcMain.removeHandler(ORIA_CORE_PROJECT_NATIVE_ACTION_CHANNELS.createProjectTerminal);
    ipcMain.removeHandler(ORIA_CORE_PROJECT_NATIVE_ACTION_CHANNELS.reconnectProjectTerminal);
  };
}
