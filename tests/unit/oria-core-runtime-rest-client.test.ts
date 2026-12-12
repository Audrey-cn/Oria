import { describe, expect, it, vi } from 'vitest';

import {
  OriaCoreRestError,
  createOriaCoreRestClient,
} from '../../electron/modules/oria-engine/rest-client';

function jsonResponse(
  status: number,
  body: unknown,
  headers: Record<string, string> = {}
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

describe('createOriaCoreRestClient', () => {
  it.each(['GET', 'PUT', 'POST', 'DELETE'] as const)(
    'rejects %s before dispatch if shutdown has already started',
    async (method) => {
      const shutdown = new AbortController();
      const fetchImpl = vi.fn(async () => jsonResponse(200, {}));
      const client = createOriaCoreRestClient({
        baseUrl: 'http://127.0.0.1:5000',
        token: 'tok',
        shutdownSignal: shutdown.signal,
        fetchImpl,
      });
      shutdown.abort(new Error('closed'));
      await expect(client.request('/api/config', { method })).rejects.toBe(shutdown.signal.reason);
      expect(fetchImpl).not.toHaveBeenCalled();
    }
  );

  it('sends GET with the session token header and parses JSON', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse(200, [{ name: 'a' }]));
    const client = createOriaCoreRestClient({
      baseUrl: 'http://127.0.0.1:5000',
      token: 'tok',
      fetchImpl: fetchImpl as never,
    });

    await expect(client.request('/api/skills')).resolves.toEqual([{ name: 'a' }]);
    const [url, init] = fetchImpl.mock.calls[0]!;
    expect((url as URL).toString()).toBe('http://127.0.0.1:5000/api/skills');
    expect(init).toMatchObject({ method: 'GET' });
    expect(init).not.toHaveProperty('redirect');
    expect((init.headers as Record<string, string>)['X-Oria-Core-Session-Token']).toBe('tok');
  });

  it('scopes profile via the query parameter', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse(200, []));
    const client = createOriaCoreRestClient({
      baseUrl: 'http://127.0.0.1:5000',
      token: 'tok',
      fetchImpl: fetchImpl as never,
    });

    await client.request('/api/cron/jobs', { profile: 'work' });
    const [url] = fetchImpl.mock.calls[0]!;
    expect((url as URL).searchParams.get('profile')).toBe('work');
  });

  it('rejects paths outside /api/', async () => {
    const client = createOriaCoreRestClient({
      baseUrl: 'http://127.0.0.1:5000',
      token: 'tok',
      fetchImpl: vi.fn() as never,
    });
    await expect(client.request('/etc/passwd')).rejects.toThrow(/must stay under \/api\//);
  });

  it('surfaces HTTP failures with status and backend detail', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse(404, { detail: "Skill 'x' not found." }));
    const client = createOriaCoreRestClient({
      baseUrl: 'http://127.0.0.1:5000',
      token: 'tok',
      fetchImpl: fetchImpl as never,
    });

    const error = await client.request('/api/skills/content?name=x').catch((cause) => cause);
    expect(error).toBeInstanceOf(OriaCoreRestError);
    expect((error as OriaCoreRestError).status).toBe(404);
    expect((error as Error).message).toContain("Skill 'x' not found.");
  });

  it('rejects non-JSON success bodies', async () => {
    const fetchImpl = vi.fn(
      async () =>
        new Response('<html></html>', {
          status: 200,
          headers: { 'content-type': 'text/html' },
        })
    );
    const client = createOriaCoreRestClient({
      baseUrl: 'http://127.0.0.1:5000',
      token: 'tok',
      fetchImpl: fetchImpl as never,
    });
    await expect(client.request('/api/skills')).rejects.toThrow(/non-JSON/);
  });

  it('wraps transport errors without a status', async () => {
    const fetchImpl = vi.fn(async () => {
      throw new Error('ECONNREFUSED');
    });
    const client = createOriaCoreRestClient({
      baseUrl: 'http://127.0.0.1:5000',
      token: 'tok',
      fetchImpl: fetchImpl as never,
    });
    const error = await client.request('/api/skills').catch((cause) => cause);
    expect((error as OriaCoreRestError).status).toBeNull();
    expect((error as Error).message).toContain('ECONNREFUSED');
  });
});
