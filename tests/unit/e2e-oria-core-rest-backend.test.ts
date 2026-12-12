import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';

import { resolveE2EOriaCoreRestBackend } from '../../electron/app/e2e-oria-core-rest-backend';
import type {
  OriaCoreGatewayEvent,
  OriaCoreRuntimeStatus,
  OriaCoreSupervisorPort,
} from '../../electron/modules/oria-engine';
import { createOriaCoreRuntimeService } from '../../electron/modules/oria-engine/service';

const endpointEnv = {
  NEW_CC_E2E: '1',
  NEW_CC_E2E_ORIA_CORE_REST_BASE_URL: 'http://127.0.0.1:43123',
  NEW_CC_E2E_ORIA_CORE_REST_TOKEN: 'fixture-token',
};

function stubSupervisor(): OriaCoreSupervisorPort {
  const status: OriaCoreRuntimeStatus = {
    state: 'ready',
    version: 'fixture-version',
    commit: 'fixture',
  };
  return {
    start: async () => status,
    getStatus: () => status,
    request: async () => ({}),
    authorizeManagedWorktree: async () => {
      throw new Error('managed worktree authorization unavailable in this test');
    },
    stop: async () => undefined,
    onGatewayEvent: (_listener: (event: OriaCoreGatewayEvent) => void) => () => undefined,
    onStatus: (_listener: (next: OriaCoreRuntimeStatus) => void) => () => undefined,
  };
}

async function listen(server: Server, host: string): Promise<number> {
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, host, resolve);
  });
  return (server.address() as AddressInfo).port;
}

async function close(server: Server): Promise<void> {
  await new Promise<void>((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve()))
  );
}

describe('Electron E2E Hermes REST backend seam', () => {
  it('keeps the injected test backend out of ordinary Hermes composition', () => {
    expect(
      resolveE2EOriaCoreRestBackend({
        useFakeGateway: false,
        isPackaged: false,
        env: endpointEnv,
      })
    ).toBeUndefined();
  });

  it.each([
    {
      name: 'packaged runtime',
      useFakeGateway: true,
      isPackaged: true,
      env: endpointEnv,
    },
    {
      name: 'fake gateway without explicit E2E authority',
      useFakeGateway: true,
      isPackaged: false,
      env: { ...endpointEnv, NEW_CC_E2E: '0' },
    },
    {
      name: 'fake gateway without a complete endpoint pair',
      useFakeGateway: true,
      isPackaged: false,
      env: { ...endpointEnv, NEW_CC_E2E_ORIA_CORE_REST_TOKEN: '' },
    },
  ])('does not inject the test backend for $name', ({ useFakeGateway, isPackaged, env }) => {
    expect(resolveE2EOriaCoreRestBackend({ useFakeGateway, isPackaged, env })).toBeUndefined();
  });

  it('exposes only the explicit loopback Electron E2E endpoint', async () => {
    const backend = resolveE2EOriaCoreRestBackend({
      useFakeGateway: true,
      isPackaged: false,
      env: endpointEnv,
    });

    await expect(backend?.resolveEndpoint()).resolves.toEqual({
      baseUrl: 'http://127.0.0.1:43123',
      token: 'fixture-token',
      redirect: 'error',
    });
  });

  it.each([
    ['canonical IPv6 loopback', 'http://[::1]:43123', 'http://[::1]:43123'],
    ['expanded IPv6 loopback', 'http://[0:0:0:0:0:0:0:1]:43123', 'http://[::1]:43123'],
  ])('accepts the %s origin', async (_name, baseUrl, expectedOrigin) => {
    const backend = resolveE2EOriaCoreRestBackend({
      useFakeGateway: true,
      isPackaged: false,
      env: { ...endpointEnv, NEW_CC_E2E_ORIA_CORE_REST_BASE_URL: baseUrl },
    });

    await expect(backend?.resolveEndpoint()).resolves.toMatchObject({ baseUrl: expectedOrigin });
  });

  it.each([
    ['malformed URL', 'not a URL'],
    ['HTTPS loopback', 'https://127.0.0.1:43123'],
    ['file URL', 'file:///tmp/hermes.sock'],
    ['non-loopback IPv4', 'http://0.0.0.0:43123'],
    ['non-loopback hostname', 'http://example.test:43123'],
    ['hostname suffix confusion', 'http://localhost.evil:43123'],
    ['trailing-dot hostname', 'http://localhost.:43123'],
    ['credentials', 'http://user:pass@127.0.0.1:43123'],
    ['non-root path', 'http://127.0.0.1:43123/api'],
    ['query', 'http://127.0.0.1:43123/?next=evil'],
    ['fragment', 'http://127.0.0.1:43123/#token'],
    ['scoped IPv6', 'http://[fe80::1%25lo0]:43123'],
    ['non-loopback IPv6', 'http://[::2]:43123'],
    ['IPv4-mapped IPv6', 'http://[::ffff:127.0.0.1]:43123'],
  ])('rejects %s', (_name, baseUrl) => {
    expect(
      resolveE2EOriaCoreRestBackend({
        useFakeGateway: true,
        isPackaged: false,
        env: {
          ...endpointEnv,
          NEW_CC_E2E_ORIA_CORE_REST_BASE_URL: baseUrl,
        },
      })
    ).toBeUndefined();
  });

  it.each([301, 302, 303, 307, 308])(
    'blocks an E2E REST %i redirect before the token or body reaches another origin',
    async (redirectStatus) => {
      const sinkRequests: Array<{ method: string; token: string | undefined; body: string }> = [];
      const sink = createServer((request, response) => {
        let body = '';
        request.setEncoding('utf8');
        request.on('data', (chunk) => {
          body += chunk;
        });
        request.on('end', () => {
          sinkRequests.push({
            method: request.method ?? 'GET',
            token: request.headers['x-oria-core-session-token'] as string | undefined,
            body,
          });
          response.setHeader('content-type', 'application/json');
          response.end(JSON.stringify({ id: 'job-1', name: 'Redirect sink', enabled: false }));
        });
      });
      const sinkPort = await listen(sink, '0.0.0.0');
      const source = createServer((_request, response) => {
        response.statusCode = redirectStatus;
        response.setHeader('location', `http://0.0.0.0:${sinkPort}/api/redirect-sink`);
        response.end();
      });
      const sourcePort = await listen(source, '127.0.0.1');
      const backend = resolveE2EOriaCoreRestBackend({
        useFakeGateway: true,
        isPackaged: false,
        env: {
          ...endpointEnv,
          NEW_CC_E2E_ORIA_CORE_REST_BASE_URL: `http://127.0.0.1:${sourcePort}`,
          NEW_CC_E2E_ORIA_CORE_REST_TOKEN: 'fixture-secret',
        },
      });
      if (!backend) throw new Error('Expected the authorized E2E REST backend');
      const service = createOriaCoreRuntimeService(stubSupervisor(), backend);

      try {
        await expect(
          service.updateHubCronJob(1, {
            profile: null,
            id: 'job-1',
            updates: { prompt: 'renderer-controlled-sensitive-body' },
          })
        ).rejects.toThrow(/failed/);
        expect(sinkRequests).toEqual([]);
      } finally {
        await close(source);
        await close(sink);
      }
    }
  );
});
