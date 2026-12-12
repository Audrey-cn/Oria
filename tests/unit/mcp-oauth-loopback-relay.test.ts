// @vitest-environment node
import { get } from 'node:http';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { startMcpOAuthLoopbackRelay } from '../../electron/modules/mcp/mcp-oauth-loopback-relay';

const listeners: Awaited<ReturnType<typeof startMcpOAuthLoopbackRelay>>[] = [];
async function start(options: Parameters<typeof startMcpOAuthLoopbackRelay>[0]) {
  const listener = await startMcpOAuthLoopbackRelay(options);
  listeners.push(listener);
  return listener;
}

const query = '?code=authorization-code&state=state-value';
const request = (url: string, path?: string) =>
  new Promise<number | undefined>((resolve, reject) => {
    get(url, { agent: false, ...(path === undefined ? {} : { path }) }, (response) => {
      response.resume();
      response.once('end', () => resolve(response.statusCode));
    }).once('error', reject);
  });

afterEach(async () => {
  await Promise.all(listeners.splice(0).map((listener) => listener.cancel()));
});

describe('desktop MCP OAuth loopback relay', () => {
  it('relays code, matching state and RFC 9207 issuer once, closing before the remote handler finishes', async () => {
    let finish!: () => void;
    const handler = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        })
    );
    const listener = await start({ expectedState: 'state-value', handler });
    try {
      expect(new URL(listener.redirectUri).hostname).toBe('127.0.0.1');
      const url = listener.redirectUri + query + '&iss=https%3A%2F%2Fprovider.example%2Fissuer';
      expect(await request(url)).toBe(200);
      expect(handler).toHaveBeenCalledExactlyOnceWith({
        code: 'authorization-code',
        state: 'state-value',
        iss: 'https://provider.example/issuer',
      });
      await expect(request(url)).rejects.toMatchObject({ code: 'ECONNREFUSED' });
    } finally {
      finish?.();
    }
    await listener.completed;
  });

  it('ignores invalid methods, paths, state, duplicate fields and callbacks without codes', async () => {
    const handler = vi.fn(async () => {});
    const listener = await start({ expectedState: 'state-value', handler });
    const { origin, pathname } = new URL(listener.redirectUri);
    expect((await fetch(listener.redirectUri + query, { method: 'POST' })).status).toBe(405);
    expect(await request(origin + '/unexpected' + query)).toBe(404);
    expect(await request(origin, '/extra/..' + pathname + query)).toBe(404);
    for (const input of [
      '?code=authorization-code&state=incorrect',
      query + '&state=state-value',
      query + '&iss=a&iss=b',
      query + '&code=other',
      '?state=state-value',
    ]) {
      expect(await request(listener.redirectUri + input)).toBe(400);
    }
    expect(handler).not.toHaveBeenCalled();
    expect(await request(listener.redirectUri + query)).toBe(200);
    await listener.completed;
    expect(handler).toHaveBeenCalledExactlyOnceWith({
      code: 'authorization-code',
      state: 'state-value',
    });
  });

  it('reserves capacity before bind and releases it on cancellation', async () => {
    const options = { expectedState: 'state-value', handler: vi.fn(async () => {}) };
    const results = await Promise.allSettled(Array.from({ length: 9 }, () => start(options)));
    expect(results.filter(({ status }) => status === 'fulfilled')).toHaveLength(8);
    expect(results.filter(({ status }) => status === 'rejected')).toEqual([
      {
        status: 'rejected',
        reason: expect.objectContaining({ message: expect.stringMatching(/eight|limit/i) }),
      },
    ]);
    await listeners[0].cancel();
    await expect(start(options)).resolves.toBeDefined();
  });

  it('times out without forwarding and closes its socket', async () => {
    const handler = vi.fn(async () => {});
    const listener = await start({ expectedState: 'state-value', handler, timeoutMs: 30 });
    await expect(listener.completed).rejects.toThrow(/timed out/i);
    await expect(request(listener.redirectUri + query)).rejects.toMatchObject({
      code: 'ECONNREFUSED',
    });
    expect(handler).not.toHaveBeenCalled();
  });

  it('reports callback-handler failure after consuming the callback', async () => {
    const listener = await start({
      expectedState: 'state-value',
      handler: async () => {
        throw new Error('Remote exchange refused');
      },
    });
    expect(await request(listener.redirectUri + query)).toBe(200);
    await expect(listener.completed).rejects.toThrow('Remote exchange refused');
    await expect(request(listener.redirectUri + query)).rejects.toMatchObject({
      code: 'ECONNREFUSED',
    });
  });
});
