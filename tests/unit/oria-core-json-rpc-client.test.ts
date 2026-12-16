import { describe, expect, it, vi } from 'vitest';

import {
  OriaCoreJsonRpcClient,
  OriaCoreJsonRpcError,
  type OriaCoreGatewayEvent,
  type OriaCoreServerRequest,
} from '../../electron/modules/oria-engine/json-rpc-client';

describe('OriaCoreJsonRpcClient', () => {
  it('answers a server request independently of an in-flight client request', async () => {
    const writeLine = vi.fn();
    const client = new OriaCoreJsonRpcClient({ writeLine });
    let respond: ((result: Record<string, unknown>) => boolean) | undefined;
    client.onServerRequest((request) => {
      expect(request.params.session_id).toBe('s1');
      respond = request.respond;
      return true;
    });

    const pending = client.request('session.list', {});
    client.acceptStdoutChunk(
      '{"jsonrpc":"2.0","id":"srq-0123456789ab","method":"sudo","params":{"session_id":"s1"}}\n' +
        '{"jsonrpc":"2.0","id":1,"result":{"sessions":[]}}\n'
    );
    await expect(pending).resolves.toEqual({ sessions: [] });
    expect(respond?.({ value: '' })).toBe(true);
    expect(respond?.({ value: 'duplicate' })).toBe(false);
    expect(JSON.parse(writeLine.mock.calls[1][0])).toEqual({
      jsonrpc: '2.0',
      id: 'srq-0123456789ab',
      result: { value: '' },
    });
    expect(writeLine).toHaveBeenCalledTimes(2);
  });

  it('declines unsupported server requests and disables delayed replies when closed', () => {
    const writeLine = vi.fn();
    const client = new OriaCoreJsonRpcClient({ writeLine });
    const frame =
      '{"jsonrpc":"2.0","id":"srq-0123456789ab","method":"secret","params":{"session_id":"s1"}}\n';
    client.acceptStdoutChunk(frame);
    expect(JSON.parse(writeLine.mock.calls[0][0])).toMatchObject({
      id: 'srq-0123456789ab',
      error: { code: -32601 },
    });

    let respond: ((result: Record<string, unknown>) => boolean) | undefined;
    client.onServerRequest((request) => {
      respond = request.respond;
      return true;
    });
    client.acceptStdoutChunk(frame.replace('0123456789ab', '1123456789ab'));
    client.close(new Error('Disconnected'));
    expect(respond?.({ value: 'late response' })).toBe(false);
    expect(writeLine).toHaveBeenCalledTimes(1);
  });

  it('replays only matching requests and leaves unsupported snapshot entries alone', () => {
    const writeLine = vi.fn();
    const client = new OriaCoreJsonRpcClient({ writeLine });
    const handler = vi.fn<(request: OriaCoreServerRequest) => boolean>(() => false);
    client.onServerRequest(handler);
    const entry = { id: 'srq-0123456789ab', method: 'clarify', params: { session_id: 's1' } };
    client.replayServerRequests('s1', [
      { ...entry, params: { session_id: 'another-session' } },
      { ...entry, id: 'invalid' },
      { ...entry, method: 'oria.vault.execution' },
      { ...entry, method: 'preview.act', params: { session_id: 's1', action: 'inspect_page' } },
      entry,
    ]);
    expect(handler).toHaveBeenCalledOnce();
    expect(handler.mock.lastCall?.[0]).toMatchObject(entry);
    expect(writeLine).not.toHaveBeenCalled();
  });

  it('handles split frames, multiple frames, concurrent responses and events', async () => {
    const writes: string[] = [];
    const client = new OriaCoreJsonRpcClient({
      writeLine: (line) => writes.push(line),
      requestTimeoutMs: 100,
    });
    const events: OriaCoreGatewayEvent[] = [];
    client.onEvent((event) => events.push(event));

    const first = client.request<{ session_id: string }>('session.create', { cwd: '/tmp' });
    const second = client.request<{ sessions: unknown[] }>('session.list', {});
    const firstId = JSON.parse(writes[0] ?? '{}').id;
    const secondId = JSON.parse(writes[1] ?? '{}').id;

    client.acceptStdoutChunk('{"jsonrpc":"2.0","method":"event","params":{"type":"message.del');
    client.acceptStdoutChunk(
      `ta","payload":{"text":"a"}}}\n{"jsonrpc":"2.0","id":${secondId},"result":{"sessions":[]}}\n`
    );
    client.acceptStdoutChunk(`{"jsonrpc":"2.0","id":${firstId},"result":{"session_id":"s1"}}\n`);

    await expect(first).resolves.toEqual({ session_id: 's1' });
    await expect(second).resolves.toEqual({ sessions: [] });
    expect(events).toEqual([{ type: 'message.delta', payload: { text: 'a' } }]);
    expect(writes.every((line) => line.endsWith('\n'))).toBe(true);
  });

  it('retains the Gateway execution generation on a live event', () => {
    const client = new OriaCoreJsonRpcClient({ writeLine: vi.fn() });
    const receive = vi.fn();
    client.onEvent(receive);
    client.acceptStdoutChunk(
      '{"jsonrpc":"2.0","method":"event","params":{"type":"message.start","session_id":"s1","execution_generation":12,"payload":{}}}\n'
    );
    expect(receive).toHaveBeenCalledWith({
      type: 'message.start',
      session_id: 's1',
      execution_generation: 12,
      payload: {},
    });
  });

  it('propagates native JSON-RPC errors with code and data', async () => {
    const writes: string[] = [];
    const client = new OriaCoreJsonRpcClient({ writeLine: (line) => writes.push(line) });
    const request = client.request('session.history', { session_id: 'missing' });
    const id = JSON.parse(writes[0] ?? '{}').id;

    client.acceptStdoutChunk(
      `${JSON.stringify({
        jsonrpc: '2.0',
        id,
        error: { code: -32004, message: 'session not found', data: { session_id: 'missing' } },
      })}\n`
    );

    await expect(request).rejects.toMatchObject<Partial<OriaCoreJsonRpcError>>({
      code: -32004,
      data: { session_id: 'missing' },
    });
  });

  it('times out a request and removes it from correlation state', async () => {
    vi.useFakeTimers();
    const client = new OriaCoreJsonRpcClient({ writeLine: () => undefined, requestTimeoutMs: 25 });
    const request = client.request('session.list', {});
    const rejection = expect(request).rejects.toThrow(/timed out/i);
    await vi.advanceTimersByTimeAsync(26);

    await rejection;
    vi.useRealTimers();
  });

  it('ignores a late response for its own timed-out request without closing healthy traffic', async () => {
    vi.useFakeTimers();
    const writes: string[] = [];
    const client = new OriaCoreJsonRpcClient({
      writeLine: (line) => writes.push(line),
      requestTimeoutMs: 25,
    });
    const timedOut = client.request('session.semantic_archive.purge_due', { batch_size: 20 });
    const timedOutId = JSON.parse(writes[0] ?? '{}').id;
    const rejection = expect(timedOut).rejects.toThrow(/timed out/i);
    await vi.advanceTimersByTimeAsync(26);
    await rejection;

    client.acceptStdoutChunk(
      `${JSON.stringify({ jsonrpc: '2.0', id: timedOutId, result: { processed: 0 } })}\n`
    );
    const healthy = client.request('session.list', {});
    const healthyId = JSON.parse(writes[1] ?? '{}').id;
    client.acceptStdoutChunk(
      `${JSON.stringify({ jsonrpc: '2.0', id: healthyId, result: { sessions: [] } })}\n`
    );

    await expect(healthy).resolves.toEqual({ sessions: [] });
    vi.useRealTimers();
  });

  it('closes fatally on malformed JSON and rejects every pending request', async () => {
    const client = new OriaCoreJsonRpcClient({ writeLine: () => undefined });
    const request = client.request('session.list', {});

    client.acceptStdoutChunk('{not-json}\n');

    await expect(request).rejects.toThrow(/invalid JSON/i);
    await expect(client.request('session.list', {})).rejects.toThrow(/closed/i);
  });

  it('redacts secrets from the parse-error text that closes the client', async () => {
    const client = new OriaCoreJsonRpcClient({ writeLine: () => undefined });
    const request = client.request('session.list', {});

    // A malformed frame whose payload lands in the V8 parse-error excerpt
    // (and would become the close reason) without redaction.
    client.acceptStdoutChunk('{"a":pwd=FAKE12,,}\n');

    const closeError = await request.then(
      () => null,
      (error: Error) => error
    );
    expect(closeError?.message).toMatch(/invalid JSON/i);
    expect(closeError?.message).not.toContain('pwd=');
    const surfaced = JSON.stringify({ message: closeError?.message, stack: closeError?.stack });
    expect(surfaced).not.toContain('FAKE12');
    // A later request sees only the sanitized close reason as well.
    const laterError = await client.request('session.list', {}).then(
      () => null,
      (error: Error) => error
    );
    expect(
      JSON.stringify({ message: laterError?.message, stack: laterError?.stack })
    ).not.toContain('FAKE12');
  });

  it('rejects unknown response IDs as protocol corruption', async () => {
    const client = new OriaCoreJsonRpcClient({ writeLine: () => undefined });
    const request = client.request('session.list', {});

    client.acceptStdoutChunk('{"jsonrpc":"2.0","id":999,"result":{}}\n');

    await expect(request).rejects.toThrow(/unknown response id/i);
  });

  it('rejects oversized incomplete frames before allocating without bound', async () => {
    const client = new OriaCoreJsonRpcClient({
      writeLine: () => undefined,
      maxFrameBytes: 16,
    });
    const request = client.request('session.list', {});

    client.acceptStdoutChunk('x'.repeat(17));

    await expect(request).rejects.toThrow(/frame exceeds/i);
  });

  it('rejects pending requests when the process closes', async () => {
    const client = new OriaCoreJsonRpcClient({ writeLine: () => undefined });
    const request = client.request('session.list', {});

    client.close(new Error('Gateway exited with code 9'));

    await expect(request).rejects.toThrow('Gateway exited with code 9');
  });

  it('unsubscribes one event listener without affecting another', () => {
    const client = new OriaCoreJsonRpcClient({ writeLine: () => undefined });
    const first = vi.fn();
    const second = vi.fn();
    const unsubscribe = client.onEvent(first);
    client.onEvent(second);
    unsubscribe();

    client.acceptStdoutChunk(
      '{"jsonrpc":"2.0","method":"event","params":{"type":"gateway.ready","payload":{}}}\n'
    );

    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledOnce();
  });
});
