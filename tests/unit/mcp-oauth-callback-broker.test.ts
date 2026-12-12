import { request } from 'node:http';
import { describe, expect, it, vi } from 'vitest';
import { OAuthCallbackBroker } from '../../electron/modules/mcp/oauth-callback-broker';

function get(url: URL): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = request(url, { method: 'GET' }, (response) => {
      let body = '';
      response.setEncoding('utf8');
      response.on('data', (chunk: string) => (body += chunk));
      response.on('end', () => resolve({ status: response.statusCode ?? 0, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

describe('OAuth callback broker', () => {
  it('binds 127.0.0.1:0, accepts exact path, and consumes state once before completion', async () => {
    const complete = vi.fn(async () => undefined);
    const broker = new OAuthCallbackBroker({ expectedState: 'state-123456789', complete });
    const redirect = await broker.start();
    expect(redirect.hostname).toBe('127.0.0.1');
    expect(Number(redirect.port)).toBeGreaterThan(0);
    expect(redirect.pathname).toMatch(/^\/oauth\/callback\/[a-f0-9-]+$/);

    expect(await get(new URL(`${redirect.href}?code=ok&state=state-123456789`))).toMatchObject({
      status: 200,
      body: expect.stringContaining('<title>Oria</title>'),
    });
    expect(complete).toHaveBeenCalledTimes(1);
    await expect(
      get(new URL(`${redirect.href}?code=replay&state=state-123456789`))
    ).rejects.toThrow();
  });

  it('rejects missing, mismatched and wrong-path state without completing', async () => {
    const complete = vi.fn(async () => undefined);
    const broker = new OAuthCallbackBroker({ expectedState: 'expected', complete });
    const redirect = await broker.start();
    expect((await get(new URL(`${redirect.href}?code=bad`))).status).toBe(400);
    expect((await get(new URL(`${redirect.href}?code=bad&state=wrong`))).status).toBe(400);
    expect((await get(new URL(`/wrong?code=bad&state=expected`, redirect))).status).toBe(404);
    expect(complete).not.toHaveBeenCalled();
    await broker.cancel();
  });

  it('points back to Oria when authorization fails', async () => {
    const broker = new OAuthCallbackBroker({
      expectedState: 'expected',
      complete: async () => {
        throw new Error('Token exchange failed');
      },
    });
    const redirect = await broker.start();
    expect(await get(new URL(`${redirect.href}?code=ok&state=expected`))).toEqual({
      status: 400,
      body: 'Authorization failed. Return to Oria.',
    });
  });

  it('expires and never completes after the deadline', async () => {
    vi.useFakeTimers();
    const complete = vi.fn(async () => undefined);
    const broker = new OAuthCallbackBroker({ expectedState: 'expected', complete, ttlMs: 5_000 });
    await broker.start();
    await vi.advanceTimersByTimeAsync(5_001);
    expect(broker.status()).toBe('expired');
    expect(complete).not.toHaveBeenCalled();
    vi.useRealTimers();
  });

  it('force-closes the callback listener and active request while completion is pending', async () => {
    let release!: () => void;
    let started!: () => void;
    const completionStarted = new Promise<void>((resolve) => (started = resolve));
    const broker = new OAuthCallbackBroker({
      expectedState: 'expected',
      complete: () =>
        new Promise<void>((resolve) => {
          release = resolve;
          started();
        }),
    });
    const redirect = await broker.start();
    const activeRequest = get(new URL(`${redirect.href}?code=ok&state=expected`));
    await completionStarted;

    await expect(
      Promise.race([
        broker.cancel().then(() => 'cancelled'),
        new Promise<string>((resolve) => setTimeout(() => resolve('timeout'), 250)),
      ])
    ).resolves.toBe('cancelled');
    await expect(activeRequest).rejects.toThrow();
    await expect(get(redirect)).rejects.toThrow();
    release();
  });
});
