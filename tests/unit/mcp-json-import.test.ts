import { describe, expect, it, vi } from 'vitest';
import {
  installMcpJsonEntries,
  parseMcpJsonImport,
} from '@/features/mcp-config/model/mcpJsonImport';

describe('MCP JSON import', () => {
  it('preserves mixed stdio, SSE, and streamable HTTP configurations', () => {
    const entries = parseMcpJsonImport({
      mcpServers: {
        filesystem: {
          command: 'npx',
          args: ['-y', '@modelcontextprotocol/server-filesystem', '/A folder'],
          env: { TOKEN: 'secret' },
        },
        events: {
          type: 'sse',
          url: 'https://events.example/sse',
          headers: { Authorization: 'Bearer sse' },
        },
        remote: {
          type: 'streamableHttp',
          url: 'https://remote.example/mcp',
          headers: { Authorization: 'Bearer http' },
        },
      },
    });

    expect(entries).toEqual([
      {
        name: 'filesystem',
        config: {
          type: 'stdio',
          command: 'npx',
          args: ['-y', '@modelcontextprotocol/server-filesystem', '/A folder'],
          env: { TOKEN: 'secret' },
        },
      },
      {
        name: 'events',
        config: {
          type: 'sse',
          url: 'https://events.example/sse',
          headers: { Authorization: 'Bearer sse' },
        },
      },
      {
        name: 'remote',
        config: {
          type: 'streamableHttp',
          url: 'https://remote.example/mcp',
          headers: { Authorization: 'Bearer http' },
        },
      },
    ]);
  });

  it('supports a named single-server config and rejects malformed entries', () => {
    expect(parseMcpJsonImport({ name: 'single', command: 'node', args: ['server.mjs'] })).toEqual([
      {
        name: 'single',
        config: { type: 'stdio', command: 'node', args: ['server.mjs'] },
      },
    ]);
    expect(() => parseMcpJsonImport({ mcpServers: { broken: { type: 'sse' } } })).toThrow(
      /broken.*URL/i
    );
    expect(() => parseMcpJsonImport({ mcpServers: {} })).toThrow(/no MCP servers/i);
  });

  it('rolls back earlier additions when a later install fails', async () => {
    const addServer = vi
      .fn()
      .mockResolvedValueOnce({ ok: true })
      .mockRejectedValueOnce(new Error('second failed'));
    const removeServer = vi.fn().mockResolvedValue({ ok: true });

    await expect(
      installMcpJsonEntries(
        [
          { name: 'first', config: { type: 'stdio', command: 'node' } },
          { name: 'second', config: { type: 'stdio', command: 'node' } },
        ],
        { addServer, removeServer }
      )
    ).rejects.toThrow(/second failed/i);

    expect(removeServer).toHaveBeenCalledWith('first');
  });

  it('reports both the install and rollback failures', async () => {
    const addServer = vi
      .fn()
      .mockResolvedValueOnce({ ok: true })
      .mockRejectedValueOnce(new Error('second failed'));
    const removeServer = vi.fn().mockRejectedValue(new Error('rollback failed'));

    const error = await installMcpJsonEntries(
      [
        { name: 'first', config: { type: 'stdio', command: 'node' } },
        { name: 'second', config: { type: 'stdio', command: 'node' } },
      ],
      { addServer, removeServer }
    ).catch((cause: unknown) => cause);

    expect(error).toBeInstanceOf(AggregateError);
    expect((error as AggregateError).errors).toEqual([
      expect.objectContaining({ message: 'second failed' }),
      expect.objectContaining({ message: 'rollback failed' }),
    ]);
  });
});
