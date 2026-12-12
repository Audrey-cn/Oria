import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { request as httpRequest } from 'node:http';
import { createServer, request as httpsRequest } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ElectronApplication, Page } from 'playwright';
import { expect, test } from '@playwright/test';
import { launchElectronApp } from './electron-launch';

const SERVER_NAME = 'packaged-oauth-fixture';

async function readLoopbackCertificate(): Promise<{
  certificatePath: string;
  certificate: Buffer;
  key: Buffer;
}> {
  const fixtureRoot = join(process.cwd(), 'tests', 'electron', 'fixtures');
  const certificatePath = join(fixtureRoot, 'loopback-cert.pem');
  const keyPath = join(fixtureRoot, 'loopback-key.pem');
  return {
    certificatePath,
    certificate: await readFile(certificatePath),
    key: await readFile(keyPath),
  };
}

async function requestBody(request: import('node:http').IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks).toString('utf8');
}

function json(
  response: import('node:http').ServerResponse,
  status: number,
  value: unknown,
  headers: Record<string, string> = {}
): void {
  response.writeHead(status, { 'content-type': 'application/json', ...headers });
  response.end(JSON.stringify(value));
}

class PackagedOAuthFixture {
  readonly errors: string[] = [];
  readonly requests: string[] = [];
  authorizationCount = 0;
  refreshCount = 0;
  registrationCount = 0;
  unauthorizedCount = 0;
  origin = '';
  private accessToken = '';
  private acceptedAccessToken = '';
  private refreshToken = '';
  private expectedChallenge = '';
  private expectedRedirect = '';
  private readonly server;

  constructor(certificate: Buffer, key: Buffer) {
    this.server = createServer({ cert: certificate, key }, (request, response) => {
      void this.handle(request, response).catch((error) => {
        this.errors.push(error instanceof Error ? error.message : String(error));
        if (!response.headersSent) json(response, 500, { error: 'fixture_failure' });
        else response.end();
      });
    });
  }

  async start(): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(0, '127.0.0.1', () => {
        this.server.removeListener('error', reject);
        resolve();
      });
    });
    const address = this.server.address();
    if (!address || typeof address === 'string') throw new Error('OAuth fixture did not bind.');
    this.origin = `https://127.0.0.1:${address.port}`;
  }

  invalidateAccessToken(): void {
    this.acceptedAccessToken = 'server-revoked-token';
  }

  async close(): Promise<void> {
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }

  private reject(
    response: import('node:http').ServerResponse,
    message: string,
    status = 400
  ): void {
    this.errors.push(message);
    json(response, status, { error: 'invalid_request' });
  }

  private async handle(
    request: import('node:http').IncomingMessage,
    response: import('node:http').ServerResponse
  ): Promise<void> {
    const url = new URL(request.url ?? '/', this.origin || 'https://127.0.0.1');
    this.requests.push(`${request.method} ${url.pathname}`);
    if (url.pathname.startsWith('/.well-known/oauth-protected-resource')) {
      return json(response, 200, {
        resource: `${this.origin}/mcp`,
        authorization_servers: [this.origin],
      });
    }
    if (url.pathname.startsWith('/.well-known/oauth-authorization-server')) {
      return json(response, 200, {
        issuer: this.origin,
        authorization_endpoint: `${this.origin}/authorize?audience=newcc`,
        token_endpoint: `${this.origin}/token`,
        registration_endpoint: `${this.origin}/register`,
        response_types_supported: ['code'],
        grant_types_supported: ['authorization_code', 'refresh_token'],
        token_endpoint_auth_methods_supported: ['none'],
        code_challenge_methods_supported: ['S256'],
        authorization_response_iss_parameter_supported: true,
      });
    }
    if (url.pathname === '/register' && request.method === 'POST') {
      this.registrationCount += 1;
      const metadata = JSON.parse(await requestBody(request)) as Record<string, unknown>;
      return json(response, 201, {
        ...metadata,
        client_id: 'packaged-fixture-client',
        client_id_issued_at: Math.floor(Date.now() / 1_000),
      });
    }
    if (url.pathname === '/authorize' && request.method === 'GET') {
      const redirectUri = url.searchParams.get('redirect_uri');
      const state = url.searchParams.get('state');
      const challenge = url.searchParams.get('code_challenge');
      if (
        url.searchParams.getAll('audience').length !== 1 ||
        url.searchParams.get('audience') !== 'newcc' ||
        url.searchParams.get('response_type') !== 'code' ||
        url.searchParams.get('resource') !== `${this.origin}/mcp` ||
        url.searchParams.get('code_challenge_method') !== 'S256' ||
        !challenge ||
        challenge.length < 43 ||
        !redirectUri ||
        !state
      ) {
        return this.reject(response, 'Authorization request binding was invalid.');
      }
      const parsedRedirect = new URL(redirectUri);
      if (parsedRedirect.protocol !== 'http:' || parsedRedirect.hostname !== '127.0.0.1') {
        return this.reject(response, 'Authorization redirect was not an exact loopback URL.');
      }
      this.authorizationCount += 1;
      this.expectedChallenge = challenge;
      this.expectedRedirect = redirectUri;
      const callback = new URL(redirectUri);
      callback.search = new URLSearchParams({
        code: 'packaged-fixture-code',
        state,
        iss: this.origin,
      }).toString();
      response.writeHead(302, { location: callback.href });
      response.end();
      return;
    }
    if (url.pathname === '/token' && request.method === 'POST') {
      const params = new URLSearchParams(await requestBody(request));
      if (params.get('resource') !== `${this.origin}/mcp`) {
        return this.reject(response, 'Token request lost its resource binding.');
      }
      if (params.get('grant_type') === 'authorization_code') {
        const verifier = params.get('code_verifier');
        const actualChallenge = verifier
          ? createHash('sha256').update(verifier).digest('base64url')
          : '';
        if (
          params.get('code') !== 'packaged-fixture-code' ||
          params.get('redirect_uri') !== this.expectedRedirect ||
          actualChallenge !== this.expectedChallenge
        ) {
          return this.reject(response, 'Authorization code exchange failed PKCE binding.');
        }
      } else if (params.get('grant_type') === 'refresh_token') {
        if (!this.refreshToken || params.get('refresh_token') !== this.refreshToken) {
          return this.reject(response, 'Refresh token rotation input was invalid.');
        }
        this.refreshCount += 1;
      } else {
        return this.reject(response, 'Unsupported fixture grant.');
      }
      this.accessToken = `packaged-access-${this.refreshCount}`;
      this.acceptedAccessToken = this.accessToken;
      this.refreshToken = `packaged-refresh-${this.refreshCount}`;
      return json(response, 200, {
        access_token: this.accessToken,
        token_type: 'bearer',
        refresh_token: this.refreshToken,
        expires_in: 3600,
        scope: 'mcp',
      });
    }
    if (url.pathname === '/mcp') {
      if (
        !this.accessToken ||
        request.headers.authorization !== `Bearer ${this.acceptedAccessToken}`
      ) {
        this.unauthorizedCount += 1;
        response.writeHead(401, {
          'www-authenticate': `Bearer resource_metadata="${this.origin}/.well-known/oauth-protected-resource/mcp"`,
        });
        response.end();
        return;
      }
      if (request.method === 'DELETE') return json(response, 200, {});
      if (request.method !== 'POST') return json(response, 405, {});
      const message = JSON.parse(await requestBody(request)) as { id?: number; method: string };
      if (message.method === 'initialize') {
        return json(response, 200, {
          jsonrpc: '2.0',
          id: message.id,
          result: {
            protocolVersion: '2025-06-18',
            capabilities: { tools: {} },
            serverInfo: { name: 'packaged-oauth-fixture', version: '1.0.0' },
          },
        });
      }
      if (message.method === 'notifications/initialized') {
        response.writeHead(202);
        response.end();
        return;
      }
      if (message.method === 'tools/list') {
        return json(response, 200, {
          jsonrpc: '2.0',
          id: message.id,
          result: {
            tools: [
              {
                name: 'oauth_echo',
                description: 'Packaged OAuth fixture tool',
                inputSchema: { type: 'object' },
              },
            ],
          },
        });
      }
    }
    json(response, 404, {});
  }
}

async function installOpenerCapture(app: ElectronApplication, failOnOpen = false): Promise<void> {
  await app.evaluate(({ shell }, shouldFail) => {
    const state = globalThis as unknown as { __newCcOAuthUrls?: string[] };
    state.__newCcOAuthUrls = [];
    const mutableShell = shell as unknown as {
      openExternal: (url: string) => Promise<void>;
    };
    mutableShell.openExternal = async (url: string) => {
      state.__newCcOAuthUrls!.push(url);
      if (shouldFail) throw new Error('Packaged restart must not open an authorization URL.');
    };
  }, failOnOpen);
}

async function openedUrls(app: ElectronApplication): Promise<string[]> {
  return app.evaluate(() => {
    return [...((globalThis as unknown as { __newCcOAuthUrls?: string[] }).__newCcOAuthUrls ?? [])];
  });
}

async function followAuthorization(authorizationUrl: string, certificate: Buffer): Promise<number> {
  const callbackUrl = await new Promise<string>((resolve, reject) => {
    const request = httpsRequest(
      authorizationUrl,
      { ca: certificate, rejectUnauthorized: true },
      (response) => {
        response.resume();
        response.on('end', () => {
          const location = response.headers.location;
          if (response.statusCode !== 302 || !location) {
            reject(new Error(`Fixture authorization returned ${response.statusCode}.`));
            return;
          }
          resolve(location);
        });
      }
    );
    request.on('error', reject);
    request.end();
  });
  return new Promise<number>((resolve, reject) => {
    const request = httpRequest(callbackUrl, (response) => {
      response.resume();
      response.on('end', () => resolve(response.statusCode ?? 0));
    });
    request.on('error', reject);
    request.end();
  });
}

async function connection(page: Page) {
  const snapshot = await page.evaluate(async () => window.electronAPI?.mcp?.getConnections());
  return snapshot?.connections.find((item) => item.server.name === SERVER_NAME);
}

async function settingsCredentialRef(userDataDir: string): Promise<string> {
  const settings = JSON.parse(await readFile(join(userDataDir, 'mcp-settings.json'), 'utf8')) as {
    mcpServers: Record<string, { auth?: { credentialRef?: string } }>;
  };
  const reference = settings.mcpServers[SERVER_NAME]?.auth?.credentialRef;
  if (!reference) throw new Error('Packaged settings did not persist an OAuth credential ref.');
  return reference;
}

async function encryptedRecordShape(
  app: ElectronApplication,
  userDataDir: string,
  credentialRef: string
): Promise<{ hasClient: boolean; hasDiscovery: boolean; hasRefreshToken: boolean }> {
  const vault = JSON.parse(await readFile(join(userDataDir, 'mcp-oauth-vault.json'), 'utf8')) as {
    records: Record<string, { encrypted: string }>;
  };
  const encrypted = vault.records[credentialRef]?.encrypted;
  if (!encrypted) throw new Error('Packaged OAuth vault record is absent.');
  return app.evaluate(async ({ safeStorage }, ciphertext) => {
    const decrypted = await safeStorage.decryptStringAsync(Buffer.from(ciphertext, 'base64'));
    const record = JSON.parse(decrypted.result) as {
      activeIssuer?: string;
      discovery?: unknown;
      issuers: Record<string, { client?: unknown; tokens?: { refresh_token?: string } }>;
    };
    const credentials = record.activeIssuer ? record.issuers[record.activeIssuer] : undefined;
    return {
      hasClient: Boolean(credentials?.client),
      hasDiscovery: Boolean(record.discovery),
      hasRefreshToken: Boolean(credentials?.tokens?.refresh_token),
    };
  }, encrypted);
}

// This vault and its IPC are only installed by the source compatibility runtime.
// Keep the upgrade and redaction checks on that boundary, outside the release package.
test('legacy source OAuth lifecycle covers login, tools, refresh, restart and clear', async () => {
  test.setTimeout(120_000);
  const root = await mkdtemp(join(tmpdir(), 'newcc-packaged-oauth-'));
  const userDataDir = join(root, 'user-data');
  const certificate = await readLoopbackCertificate();
  const fixture = new PackagedOAuthFixture(certificate.certificate, certificate.key);
  await fixture.start();
  let first: Awaited<ReturnType<typeof launchElectronApp>> | undefined;
  let restarted: Awaited<ReturnType<typeof launchElectronApp>> | undefined;
  try {
    first = await launchElectronApp({
      userDataDir,
      env: { NODE_EXTRA_CA_CERTS: certificate.certificatePath },
    });
    expect(await first.app.evaluate(({ app }) => app.isPackaged)).toBe(false);
    await installOpenerCapture(first.app);

    const addResult = await first.page.evaluate(
      async ({ name, url }) =>
        window.electronAPI?.mcp?.addServer(name, {
          type: 'streamableHttp',
          url,
          auth: { kind: 'oauth' },
        }),
      { name: SERVER_NAME, url: `${fixture.origin}/mcp` }
    );
    expect(addResult).toMatchObject({ ok: true });
    await expect
      .poll(async () => (await connection(first!.page))?.auth?.state)
      .toBe('auth-required');

    const initiate = await first.page.evaluate(async (name) => {
      return window.electronAPI?.mcp?.initiateOAuth(name);
    }, SERVER_NAME);
    expect(initiate).toEqual({ ok: true });
    await expect.poll(async () => (await openedUrls(first!.app)).length).toBe(1);
    const authorizationUrl = (await openedUrls(first.app))[0]!;
    expect(new URL(authorizationUrl).protocol).toBe('https:');
    expect(await followAuthorization(authorizationUrl, certificate.certificate)).toBe(200);

    await expect.poll(async () => (await connection(first!.page))?.status).toBe('connected');
    await expect
      .poll(async () => (await connection(first!.page))?.server.tools?.map((tool) => tool.name))
      .toContain('oauth_echo');
    expect(fixture.authorizationCount).toBe(1);
    expect(fixture.registrationCount).toBe(1);

    const originalRef = await settingsCredentialRef(userDataDir);
    expect(await encryptedRecordShape(first.app, userDataDir, originalRef)).toEqual({
      hasClient: true,
      hasDiscovery: true,
      hasRefreshToken: true,
    });

    fixture.invalidateAccessToken();
    await first.page.evaluate(async (name) => {
      return window.electronAPI?.mcp?.discoverTools(name);
    }, SERVER_NAME);
    await expect.poll(async () => (await connection(first!.page))?.auth?.state).toBe('authorized');
    await expect
      .poll(() =>
        JSON.stringify({
          refreshCount: fixture.refreshCount,
          unauthorizedCount: fixture.unauthorizedCount,
          errors: fixture.errors,
          requests: fixture.requests.slice(-8),
        })
      )
      .toContain('"refreshCount":1');
    await expect
      .poll(async () => {
        const tools = await first!.page.evaluate(async (name) => {
          return window.electronAPI?.mcp?.discoverTools(name);
        }, SERVER_NAME);
        return Array.isArray(tools) ? tools.map((tool) => tool.name) : [];
      })
      .toContain('oauth_echo');
    expect(fixture.refreshCount).toBe(1);
    expect(await openedUrls(first.app)).toHaveLength(1);

    const encryptedBeforeRestart = await readFile(
      join(userDataDir, 'mcp-oauth-vault.json'),
      'utf8'
    );
    expect(encryptedBeforeRestart).toContain(originalRef);
    expect(encryptedBeforeRestart).not.toMatch(
      /packaged-access|packaged-refresh|packaged-fixture-code/i
    );

    await first.cleanup();
    first = undefined;
    restarted = await launchElectronApp({
      userDataDir,
      env: { NODE_EXTRA_CA_CERTS: certificate.certificatePath },
    });
    await installOpenerCapture(restarted.app, true);
    await expect.poll(async () => (await connection(restarted!.page))?.status).toBe('connected');
    await expect
      .poll(async () => (await connection(restarted!.page))?.server.tools?.map((tool) => tool.name))
      .toContain('oauth_echo');
    expect(await openedUrls(restarted.app)).toEqual([]);
    expect(fixture.refreshCount).toBe(1);

    const cleared = await restarted.page.evaluate(async (name) => {
      return window.electronAPI?.mcp?.clearOAuth(name);
    }, SERVER_NAME);
    expect(cleared).toEqual({ ok: true, localDeleted: true, remoteRevoked: false });
    const rotatedRef = await settingsCredentialRef(userDataDir);
    expect(rotatedRef).not.toBe(originalRef);
    const encryptedAfterClear = JSON.parse(
      await readFile(join(userDataDir, 'mcp-oauth-vault.json'), 'utf8')
    ) as { records: Record<string, unknown> };
    expect(encryptedAfterClear.records).not.toHaveProperty(originalRef);
    await expect.poll(async () => (await connection(restarted!.page))?.status).toBe('disconnected');
    // Cross the settings watcher echo window to catch a late overwrite after clearOAuth.
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    expect((await connection(restarted.page))?.status).toBe('disconnected');
    await expect
      .poll(async () => (await connection(restarted!.page))?.auth?.state)
      .toBe('auth-required');
    expect(fixture.errors).toEqual([]);
  } finally {
    await first?.cleanup();
    await restarted?.cleanup();
    await fixture.close();
    await rm(root, { recursive: true, force: true });
  }
});
