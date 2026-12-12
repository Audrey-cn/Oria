import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('react', () => ({
  useCallback: <T>(callback: T) => callback,
  useEffect: () => undefined,
  useRef: <T>(initialValue: T) => ({ current: initialValue }),
  useState: <T>(initialValue: T) => [initialValue, vi.fn()] as const,
}));

import {
  type McpConnection,
  useMcpConnections,
} from '@/features/mcp-config/model/useMcpConnections';

function connection(disabled: boolean, status: McpConnection['status']): McpConnection {
  return {
    status,
    server: {
      name: 'server-a',
      status,
      disabled,
      config: { type: 'stdio', command: 'node', disabled },
    },
  };
}

describe('MCP enabled-state lifecycle', () => {
  const toggleServerDisabled = vi.fn().mockResolvedValue({ ok: true });
  const restartServer = vi.fn().mockResolvedValue({ ok: true });

  beforeEach(() => {
    vi.clearAllMocks();
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: {
        electronAPI: {
          mcp: {
            getConnections: vi.fn().mockResolvedValue([]),
            toggleServerDisabled,
            restartServer,
          },
        },
      },
    });
  });

  it('disables an enabled server even when its connection is in error', async () => {
    const hook = useMcpConnections('Desktop only');

    await hook.toggleConnection(connection(false, 'error'));

    expect(toggleServerDisabled).toHaveBeenCalledWith('server-a', true);
    expect(restartServer).not.toHaveBeenCalled();
  });

  it('enables a disabled server independently of its disconnected status', async () => {
    const hook = useMcpConnections('Desktop only');

    await hook.toggleConnection(connection(true, 'disconnected'));

    expect(toggleServerDisabled).toHaveBeenCalledWith('server-a', false);
    expect(restartServer).not.toHaveBeenCalled();
  });
});
