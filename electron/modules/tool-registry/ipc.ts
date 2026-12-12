import { ipcMain } from 'electron';
import { z } from 'zod';
import { toolRegistryService } from './service';
import { approvalPayloadFor } from './approval-payload';
import { windowRegistryService } from '../window-registry';

const runModeSchema = z.enum(['strict', 'standard', 'free', 'full-auto']);
const permissionGrantIdSchema = z.string().trim().min(1).max(256);

const approvalResolutionSchema = z
  .object({
    toolCallId: z.string().trim().min(1),
    action: z.enum(['allow-once', 'allow-session', 'allow-always', 'deny-continue', 'deny-stop']),
  })
  .strict();

function isMainWindow(
  event: { sender?: { id?: number; isDestroyed?: () => boolean } } | null | undefined
): boolean {
  const sender = event?.sender;
  return (
    sender?.isDestroyed?.() !== true &&
    typeof sender?.id === 'number' &&
    windowRegistryService.getByWebContentsId(sender.id)?.type === 'main'
  );
}

function isSessionAuthorized(
  event: { sender?: { id?: number; isDestroyed?: () => boolean } } | null | undefined,
  sessionId: string
): boolean {
  const sender = event?.sender;
  return (
    sender?.isDestroyed?.() !== true &&
    windowRegistryService.isSessionAuthorized(sender?.id ?? -1, sessionId)
  );
}

export function registerToolRegistryIpc(): void {
  ipcMain.handle('tool:approve', async (event, payload: unknown) => {
    try {
      const parsed = approvalResolutionSchema.safeParse(payload);
      if (!parsed.success) throw new Error('Invalid approval decision.');
      const { toolCallId, action } = parsed.data;
      const call = toolRegistryService.getCall(toolCallId);
      if (!call) throw new Error('Approval request not found.');
      if (!isSessionAuthorized(event, call.sessionId)) {
        throw new Error('Unauthorized session access.');
      }
      if (call.status !== 'pending') throw new Error('Approval request is not pending.');
      const resolution = await toolRegistryService.resolveApproval(toolCallId, action);
      if (resolution?.outcome === 'resolution-failed') {
        return { ok: false, error: resolution.error };
      }
      if (resolution?.outcome === 'owner-run-mismatch') {
        return { ok: false, error: resolution.error };
      }
      if (resolution?.outcome === 'not-head') {
        return { ok: false, error: 'Approval request is not the owner queue head.' };
      }
      if (resolution?.outcome === 'resolution-in-progress') {
        return { ok: false, error: 'Approval request resolution is already in progress.' };
      }
      return { resolved: true };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  });

  ipcMain.handle('tool:get-pending', async (event) => {
    try {
      // Pull counterpart of `tool:request-approval`: the same approval payloads,
      // so the same shared-session URL rule applies to non-main requesters.
      const recipient = isMainWindow(event) ? 'main' : 'thread';
      return toolRegistryService
        .getPendingCalls()
        .filter((call) => isSessionAuthorized(event, call.sessionId))
        .map((call) => approvalPayloadFor(recipient, call));
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  });

  ipcMain.handle('tool:set-run-mode', async (event, mode: unknown) => {
    try {
      if (!isMainWindow(event)) {
        return { ok: false, error: 'Main window access required.' };
      }
      const parsed = runModeSchema.safeParse(mode);
      if (!parsed.success) return { ok: false, error: 'Invalid run mode.' };
      return await toolRegistryService.setRunMode(parsed.data);
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  });

  ipcMain.handle('tool:get-run-mode', async (event) => {
    try {
      if (!isMainWindow(event)) {
        return { ok: false, error: 'Main window access required.' };
      }
      return toolRegistryService.getRunMode();
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  });

  ipcMain.handle('tool:list-permission-grants', async (event) => {
    try {
      if (!isMainWindow(event)) {
        return { ok: false, error: 'Main window access required.' };
      }
      return await toolRegistryService.listPermissionGrants();
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  });

  ipcMain.handle('tool:revoke-permission-grant', async (event, id: unknown) => {
    try {
      if (!isMainWindow(event)) {
        return { ok: false, error: 'Main window access required.' };
      }
      const parsed = permissionGrantIdSchema.safeParse(id);
      if (!parsed.success) return { ok: false, error: 'Invalid permission grant id.' };
      const revoked = await toolRegistryService.revokePermissionGrant(parsed.data);
      return revoked ?? { ok: false, error: 'Permission grant not found.' };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  });

  ipcMain.handle('tool:get-capabilities', async () => {
    try {
      return await toolRegistryService.getVisibleCapabilities();
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  });

  ipcMain.handle('tool:get-plugin-execution-audit', async (_event, limit?: number) => {
    try {
      return await toolRegistryService.getPluginExecutionAuditHistory(limit);
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  });

  ipcMain.handle(
    'tool:classify-risk',
    async (_event, payload: { toolName: string; input: unknown }) => {
      try {
        return toolRegistryService.classifyRisk(payload.toolName, payload.input);
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
      }
    }
  );

  ipcMain.handle(
    'tool:execute-plugin',
    async (
      event,
      payload: { pluginId: string; toolName: string; input: Record<string, unknown> }
    ) => {
      if (!isMainWindow(event)) return { ok: false, error: 'Main window access required.' };
      try {
        return toolRegistryService.executePluginTool(
          payload.pluginId,
          payload.toolName,
          payload.input
        );
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
      }
    }
  );

  ipcMain.handle('tool:get-capabilities-registry', async () => {
    try {
      const registry = toolRegistryService.getCapabilitiesRegistry();
      const descriptors = await registry.list();
      return descriptors;
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  });

  ipcMain.handle(
    'tool:get-capability-handle',
    async (event, payload: { name: string; action: 'get' | 'set'; value?: unknown }) => {
      if (payload?.action === 'set' && !isMainWindow(event)) {
        return { ok: false, error: 'Main window access required.' };
      }
      try {
        const handle = toolRegistryService.getCapabilityHandle(payload.name);
        if (!handle) {
          throw new Error(
            `Capability "${payload.name}" is not available. Please ensure the required browser or tool capability is properly initialized.`
          );
        }
        if (payload.action === 'get') {
          return handle.get();
        }
        await handle.set(payload.value);
        return { success: true };
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
      }
    }
  );
}
