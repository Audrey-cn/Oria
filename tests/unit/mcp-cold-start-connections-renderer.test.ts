import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * 冷启动契约（渲染端侧）：首屏拿到空快照先渲染空列表，随后被更高 revision
 * 的推送刷新；全程 error 状态保持为空，旧 revision 晚到不回退列表。
 */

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

describe('MCP 冷启动连接快照契约（渲染端侧）', () => {
  beforeEach(() => {
    hookHarness.effects = [];
    hookHarness.setters = [];
    vi.clearAllMocks();
  });

  it('先渲染空快照、随后被高 revision 推送刷新，全程无错误且旧 revision 不回退', async () => {
    let notify:
      ((snapshot: { revision: number; connections: McpConnection[] }) => void) | undefined;
    const mcp = {
      getConnections: vi.fn().mockResolvedValue({ revision: 0, connections: [] }),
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
    await Promise.resolve();
    await Promise.resolve();

    const [setConnections, setError, setAvailable] = hookHarness.setters as [
      ReturnType<typeof vi.fn>,
      ReturnType<typeof vi.fn>,
      ReturnType<typeof vi.fn>,
    ];

    // 首屏空快照：列表为空（先为空）。
    expect(setConnections).toHaveBeenLastCalledWith([]);

    // host 就绪后的推送：列表刷新（随后刷新）。
    const ready = [connectedCua()];
    notify?.({ revision: 1, connections: ready });
    expect(setConnections).toHaveBeenLastCalledWith(ready);

    // 旧 revision 晚到：不回退列表。
    const callsBeforeStale = setConnections.mock.calls.length;
    notify?.({ revision: 0, connections: [] });
    expect(setConnections.mock.calls.length).toBe(callsBeforeStale);
    expect(setConnections).toHaveBeenLastCalledWith(ready);

    // 全程 error 状态为空、MCP bridge 可用。
    expect(setError.mock.calls.length).toBeGreaterThan(0);
    for (const call of setError.mock.calls) expect(call[0]).toBe('');
    for (const call of setAvailable.mock.calls) expect(call[0]).toBe(true);
  });
});
