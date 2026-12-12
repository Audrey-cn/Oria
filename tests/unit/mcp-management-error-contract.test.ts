import type { IpcRenderer } from 'electron';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const hookHarness = vi.hoisted(() => ({
  setters: [] as ReturnType<typeof vi.fn>[],
}));

vi.mock('react', () => ({
  useCallback: <T>(callback: T) => callback,
  useEffect: () => undefined,
  useRef: <T>(initialValue: T) => ({ current: initialValue }),
  useState: <T>(initialValue: T) => {
    const setter = vi.fn();
    hookHarness.setters.push(setter);
    return [initialValue, setter] as const;
  },
}));

import { createMcpApi } from '../../electron/preload-api/mcp';
import { useMcpConnections } from '../../src/features/mcp-config/model/useMcpConnections';

describe('MCP management error contract', () => {
  beforeEach(() => {
    hookHarness.setters = [];
    vi.clearAllMocks();
  });

  it('does not report an ok:false add-server response as a successful save', async () => {
    const ipcRenderer = {
      invoke: vi.fn().mockResolvedValue({ ok: false, error: 'Invalid MCP server config.' }),
      on: vi.fn(),
      removeListener: vi.fn(),
    } as unknown as IpcRenderer;
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: { electronAPI: { mcp: createMcpApi(ipcRenderer) } },
    });
    const hook = useMcpConnections('Desktop API unavailable');

    await expect(
      hook.saveServer(null, 'server-a', { type: 'stdio', command: 'node' })
    ).resolves.toBe(false);
    expect(hookHarness.setters[1]).toHaveBeenLastCalledWith('Invalid MCP server config.');
    expect(ipcRenderer.invoke).toHaveBeenCalledTimes(1);
  });
});
