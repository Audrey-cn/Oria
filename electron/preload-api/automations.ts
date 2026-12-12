import type { IpcRenderer } from 'electron';
import type {
  AddAutomationRequest,
  AutomationItem,
  AutomationRegistry,
  AutomationUnattendedAuthorizationPreview,
  AutomationUnattendedGrant,
  GrantAutomationUnattendedRequest,
  UpdateAutomationRequest,
} from '../modules/automations/types';

import { ch } from '../shared/ipc-channels'; // T-6: bare-literal guard
export type AutomationCreateRequest = AddAutomationRequest;
export type AutomationUpdateRequest = UpdateAutomationRequest;

interface AutomationInvocationFailure {
  ok: false;
  error?: string;
}

export function unwrapAutomationInvocation<T>(result: T | AutomationInvocationFailure): T {
  if (
    result &&
    typeof result === 'object' &&
    'ok' in result &&
    (result as AutomationInvocationFailure).ok === false
  ) {
    throw new Error((result as AutomationInvocationFailure).error || 'Automation action failed.');
  }
  return result as T;
}

async function unwrapAutomationPromise<T>(promise: Promise<unknown>): Promise<T> {
  const result = (await promise) as T | AutomationInvocationFailure;
  return unwrapAutomationInvocation(result);
}

export function createAutomationsApi(ipcRenderer: IpcRenderer) {
  return {
    list: () =>
      unwrapAutomationPromise<AutomationRegistry>(ipcRenderer.invoke(ch('automations:list'))),
    add: (request: AutomationCreateRequest) =>
      unwrapAutomationPromise<AutomationItem>(ipcRenderer.invoke(ch('automations:add'), request)),
    update: (request: AutomationUpdateRequest) =>
      unwrapAutomationPromise<AutomationItem>(
        ipcRenderer.invoke(ch('automations:update'), request)
      ),
    setEnabled: (id: string, enabled: boolean) =>
      unwrapAutomationPromise<AutomationItem>(
        ipcRenderer.invoke(ch('automations:set-enabled'), { id, enabled })
      ),
    remove: (id: string) =>
      unwrapAutomationPromise<{ ok: true }>(ipcRenderer.invoke(ch('automations:remove'), id)),
    runNow: (id: string, sessionId: string) =>
      unwrapAutomationPromise<AutomationItem>(
        ipcRenderer.invoke(ch('automations:run'), { id, sessionId })
      ),
    listUnattendedGrants: (sessionId: string, automationId?: string) =>
      unwrapAutomationPromise<AutomationUnattendedGrant[]>(
        ipcRenderer.invoke(ch('automations:list-unattended-grants'), {
          sessionId,
          ...(automationId ? { automationId } : {}),
        })
      ),
    previewUnattended: (request: {
      automationId: string;
      sessionId: string;
      capability: 'shell' | 'agent-prompt';
      expiresAt: string;
    }) =>
      unwrapAutomationPromise<AutomationUnattendedAuthorizationPreview>(
        ipcRenderer.invoke(ch('automations:preview-unattended'), request)
      ),
    grantUnattended: (request: GrantAutomationUnattendedRequest) =>
      unwrapAutomationPromise<AutomationUnattendedGrant>(
        ipcRenderer.invoke(ch('automations:grant-unattended'), request)
      ),
    revokeUnattended: (grantId: string, sessionId: string) =>
      unwrapAutomationPromise<AutomationUnattendedGrant>(
        ipcRenderer.invoke(ch('automations:revoke-unattended'), { grantId, sessionId })
      ),
    readMemory: (id: string) =>
      unwrapAutomationPromise<string>(ipcRenderer.invoke(ch('automations:read-memory'), id)),
    writeMemory: (id: string, content: string) =>
      unwrapAutomationPromise<{ ok: true }>(
        ipcRenderer.invoke(ch('automations:write-memory'), { id, content })
      ),
    checkHealth: (id: string) =>
      unwrapAutomationPromise<'healthy' | 'stale' | 'dead'>(
        ipcRenderer.invoke(ch('automations:check-health'), id)
      ),
    onUpdated: (callback: (data: AutomationRegistry) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, data: AutomationRegistry) =>
        callback(data);
      ipcRenderer.on('automations:updated', handler);
      return () => ipcRenderer.removeListener('automations:updated', handler);
    },
  };
}
