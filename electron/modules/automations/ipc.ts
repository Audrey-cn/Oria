import { BrowserWindow, ipcMain } from 'electron';
import { z } from 'zod';
import { automationService, checkAutomationHealth } from './service';
import { readAutomationMemory, writeAutomationMemory } from './memory';
import { windowRegistryService } from '../window-registry';
import type { SessionWorkspaceAuthority } from '../workspace-authority/service';
import { getDefaultSessionWorkspaceAuthority } from '../workspace-authority/default';

type AutomationIpcFailureCode =
  'automation_access_denied' | 'automation_invalid_request' | 'automation_operation_failed';

type AutomationIpcEvent = {
  sender?: { id?: number; isDestroyed?: () => boolean };
};

const idSchema = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/);
const boundedText = (max: number) => z.string().max(max);
const triggerSchema = z.discriminatedUnion('kind', [
  z
    .object({
      kind: z.literal('inbox-status'),
      status: z.enum(['todo', 'in-progress', 'needs-review', 'done']),
      itemTypes: z.array(z.string().trim().min(1).max(128)).max(64).optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal('file-change'),
      path: z.string().trim().min(1).max(4_096),
      events: z
        .array(z.enum(['add', 'change', 'unlink']))
        .max(3)
        .optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal('session-end'),
      sessionId: idSchema.optional(),
    })
    .strict(),
]);

const automationFields = {
  name: z.string().trim().min(1).max(200),
  description: boundedText(4_000).optional(),
  command: z.string().trim().min(1).max(10_000),
  agentPrompt: boundedText(20_000).optional(),
  modelProvider: z.string().trim().min(1).max(128).optional(),
  modelName: z.string().trim().min(1).max(256).optional(),
  modelIntelligence: z.enum(['standard', 'high']).optional(),
  modelSpeed: z.enum(['standard', 'fast']).optional(),
  modelThinkingMode: z.enum(['auto', 'on']).optional(),
  enabled: z.boolean().optional(),
  schedule: z.enum(['manual', 'interval', 'cron', 'rrule']).optional(),
  intervalMinutes: z
    .number()
    .int()
    .positive()
    .max(60 * 24 * 30)
    .optional(),
  cronExpression: z.string().trim().min(1).max(512).optional(),
  rrule: z.string().trim().min(1).max(2_048).optional(),
  heartbeat: z
    .number()
    .int()
    .positive()
    .max(60 * 60 * 24 * 30)
    .optional(),
  triggers: z.array(triggerSchema).max(64).optional(),
  recoveryPolicy: z.enum(['needs-review', 'retry-safe']).optional(),
} as const;

const addSchema = z.object(automationFields).strict();
const updateSchema = z
  .object({
    id: idSchema,
    name: automationFields.name.optional(),
    description: automationFields.description,
    command: automationFields.command.optional(),
    agentPrompt: automationFields.agentPrompt,
    modelProvider: automationFields.modelProvider,
    modelName: automationFields.modelName,
    modelIntelligence: automationFields.modelIntelligence,
    modelSpeed: automationFields.modelSpeed,
    modelThinkingMode: automationFields.modelThinkingMode,
    enabled: automationFields.enabled,
    schedule: automationFields.schedule,
    intervalMinutes: automationFields.intervalMinutes,
    cronExpression: automationFields.cronExpression,
    rrule: automationFields.rrule,
    heartbeat: automationFields.heartbeat,
    triggers: automationFields.triggers,
    recoveryPolicy: automationFields.recoveryPolicy,
  })
  .strict();
const setEnabledSchema = z.object({ id: idSchema, enabled: z.boolean() }).strict();
const manualRunSchema = z.object({ id: idSchema, sessionId: idSchema }).strict();
const unattendedPreviewSchema = z
  .object({
    automationId: idSchema,
    sessionId: idSchema,
    capability: z.enum(['shell', 'agent-prompt']),
    expiresAt: z.string().datetime(),
  })
  .strict();
const unattendedGrantSchema = z
  .object({ previewId: idSchema, expiresAt: z.string().datetime() })
  .strict();
const unattendedGrantListSchema = z
  .object({ sessionId: idSchema, automationId: idSchema.optional() })
  .strict();
const unattendedGrantRevokeSchema = z.object({ sessionId: idSchema, grantId: idSchema }).strict();
const writeMemorySchema = z.object({ id: idSchema, content: z.string().max(1024 * 1024) }).strict();

function failure(code: AutomationIpcFailureCode, error: string) {
  return { ok: false as const, code, error };
}

function mainWindowAuthorized(event: AutomationIpcEvent | null | undefined): boolean {
  const sender = event?.sender;
  return (
    sender?.isDestroyed?.() !== true &&
    typeof sender?.id === 'number' &&
    windowRegistryService.getByWebContentsId(sender.id)?.type === 'main'
  );
}

function invalidRequest() {
  return failure('automation_invalid_request', 'Invalid automation request.');
}

function operationFailure(error: unknown) {
  return failure(
    'automation_operation_failed',
    error instanceof Error ? error.message : String(error)
  );
}

function notifyWindows(): void {
  void automationService.list().then((data) => {
    for (const win of BrowserWindow.getAllWindows()) {
      if (windowRegistryService.getByWebContentsId(win.webContents.id)?.type !== 'main') continue;
      win.webContents.send('automations:updated', data);
    }
  });
}

export function registerAutomationsIpc(
  options: { workspaceAuthority?: Pick<SessionWorkspaceAuthority, 'resolve'> } = {}
): void {
  const workspaceAuthority = options.workspaceAuthority ?? getDefaultSessionWorkspaceAuthority();
  const requireMain = (event: AutomationIpcEvent) =>
    mainWindowAuthorized(event)
      ? undefined
      : failure('automation_access_denied', 'Main window access required.');

  ipcMain.handle('automations:list', async (event) => {
    const denied = requireMain(event);
    if (denied) return denied;
    try {
      return automationService.list();
    } catch (error) {
      return operationFailure(error);
    }
  });

  ipcMain.handle('automations:add', async (event, request: unknown) => {
    const denied = requireMain(event);
    if (denied) return denied;
    const parsed = addSchema.safeParse(request);
    if (!parsed.success) return invalidRequest();
    try {
      const result = await automationService.add(parsed.data);
      notifyWindows();
      return result;
    } catch (error) {
      return operationFailure(error);
    }
  });

  ipcMain.handle('automations:update', async (event, request: unknown) => {
    const denied = requireMain(event);
    if (denied) return denied;
    const parsed = updateSchema.safeParse(request);
    if (!parsed.success) return invalidRequest();
    try {
      const result = await automationService.update(parsed.data);
      notifyWindows();
      return result;
    } catch (error) {
      return operationFailure(error);
    }
  });

  ipcMain.handle('automations:remove', async (event, id: unknown) => {
    const denied = requireMain(event);
    if (denied) return denied;
    const parsed = idSchema.safeParse(id);
    if (!parsed.success) return invalidRequest();
    try {
      await automationService.remove(parsed.data);
      notifyWindows();
      return { ok: true };
    } catch (error) {
      return operationFailure(error);
    }
  });

  ipcMain.handle('automations:set-enabled', async (event, request: unknown) => {
    const denied = requireMain(event);
    if (denied) return denied;
    const parsed = setEnabledSchema.safeParse(request);
    if (!parsed.success) return invalidRequest();
    try {
      const result = await automationService.setEnabled(parsed.data.id, parsed.data.enabled);
      notifyWindows();
      return result;
    } catch (error) {
      return operationFailure(error);
    }
  });

  ipcMain.handle('automations:run', async (event, request: unknown) => {
    const denied = requireMain(event);
    if (denied) return denied;
    const parsed = manualRunSchema.safeParse(request);
    if (!parsed.success) return invalidRequest();
    if (!windowRegistryService.isSessionAuthorized(event.sender?.id ?? -1, parsed.data.sessionId)) {
      return failure('automation_access_denied', 'Unauthorized session access.');
    }
    try {
      const workspace = await workspaceAuthority.resolve(parsed.data.sessionId);
      if (!workspace.workspaceRoot) {
        return failure(
          'automation_access_denied',
          'Automation execution requires a project workspace.'
        );
      }
      const result = await automationService.run(parsed.data.id, 'manual', {
        sessionId: parsed.data.sessionId,
        workspaceRoot: workspace.workspaceRoot,
      });
      notifyWindows();
      return result;
    } catch (error) {
      return operationFailure(error);
    }
  });

  ipcMain.handle('automations:list-unattended-grants', async (event, request: unknown) => {
    const denied = requireMain(event);
    if (denied) return denied;
    const parsed = unattendedGrantListSchema.safeParse(request);
    if (!parsed.success) return invalidRequest();
    if (!windowRegistryService.isSessionAuthorized(event.sender?.id ?? -1, parsed.data.sessionId)) {
      return failure('automation_access_denied', 'Unauthorized session access.');
    }
    try {
      const workspace = await workspaceAuthority.resolve(parsed.data.sessionId);
      if (!workspace.projectId || !workspace.workspaceRoot) {
        return failure(
          'automation_access_denied',
          'Unattended grants require a project workspace.'
        );
      }
      return automationService.listUnattendedGrants({
        projectId: workspace.projectId,
        workspaceRoot: workspace.workspaceRoot,
        ...(parsed.data.automationId ? { automationId: parsed.data.automationId } : {}),
      });
    } catch (error) {
      return operationFailure(error);
    }
  });

  ipcMain.handle('automations:preview-unattended', async (event, request: unknown) => {
    const denied = requireMain(event);
    if (denied) return denied;
    const parsed = unattendedPreviewSchema.safeParse(request);
    if (!parsed.success) return invalidRequest();
    if (!windowRegistryService.isSessionAuthorized(event.sender?.id ?? -1, parsed.data.sessionId)) {
      return failure('automation_access_denied', 'Unauthorized session access.');
    }
    try {
      return await automationService.previewUnattended(parsed.data);
    } catch (error) {
      return operationFailure(error);
    }
  });

  ipcMain.handle('automations:grant-unattended', async (event, request: unknown) => {
    const denied = requireMain(event);
    if (denied) return denied;
    const parsed = unattendedGrantSchema.safeParse(request);
    if (!parsed.success) return invalidRequest();
    const sessionId = automationService.getUnattendedPreviewSessionId(parsed.data.previewId);
    if (
      !sessionId ||
      !windowRegistryService.isSessionAuthorized(event.sender?.id ?? -1, sessionId)
    ) {
      return failure('automation_access_denied', 'Unauthorized session access.');
    }
    try {
      const result = await automationService.grantUnattended(parsed.data);
      notifyWindows();
      return result;
    } catch (error) {
      return operationFailure(error);
    }
  });

  ipcMain.handle('automations:revoke-unattended', async (event, request: unknown) => {
    const denied = requireMain(event);
    if (denied) return denied;
    const parsed = unattendedGrantRevokeSchema.safeParse(request);
    if (!parsed.success) return invalidRequest();
    if (!windowRegistryService.isSessionAuthorized(event.sender?.id ?? -1, parsed.data.sessionId)) {
      return failure('automation_access_denied', 'Unauthorized session access.');
    }
    try {
      const workspace = await workspaceAuthority.resolve(parsed.data.sessionId);
      if (!workspace.projectId || !workspace.workspaceRoot) {
        return failure(
          'automation_access_denied',
          'Unattended grants require a project workspace.'
        );
      }
      const result = await automationService.revokeUnattended(parsed.data.grantId, {
        projectId: workspace.projectId,
        workspaceRoot: workspace.workspaceRoot,
      });
      notifyWindows();
      return result;
    } catch (error) {
      return operationFailure(error);
    }
  });

  ipcMain.handle('automations:read-memory', async (event, id: unknown) => {
    const denied = requireMain(event);
    if (denied) return denied;
    const parsed = idSchema.safeParse(id);
    if (!parsed.success) return invalidRequest();
    try {
      return readAutomationMemory(parsed.data);
    } catch (error) {
      return operationFailure(error);
    }
  });

  ipcMain.handle('automations:write-memory', async (event, request: unknown) => {
    const denied = requireMain(event);
    if (denied) return denied;
    const parsed = writeMemorySchema.safeParse(request);
    if (!parsed.success) return invalidRequest();
    try {
      writeAutomationMemory(parsed.data.id, parsed.data.content);
      return { ok: true };
    } catch (error) {
      return operationFailure(error);
    }
  });

  ipcMain.handle('automations:check-health', async (event, id: unknown) => {
    const denied = requireMain(event);
    if (denied) return denied;
    const parsed = idSchema.safeParse(id);
    if (!parsed.success) return invalidRequest();
    try {
      return checkAutomationHealth(parsed.data);
    } catch (error) {
      return operationFailure(error);
    }
  });
}

export { notifyWindows };
