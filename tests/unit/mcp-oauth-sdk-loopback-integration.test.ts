import { createHash } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { auth, Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { afterEach, describe, expect, it } from 'vitest';
import {
  constantTimeStateMatches,
  NativeOAuthClientProvider,
} from '../../electron/modules/mcp/oauth-provider';
import { OAuthVault } from '../../electron/modules/mcp/oauth-vault';

function base64url(value: Buffer): string {
  return value.toString('base64url');
}

async function body(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks).toString('utf8');
}

function json(response: ServerResponse, status: number, value: unknown, headers = {}) {
  response.writeHead(status, { 'content-type': 'application/json', ...headers });
  response.end(JSON.stringify(value));
}

describe('SDK v2 loopback OAuth + protected Streamable HTTP MCP', () => {
  const closers: Array<() => Promise<void>> = [];
  afterEach(async () => {
    await Promise.all(closers.splice(0).map((close) => close()));
  });

  it('discovers, registers, validates PKCE/resource/state/issuer, connects fresh, refreshes, restarts and clears', async () => {
    let origin = '';
    let expectedChallenge = '';
    let expectedRedirect = '';
    let accessToken = '';
    let refreshToken = '';
    let refreshCount = 0;
    let registrationMetadata: Record<string, unknown> | undefined;
    const requests: string[] = [];
    const server = createServer(async (request, response) => {
      const url = new URL(request.url ?? '/', origin || 'http://127.0.0.1');
      requests.push(`${request.method} ${url.pathname}`);
      if (url.pathname.startsWith('/.well-known/oauth-protected-resource')) {
        return json(response, 200, { resource: `${origin}/mcp`, authorization_servers: [origin] });
      }
      if (url.pathname.startsWith('/.well-known/oauth-authorization-server')) {
        return json(response, 200, {
          issuer: origin,
          authorization_endpoint: `${origin}/authorize`,
          token_endpoint: `${origin}/token`,
          registration_endpoint: `${origin}/register`,
          response_types_supported: ['code'],
          grant_types_supported: ['authorization_code', 'refresh_token'],
          token_endpoint_auth_methods_supported: ['none'],
          code_challenge_methods_supported: ['S256'],
          authorization_response_iss_parameter_supported: true,
        });
      }
      if (url.pathname === '/register' && request.method === 'POST') {
        registrationMetadata = JSON.parse(await body(request)) as Record<string, unknown>;
        return json(response, 201, {
          ...registrationMetadata,
          client_id: 'fixture-client',
          client_id_issued_at: Math.floor(Date.now() / 1_000),
        });
      }
      if (url.pathname === '/token' && request.method === 'POST') {
        const params = new URLSearchParams(await body(request));
        expect(params.get('resource')).toBe(`${origin}/mcp`);
        if (params.get('grant_type') === 'authorization_code') {
          expect(params.get('code')).toBe('fixture-code');
          expect(params.get('redirect_uri')).toBe(expectedRedirect);
          expect(
            base64url(createHash('sha256').update(params.get('code_verifier')!).digest())
          ).toBe(expectedChallenge);
        } else {
          expect(params.get('grant_type')).toBe('refresh_token');
          expect(params.get('refresh_token')).toBe(refreshToken);
          refreshCount += 1;
        }
        accessToken = `access-${refreshCount}`;
        refreshToken = `refresh-${refreshCount}`;
        return json(response, 200, {
          access_token: accessToken,
          token_type: 'bearer',
          refresh_token: refreshToken,
          expires_in: 3600,
          scope: 'mcp',
        });
      }
      if (url.pathname === '/mcp') {
        if (request.headers.authorization !== `Bearer ${accessToken}` || !accessToken) {
          response.writeHead(401, {
            'www-authenticate': `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp"`,
          });
          return response.end();
        }
        if (request.method === 'DELETE') return json(response, 200, {});
        if (request.method !== 'POST') return json(response, 405, {});
        const message = JSON.parse(await body(request)) as { id?: number; method: string };
        if (message.method === 'initialize') {
          return json(response, 200, {
            jsonrpc: '2.0',
            id: message.id,
            result: {
              protocolVersion: '2025-06-18',
              capabilities: { tools: {} },
              serverInfo: { name: 'oauth-fixture', version: '1.0.0' },
            },
          });
        }
        if (message.method === 'notifications/initialized') {
          response.writeHead(202);
          return response.end();
        }
        if (message.method === 'tools/list') {
          return json(response, 200, {
            jsonrpc: '2.0',
            id: message.id,
            result: {
              tools: [
                {
                  name: 'oauth_echo',
                  description: 'OAuth fixture tool',
                  inputSchema: { type: 'object' },
                },
              ],
            },
          });
        }
      }
      return json(response, 404, {});
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    closers.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('fixture did not bind');
    origin = `http://127.0.0.1:${address.port}`;

    const ref = '11111111-1111-4111-8111-111111111111';
    const resource = `${origin}/mcp`;
    const state = 'state-'.padEnd(50, 's');
    const redirect = 'http://127.0.0.1:34567/oauth/callback/fixture';
    const vault = new OAuthVault({
      path: join(await mkdtemp(join(tmpdir(), 'newcc-sdk-oauth-')), 'vault.json'),
      platform: 'darwin',
      crypto: {
        isAsyncEncryptionAvailable: async () => true,
        encryptStringAsync: async (value) => Buffer.from(value),
        decryptStringAsync: async (value) => ({ result: value.toString(), shouldReEncrypt: false }),
      },
    });
    await vault.write({
      version: 1,
      credentialRef: ref,
      resource,
      issuers: {},
      flow: {
        state,
        createdAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + 300_000).toISOString(),
      },
      updatedAt: new Date().toISOString(),
    });
    let authorizationUrl: URL | undefined;
    const provider = new NativeOAuthClientProvider({
      credentialRef: ref,
      resource,
      redirectUrl: redirect,
      vault,
      onAuthorization: async (url) => {
        authorizationUrl = url;
      },
    });

    expect(await auth(provider, { serverUrl: resource })).toBe('REDIRECT');
    expect(registrationMetadata).toMatchObject({
      client_name: 'Oria',
      client_uri: 'https://github.com/Audrey-cn/Oria',
    });
    expect(authorizationUrl).toBeDefined();
    expectedChallenge = authorizationUrl!.searchParams.get('code_challenge')!;
    expectedRedirect = authorizationUrl!.searchParams.get('redirect_uri')!;
    expect(authorizationUrl!.searchParams.get('resource')).toBe(resource);
    expect(authorizationUrl!.searchParams.get('code_challenge_method')).toBe('S256');
    expect(constantTimeStateMatches(state, authorizationUrl!.searchParams.get('state')!)).toBe(
      true
    );

    const beforeExchange = (await vault.read(ref))!;
    beforeExchange.flow!.consumedAt = new Date().toISOString();
    await vault.write(beforeExchange);
    const exchangeTransport = new StreamableHTTPClientTransport(new URL(resource), {
      authProvider: provider,
    });
    await expect(
      exchangeTransport.finishAuth(
        new URLSearchParams({ code: 'fixture-code', state, iss: `${origin}/wrong-issuer` })
      )
    ).rejects.toThrow(/issuer/i);
    expect(requests.filter((entry) => entry === 'POST /token')).toHaveLength(0);
    await exchangeTransport.finishAuth(
      new URLSearchParams({ code: 'fixture-code', state, iss: origin })
    );
    await exchangeTransport.close();

    const firstTransport = new StreamableHTTPClientTransport(new URL(resource), {
      authProvider: provider,
    });
    const firstClient = new Client(
      { name: 'fixture-client', version: '1.0.0' },
      { capabilities: {} }
    );
    await firstClient.connect(firstTransport);
    expect((await firstClient.request({ method: 'tools/list' as const })).tools).toEqual([
      expect.objectContaining({ name: 'oauth_echo' }),
    ]);
    await firstClient.close();

    expect(await auth(provider, { serverUrl: resource })).toBe('AUTHORIZED');
    expect(refreshCount).toBe(1);
    expect((await provider.tokens())?.refresh_token).toBe('refresh-1');

    const restartedProvider = new NativeOAuthClientProvider({
      credentialRef: ref,
      resource,
      redirectUrl: redirect,
      vault,
      onAuthorization: async () => {
        throw new Error('restart must not redirect');
      },
    });
    const restartedTransport = new StreamableHTTPClientTransport(new URL(resource), {
      authProvider: restartedProvider,
    });
    const restartedClient = new Client(
      { name: 'fixture-restart', version: '1.0.0' },
      { capabilities: {} }
    );
    await restartedClient.connect(restartedTransport);
    expect((await restartedClient.request({ method: 'tools/list' as const })).tools[0]?.name).toBe(
      'oauth_echo'
    );
    await restartedClient.close();

    expect(requests).toContain('POST /register');
    expect(requests.filter((entry) => entry === 'POST /token')).toHaveLength(2);
    expect(await vault.delete(ref)).toBe(true);
    expect(await vault.read(ref)).toBeUndefined();
  });
});
