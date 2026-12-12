import { beforeEach, describe, expect, it, vi } from 'vitest';

const hookHarness = vi.hoisted(() => ({
  effects: [] as Array<() => void | (() => void)>,
  setters: [] as ReturnType<typeof vi.fn>[],
}));

vi.mock('react', () => ({
  useCallback: <T>(callback: T) => callback,
  useEffect: (effect: () => void | (() => void)) => {
    hookHarness.effects.push(effect);
  },
  useRef: <T>(initialValue: T) => ({ current: initialValue }),
  useState: <T>(initialValue: T) => {
    const setter = vi.fn();
    hookHarness.setters.push(setter);
    return [initialValue, setter] as const;
  },
}));

import { createMcpApi } from '../../electron/preload-api/mcp';
import {
  useMcpConnections,
  type McpConnection,
} from '@/features/mcp-config/model/useMcpConnections';

function connectedCua(): McpConnection {
  return {
    status: 'connected',
    server: {
      name: 'cua-driver',
      status: 'connected',
      config: { type: 'stdio', command: 'cua-driver', args: ['mcp'] },
      tools: [{ name: 'get_window_state' }],
    },
  };
}

describe('MCP live status renderer contract', () => {
  beforeEach(() => {
    hookHarness.effects = [];
    hookHarness.setters = [];
    vi.clearAllMocks();
  });

  it('preload forwards revisioned connection snapshots and removes the exact listener', () => {
    const listeners = new Map<string, (event: unknown, data: unknown) => void>();
    const removeListener = vi.fn();
    const ipcRenderer = {
      invoke: vi.fn(),
      on: vi.fn((channel: string, listener: (event: unknown, data: unknown) => void) => {
        listeners.set(channel, listener);
      }),
      removeListener,
    };
    const api = createMcpApi(ipcRenderer as never);
    const callback = vi.fn();
    const unsubscribe = api.onConnectionsChanged(callback);
    const snapshot = { revision: 7, connections: [connectedCua()] };

    listeners.get('mcp:connections-changed')?.({}, snapshot);
    expect(callback).toHaveBeenCalledWith(snapshot);

    unsubscribe();
    expect(removeListener).toHaveBeenCalledWith(
      'mcp:connections-changed',
      listeners.get('mcp:connections-changed')
    );
  });

  it('updates the shared MCP hook immediately from status events and disposes the subscription', () => {
    let notify:
      ((snapshot: { revision: number; connections: McpConnection[] }) => void) | undefined;
    const dispose = vi.fn();
    const mcp = {
      getConnections: vi.fn().mockResolvedValue({ revision: 0, connections: [] }),
      onConnectionsChanged: vi.fn(
        (callback: (snapshot: { revision: number; connections: McpConnection[] }) => void) => {
          notify = callback;
          return dispose;
        }
      ),
    };
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: { electronAPI: { mcp } },
    });

    const refreshRuntimeHealth = vi.fn().mockResolvedValue(undefined);
    useMcpConnections('Desktop only', refreshRuntimeHealth);
    const cleanups = hookHarness.effects.map((effect) => effect()).filter(Boolean) as Array<
      () => void
    >;
    const snapshot = { revision: 1, connections: [connectedCua()] };
    notify?.(snapshot);

    expect(hookHarness.setters[0]).toHaveBeenLastCalledWith(snapshot.connections);
    expect(hookHarness.setters[1]).toHaveBeenLastCalledWith('');
    expect(hookHarness.setters[2]).toHaveBeenLastCalledWith(true);
    expect(refreshRuntimeHealth).toHaveBeenCalledTimes(1);

    cleanups.forEach((cleanup) => cleanup());
    expect(dispose).toHaveBeenCalledTimes(1);
  });

  it('ignores an older refresh result that resolves after a newer live event', async () => {
    let resolveRefresh:
      ((snapshot: { revision: number; connections: McpConnection[] }) => void) | undefined;
    let notify:
      ((snapshot: { revision: number; connections: McpConnection[] }) => void) | undefined;
    const getConnections = vi.fn(
      () =>
        new Promise<{ revision: number; connections: McpConnection[] }>((resolve) => {
          resolveRefresh = resolve;
        })
    );
    const mcp = {
      getConnections,
      onConnectionsChanged: vi.fn(
        (callback: (snapshot: { revision: number; connections: McpConnection[] }) => void) => {
          notify = callback;
          return () => undefined;
        }
      ),
    };
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: { electronAPI: { mcp } },
    });

    useMcpConnections('Desktop only');
    hookHarness.effects.forEach((effect) => effect());
    const currentConnections = [connectedCua()];
    notify?.({ revision: 2, connections: currentConnections });
    resolveRefresh?.({ revision: 1, connections: [] });
    await Promise.resolve();
    await Promise.resolve();

    expect(hookHarness.setters[0]).toHaveBeenLastCalledWith(currentConnections);
  });

  it('ignores an older refresh failure after a newer live event', async () => {
    let rejectRefresh: ((error: Error) => void) | undefined;
    let notify:
      ((snapshot: { revision: number; connections: McpConnection[] }) => void) | undefined;
    const mcp = {
      getConnections: vi.fn(
        () =>
          new Promise<{ revision: number; connections: McpConnection[] }>((_resolve, reject) => {
            rejectRefresh = reject;
          })
      ),
      onConnectionsChanged: vi.fn(
        (callback: (snapshot: { revision: number; connections: McpConnection[] }) => void) => {
          notify = callback;
          return () => undefined;
        }
      ),
    };
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: { electronAPI: { mcp } },
    });

    useMcpConnections('Desktop only');
    hookHarness.effects.forEach((effect) => effect());
    const currentConnections = [connectedCua()];
    notify?.({ revision: 2, connections: currentConnections });
    rejectRefresh?.(new Error('stale request failed'));
    await Promise.resolve();
    await Promise.resolve();

    expect(hookHarness.setters[0]).toHaveBeenLastCalledWith(currentConnections);
    expect(hookHarness.setters[1]).toHaveBeenLastCalledWith('');
  });
});
