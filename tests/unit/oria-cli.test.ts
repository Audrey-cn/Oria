import { Readable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import {
  handleOriaMcpRequest,
  runOriaCli,
  type OriaCliDeps,
} from '../../electron/modules/daemon-sync/oria-cli';
import type { DaemonCatchUp } from '../../electron/modules/daemon-sync/event-log';

function fixture() {
  let enabled = false;
  const output: string[] = [];
  const errors: string[] = [];
  const calls: unknown[] = [];
  const events: DaemonCatchUp['events'] = ['telegram', 'feishu', 'cron'].map((channel, i) => ({
    seq: i + 1,
    ts: i,
    kind: 'message.appended',
    sessionId: channel,
    originChannel: channel as 'telegram' | 'feishu' | 'cron',
    externalThreadId: null,
    payload: { text: `offline ${channel}` },
  }));
  const deps: OriaCliDeps = {
    getMode: () => 'attach',
    autoStart: {
      getStatus: () => ({ supported: true, enabled, platform: 'linux', servicePath: '/service' }),
      enable: async (options) => {
        calls.push(options);
        enabled = true;
      },
      disable: async () => {
        enabled = false;
      },
    },
    autoStartOptions: { executablePath: '/oria', instanceDir: '/instance', logDir: '/logs' },
    eventLog: {
      catchUp: ({ sinceSeq, limit = 200 }) => ({
        events: events.filter((event) => event.seq > sinceSeq).slice(0, limit),
        latestSeq: 3,
        truncated: false,
        unreadBySession: { telegram: 2, feishu: 1 },
      }),
    },
    memorySearch: async (query, limit) => {
      calls.push({ query, limit });
      return [{ id: 'memory-1', text: 'Remember this', score: 0.9 }];
    },
    stdout: (text) => {
      output.push(text);
    },
    stderr: (text) => {
      errors.push(text);
    },
  };
  return { deps, output, errors, calls };
}

const rpc = (method: string, params?: unknown) => ({
  jsonrpc: '2.0',
  id: 0,
  method,
  ...(params === undefined ? {} : { params }),
});

describe('runOriaCli', () => {
  it.each(['attach', 'drain-and-restart', 'embedded-fallback'] as const)(
    'reports %s status as JSON',
    async (mode) => {
      const { deps, output } = fixture();
      deps.getMode = () => mode;
      expect(await runOriaCli(['status', '--json'], deps)).toBe(0);
      expect(JSON.parse(output.join(''))).toEqual({
        mode,
        autostartEnabled: false,
        latestSeq: 3,
        unreadTotal: 3,
      });
      expect(output.join('')).toMatch(/\n$/);
    }
  );

  it('prints readable status and delegates all autostart commands', async () => {
    const { deps, output, calls } = fixture();
    expect(await runOriaCli(['status'], deps)).toBe(0);
    expect(output.join('')).toContain('attach');
    expect(output.join('')).toContain('unreadTotal: 3');
    for (const action of ['status', 'enable', 'disable']) {
      output.length = 0;
      expect(await runOriaCli(['daemon', action], deps)).toBe(0);
      expect(output.join('')).toContain(`enabled: ${action === 'enable'}`);
    }
    expect(calls).toEqual([deps.autoStartOptions]);
  });

  it('replays IM and cron events and preserves pagination metadata in JSON', async () => {
    const { deps, output } = fixture();
    expect(await runOriaCli(['sync', 'catch-up', '--json'], deps)).toBe(0);
    expect(
      JSON.parse(output.join('')).events.map(
        (event: { originChannel: string }) => event.originChannel
      )
    ).toEqual(['telegram', 'feishu', 'cron']);
    output.length = 0;
    expect(
      await runOriaCli(['sync', 'catch-up', '--since', '1', '--limit', '1', '--json'], deps)
    ).toBe(0);
    expect(JSON.parse(output.join(''))).toEqual(deps.eventLog.catchUp({ sinceSeq: 1, limit: 1 }));
    output.length = 0;
    expect(await runOriaCli(['sync', 'catch-up'], deps)).toBe(0);
    expect(output.join('')).toContain('offline cron');
    output.length = 0;
    expect(await runOriaCli(['sync', 'catch-up', '--limit', '0', '--json'], deps)).toBe(0);
    expect(JSON.parse(output.join('')).events).toEqual([]);
  });

  it.each([{ args: [] }, { args: ['--help'] }])('prints clean help for $args', async ({ args }) => {
    const { deps, output, errors } = fixture();
    expect(await runOriaCli(args, deps)).toBe(0);
    expect(output.join('')).toContain('oria mcp serve');
    expect(errors).toEqual([]);
  });

  it.each([
    ['unknown'],
    ['status', '--oops'],
    ['status', '--json', '--json'],
    ['daemon'],
    ['daemon', 'start'],
    ['daemon', 'enable', '--json'],
    ['sync', 'catch-up', '--since'],
    ['sync', 'catch-up', '--since', '-1'],
    ['sync', 'catch-up', '--limit', '1.5'],
    ['sync', 'catch-up', '--limit', '1e2'],
    ['sync', 'catch-up', '--limit', '9007199254740992'],
    ['sync', 'catch-up', '--since', '0', '--since', '1'],
    ['sync', 'catch-up', 'extra'],
    ['mcp', 'serve', '--json'],
    ['--help', 'extra'],
  ])('rejects invalid arguments %j', async (...args) => {
    const { deps, output, errors, calls } = fixture();
    expect(await runOriaCli(args, deps)).toBe(2);
    expect(errors.join('')).toContain('Usage:');
    expect(output).toEqual([]);
    expect(calls).toEqual([]);
  });

  it('reports operational errors without throwing', async () => {
    const { deps, errors } = fixture();
    deps.autoStart.disable = async () => {
      throw new Error('service unavailable');
    };
    expect(await runOriaCli(['daemon', 'disable'], deps)).toBe(1);
    expect(errors.join('')).toContain('service unavailable');
  });

  it('serves newline-delimited JSON-RPC, skips notifications and survives parse errors', async () => {
    const { deps, output, errors } = fixture();
    const requests = [
      rpc('tools/list'),
      { jsonrpc: '2.0', method: 'notifications/initialized' },
      rpc('tools/call', { name: 'oria_daemon_status' }),
    ];
    const wire = requests.map((request) => JSON.stringify(request)).join('\r\n') + '\n{bad}\n';
    deps.stdin = Readable.from([wire.slice(0, 17), wire.slice(17)]);
    expect(await runOriaCli(['mcp', 'serve'], deps)).toBe(0);
    const replies = output
      .join('')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    expect(replies).toHaveLength(3);
    expect(replies[0].result.tools).toHaveLength(3);
    expect(replies[1].result.structuredContent.unreadTotal).toBe(3);
    expect(replies[2]).toEqual({
      jsonrpc: '2.0',
      id: null,
      error: { code: -32700, message: 'Parse error' },
    });
    expect(errors).toEqual([]);
  });
});

describe('handleOriaMcpRequest', () => {
  it('initializes and advertises only three read-only tools', async () => {
    const { deps } = fixture();
    expect(
      await handleOriaMcpRequest(
        rpc('initialize', {
          protocolVersion: '2024-11-05',
          capabilities: {},
          clientInfo: { name: 'test', version: '1' },
        }),
        deps
      )
    ).toMatchObject({
      jsonrpc: '2.0',
      id: 0,
      result: {
        protocolVersion: '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: { name: 'oria' },
      },
    });
    const reply = await handleOriaMcpRequest(rpc('tools/list'), deps);
    expect(reply).toMatchObject({
      result: {
        tools: [
          { name: 'oria_daemon_status', annotations: { readOnlyHint: true } },
          { name: 'oria_sync_catch_up', annotations: { readOnlyHint: true } },
          { name: 'oria_memory_search', annotations: { readOnlyHint: true } },
        ],
      },
    });
  });

  it('calls all tools with structured and text results', async () => {
    const { deps, calls } = fixture();
    for (const [name, args, data] of [
      [
        'oria_daemon_status',
        {},
        { mode: 'attach', unreadTotal: 3, latestSeq: 3, autostartEnabled: false },
      ],
      [
        'oria_sync_catch_up',
        { sinceSeq: 1, limit: 1 },
        deps.eventLog.catchUp({ sinceSeq: 1, limit: 1 }),
      ],
      [
        'oria_memory_search',
        { query: 'hello', limit: 2 },
        { matches: [{ id: 'memory-1', text: 'Remember this', score: 0.9 }] },
      ],
    ] as const) {
      const reply = await handleOriaMcpRequest(rpc('tools/call', { name, arguments: args }), deps);
      expect(reply).toEqual({
        jsonrpc: '2.0',
        id: 0,
        result: {
          content: [{ type: 'text', text: expect.any(String) }],
          structuredContent: data,
        },
      });
      const result = (reply as { result: { content: { text: string }[] } }).result;
      expect(JSON.parse(result.content[0].text)).toEqual(data);
    }
    expect(calls).toEqual([{ query: 'hello', limit: 2 }]);
    expect(
      await handleOriaMcpRequest(
        rpc('tools/call', { name: 'oria_memory_search', arguments: { query: 'default' } }),
        deps
      )
    ).toMatchObject({ result: { structuredContent: { matches: expect.any(Array) } } });
    expect(calls[1]).toEqual({ query: 'default', limit: 20 });
    expect(
      await handleOriaMcpRequest(rpc('tools/call', { name: 'oria_sync_catch_up' }), deps)
    ).toMatchObject({ result: { structuredContent: { events: expect.any(Array) } } });
  });

  it.each([
    ['tools/call', undefined],
    ['tools/call', []],
    ['tools/call', { name: 'missing' }],
    ['tools/call', { name: 'oria_daemon_status', arguments: { extra: true } }],
    ['tools/call', { name: 'oria_sync_catch_up', arguments: { sinceSeq: -1 } }],
    ['tools/call', { name: 'oria_sync_catch_up', arguments: { limit: '2' } }],
    ['tools/call', { name: 'oria_memory_search', arguments: { query: '  ' } }],
    ['tools/call', { name: 'oria_memory_search', arguments: { query: 'x', limit: 0 } }],
    ['tools/call', { name: 'oria_memory_search', arguments: null }],
    ['tools/call', { name: 'oria_daemon_status', extra: true }],
    ['tools/list', { extra: true }],
    ['initialize', {}],
  ])('frames invalid params for %s %j', async (method, params) => {
    const { deps, calls } = fixture();
    expect(await handleOriaMcpRequest(rpc(method, params), deps)).toEqual({
      jsonrpc: '2.0',
      id: 0,
      error: { code: -32602, message: 'Invalid params' },
    });
    expect(calls).toEqual([]);
  });

  it('frames unknown methods and malformed envelopes, and never answers notifications', async () => {
    const { deps } = fixture();
    expect(await handleOriaMcpRequest({ ...rpc('missing'), id: 'req-1' }, deps)).toEqual({
      jsonrpc: '2.0',
      id: 'req-1',
      error: { code: -32601, message: 'Method not found' },
    });
    for (const input of [
      null,
      [],
      {},
      { ...rpc('tools/list'), jsonrpc: '1.0' },
      { ...rpc('tools/list'), id: {} },
    ]) {
      expect(await handleOriaMcpRequest(input, deps)).toMatchObject({
        jsonrpc: '2.0',
        id: null,
        error: { code: -32600 },
      });
    }
    expect(
      await handleOriaMcpRequest({ jsonrpc: '2.0', method: 'notifications/initialized' }, deps)
    ).toBeNull();
    expect(await handleOriaMcpRequest({ jsonrpc: '2.0', method: 'missing' }, deps)).toBeNull();
  });

  it('contains port failures as MCP tool errors without exposing internals', async () => {
    const { deps } = fixture();
    deps.memorySearch = async () => {
      throw new Error('secret backend detail');
    };
    expect(
      await handleOriaMcpRequest(
        rpc('tools/call', { name: 'oria_memory_search', arguments: { query: 'x' } }),
        deps
      )
    ).toMatchObject({
      result: { isError: true, content: [{ type: 'text', text: 'Oria tool failed' }] },
    });
  });
});
