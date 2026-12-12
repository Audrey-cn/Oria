import { ipcMain, type WebContents } from 'electron';
import { z } from 'zod';
import { validateOrThrow } from '../../shared/ipc-validation';
import { windowRegistryService } from '../window-registry';
import { getDefaultSessionWorkspaceAuthority } from '../workspace-authority/default';
import { terminalService } from './service';
import type { RuntimeAuthority } from '../../shared/runtime-authority';
import { resolveSessionWorkspaceRoot } from '../workspace-fs/root-registry';
import { resolveOriaCoreSessionCwd } from '../oria-engine/session-cwd-resolver';
import { resolveTerminalWorkspaceDirectory } from './workspace-directory';

const sessionIdSchema = z.string().min(1).max(128);
const readBufferSchema = z
  .object({ sessionId: sessionIdSchema, maxChars: z.number().int().nonnegative().optional() })
  .strict();
const terminalDimensionSchema = z.number().int().min(1).max(1_000);
const createRequestSchema = z
  .object({
    sessionId: sessionIdSchema,
    directory: z.string().min(1).max(16_384).optional(),
    name: z.string().max(128).optional(),
    cols: terminalDimensionSchema.optional(),
    rows: terminalDimensionSchema.optional(),
  })
  .strict();
const reconnectRequestSchema = z
  .object({
    taskSessionId: sessionIdSchema,
  })
  .strict();
const writeRequestSchema = z
  .object({
    sessionId: sessionIdSchema,
    data: z.string().max(1_048_576),
  })
  .strict();
const resizeRequestSchema = z
  .object({
    sessionId: sessionIdSchema,
    cols: terminalDimensionSchema,
    rows: terminalDimensionSchema,
  })
  .strict();
const renameRequestSchema = z
  .object({
    sessionId: sessionIdSchema,
    name: z.string().max(128),
  })
  .strict();

async function withAuthorizedTerminalWorkspace<T>(
  sender: WebContents,
  taskSessionId: string,
  runtimeAuthority: RuntimeAuthority,
  action: (workspaceRoot: string) => T | Promise<T>
): Promise<T> {
  if (
    sender.isDestroyed() ||
    !windowRegistryService.isSessionAuthorized(sender.id, taskSessionId)
  ) {
    throw new Error('Renderer is not authorized for this session.');
  }
  const boundRoot = resolveSessionWorkspaceRoot(sender, taskSessionId);
  if (boundRoot) return action(boundRoot);
  if (runtimeAuthority === 'oriaCore') {
    const cwd = await resolveOriaCoreSessionCwd(sender, taskSessionId);
    if (!cwd) throw new Error('Session has no authorized Oria Core workspace root.');
    return action(cwd);
  }
  const lease = await getDefaultSessionWorkspaceAuthority().acquireStartupLease(taskSessionId);
  try {
    const workspaceRoot = lease.workspace.workspaceRoot;
    if (!workspaceRoot) {
      throw new Error('Session has no authorized workspace root.');
    }
    return await action(workspaceRoot);
  } finally {
    lease.release();
  }
}

export function registerTerminalIpc(options: { runtimeAuthority?: RuntimeAuthority } = {}): void {
  const runtimeAuthority = options.runtimeAuthority ?? 'legacy-dev';
  ipcMain.handle(
    'terminal:create',
    validateOrThrow(createRequestSchema, async (event, request) =>
      withAuthorizedTerminalWorkspace(
        event.sender,
        request.sessionId,
        runtimeAuthority,
        async (workspaceRoot) =>
          terminalService.createSession(
            {
              taskSessionId: request.sessionId,
              workspaceRoot,
              cwd: request.directory
                ? await resolveTerminalWorkspaceDirectory(workspaceRoot, request.directory)
                : workspaceRoot,
              ...(request.name !== undefined ? { name: request.name } : {}),
              ...(request.cols !== undefined ? { cols: request.cols } : {}),
              ...(request.rows !== undefined ? { rows: request.rows } : {}),
            },
            event.sender
          )
      )
    )
  );

  ipcMain.handle(
    'terminal:reconnect',
    validateOrThrow(reconnectRequestSchema, async (event, request) =>
      withAuthorizedTerminalWorkspace(
        event.sender,
        request.taskSessionId,
        runtimeAuthority,
        async (workspaceRoot) => ({
          sessions: await terminalService.attachTaskSessions(
            request.taskSessionId,
            workspaceRoot,
            event.sender
          ),
        })
      )
    )
  );

  ipcMain.handle(
    'terminal:write',
    validateOrThrow(writeRequestSchema, async (event, payload) =>
      terminalService.write(payload.sessionId, payload.data, event.sender)
    )
  );

  ipcMain.handle(
    'terminal:resize',
    validateOrThrow(resizeRequestSchema, async (event, payload) =>
      terminalService.resize(payload.sessionId, payload.cols, payload.rows, event.sender)
    )
  );

  ipcMain.handle(
    'terminal:kill',
    validateOrThrow(sessionIdSchema, async (event, sessionId) =>
      terminalService.kill(sessionId, event.sender)
    )
  );

  ipcMain.handle(
    'terminal:rename',
    validateOrThrow(renameRequestSchema, async (event, payload) =>
      terminalService.renameSession(payload.sessionId, payload.name, event.sender)
    )
  );

  ipcMain.handle(
    'terminal:cwd',
    validateOrThrow(sessionIdSchema, async (event, sessionId) =>
      terminalService.readSessionCwd(sessionId, event.sender)
    )
  );

  ipcMain.handle('terminal:readBuffer', async (event, request: unknown) => {
    const parsed = readBufferSchema.safeParse(request);
    if (!parsed.success) {
      return { ok: false, output: '', error: 'Invalid terminal buffer request.' };
    }
    return terminalService.readBuffer(parsed.data.sessionId, parsed.data.maxChars, event.sender);
  });
}
