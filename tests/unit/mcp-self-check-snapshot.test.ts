import { beforeEach, describe, expect, it, vi } from 'vitest';
import { checkMcpHealth } from '../../src/features/self-check/model/checks/mcp';

describe('MCP self-check revisioned snapshot', () => {
  beforeEach(() => {
    vi.stubGlobal('performance', { now: () => 0 });
  });

  it('checks the connections inside a revisioned snapshot', async () => {
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: {
        electronAPI: {
          mcp: {
            getConnections: async () => ({
              revision: 3,
              connections: [
                {
                  status: 'connected',
                  server: {
                    name: 'cua-driver',
                    status: 'connected',
                    disabled: false,
                  },
                },
              ],
            }),
          },
        },
      },
    });

    const result = await checkMcpHealth();

    expect(result.status).toBe('pass');
    expect(result.detail).toContain('1/1 enabled server(s) connected');
  });
});
