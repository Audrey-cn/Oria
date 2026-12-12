import type { IpcRenderer } from 'electron';
import { describe, expect, it, vi } from 'vitest';

import { createMcpApi } from '../../electron/preload-api/mcp';

function createIpcRenderer(result: unknown) {
  return {
    invoke: vi.fn().mockResolvedValue(result),
    on: vi.fn(),
    removeListener: vi.fn(),
  } as unknown as IpcRenderer;
}

describe('MCP preload error contract', () => {
  it.each([
    ['addServer', (api: ReturnType<typeof createMcpApi>) => api.addServer('server-a', {})],
    [
      'updateServer',
      (api: ReturnType<typeof createMcpApi>) => api.updateServer('server-a', {}, 'server-b'),
    ],
    ['removeServer', (api: ReturnType<typeof createMcpApi>) => api.removeServer('server-a')],
    ['restartServer', (api: ReturnType<typeof createMcpApi>) => api.restartServer('server-a')],
    [
      'toggleServerDisabled',
      (api: ReturnType<typeof createMcpApi>) => api.toggleServerDisabled('server-a', true),
    ],
    [
      'toggleToolAutoApprove',
      (api: ReturnType<typeof createMcpApi>) =>
        api.toggleToolAutoApprove('server-a', ['tool-a'], true),
    ],
    ['discoverTools', (api: ReturnType<typeof createMcpApi>) => api.discoverTools('server-a')],
    ['initiateOAuth', (api: ReturnType<typeof createMcpApi>) => api.initiateOAuth('server-a')],
    ['cancelOAuth', (api: ReturnType<typeof createMcpApi>) => api.cancelOAuth('server-a')],
    ['clearOAuth', (api: ReturnType<typeof createMcpApi>) => api.clearOAuth('server-a')],
    ['importFromClaudeCode', (api: ReturnType<typeof createMcpApi>) => api.importFromClaudeCode()],
    [
      'discoverAgentCapabilities',
      (api: ReturnType<typeof createMcpApi>) => api.discoverAgentCapabilities(),
    ],
    ['importFromAgent', (api: ReturnType<typeof createMcpApi>) => api.importFromAgent('codex')],
  ])('%s rejects an IPC ok:false envelope as a readable Error', async (_name, invoke) => {
    const api = createMcpApi(
      createIpcRenderer({ ok: false, error: 'MCP operation was rejected.' })
    );

    await expect(invoke(api)).rejects.toThrow('MCP operation was rejected.');
  });

  it('uses a stable fallback when IPC omits a readable error message', async () => {
    const api = createMcpApi(createIpcRenderer({ ok: false, error: { code: 'E_MCP' } }));

    await expect(api.removeServer('server-a')).rejects.toThrow('MCP operation failed.');
  });

  it('preserves successful response values', async () => {
    const response = { ok: true, id: 'server-a' };
    const ipcRenderer = createIpcRenderer(response);
    const api = createMcpApi(ipcRenderer);

    await expect(api.addServer('server-a', {})).resolves.toBe(response);
    expect(ipcRenderer.invoke).toHaveBeenCalledWith('mcp:add-server', 'server-a', {});
  });
});
