import { mkdtemp } from 'node:fs/promises';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type {
  AuthResult,
  OAuthClientProvider,
  OAuthDiscoveryState,
} from '@modelcontextprotocol/client';
import { describe, expect, it, vi } from 'vitest';
import {
  assertGuardedAuthorizationUrl,
  McpOAuthManager,
} from '../../electron/modules/mcp/oauth-manager';
import { OAuthVault, type OAuthVaultRecord } from '../../electron/modules/mcp/oauth-vault';

function testVault(path: string) {
  return new OAuthVault({
    path,
    platform: 'darwin',
    crypto: {
      isAsyncEncryptionAvailable: async () => true,
      encryptStringAsync: async (value) => Buffer.from(value),
      decryptStringAsync: async (value) => ({ result: value.toString(), shouldReEncrypt: false }),
      getSelectedStorageBackend: () => 'unknown',
    },
  });
}

function callback(url: URL): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = request(url, (response) => {
      response.resume();
      response.on('end', () => resolve(response.statusCode ?? 0));
    });
    req.on('error', reject);
    req.end();
  });
}

describe('MCP OAuth manager', () => {
  it('uses the SDK provider contract, guards the opener, consumes callback, and reconnects fresh', async () => {
    const root = await mkdtemp(join(tmpdir(), 'newcc-oauth-manager-'));
    const vault = testVault(join(root, 'vault.json'));
    const opened: string[] = [];
    const finishAuth = vi.fn(async (params: URLSearchParams) => {
      expect(params.get('iss')).toBe('https://auth.example.test/');
    });
    const reconnect = vi.fn(async () => undefined);
    const manager = new McpOAuthManager({
      vault,
      openExternal: async (url) => void opened.push(url),
      createTransport: () => ({ finishAuth, close: vi.fn(async () => undefined) }),
      runAuth: async (provider: OAuthClientProvider) => {
        const discovery: OAuthDiscoveryState = {
          authorizationServerUrl: 'https://auth.example.test/',
          authorizationServerMetadata: {
            issuer: 'https://auth.example.test/',
            authorization_endpoint: 'https://auth.example.test/authorize',
            token_endpoint: 'https://auth.example.test/token',
            code_challenge_methods_supported: ['S256'],
          },
        };
        await provider.saveDiscoveryState?.(discovery);
        await provider.saveCodeVerifier('v'.repeat(48));
        const state = await provider.state?.();
        const redirectUrl = String(provider.redirectUrl);
        await provider.redirectToAuthorization(
          new URL(
            `https://auth.example.test/authorize?response_type=code&redirect_uri=${encodeURIComponent(redirectUrl)}&state=${state}&resource=${encodeURIComponent('https://mcp.example.test/mcp')}&code_challenge=${'c'.repeat(43)}&code_challenge_method=S256`
          )
        );
        return 'REDIRECT';
      },
    });
    const ref = manager.createCredentialRef();
    await manager.startOAuthFlow('linear', 'https://mcp.example.test/mcp', ref, reconnect);
    expect(opened).toHaveLength(1);
    expect(manager.getSanitizedState(ref)).toMatchObject({
      state: 'awaiting-callback',
      canCancel: true,
    });
    const redirect = new URL(new URL(opened[0]!).searchParams.get('redirect_uri')!);
    redirect.search = new URLSearchParams({
      code: 'authorization-code',
      state: new URL(opened[0]!).searchParams.get('state')!,
      iss: 'https://auth.example.test/',
    }).toString();
    expect(await callback(redirect)).toBe(200);
    expect(finishAuth).toHaveBeenCalledTimes(1);
    expect(reconnect).toHaveBeenCalledTimes(1);
    expect(manager.getSanitizedState(ref)).toMatchObject({ state: 'authorized', canClear: true });
  });

  it('rejects authorization URLs that are not HTTPS, discovered, state-bound and PKCE S256', () => {
    const record = {
      version: 1,
      credentialRef: 'ref',
      resource: 'https://mcp.example.test/mcp',
      issuers: {},
      discovery: {
        authorizationServerUrl: 'https://auth.example.test/',
        authorizationServerMetadata: {
          issuer: 'https://auth.example.test/',
          authorization_endpoint: 'https://auth.example.test/authorize',
        },
      },
      updatedAt: new Date().toISOString(),
    } satisfies OAuthVaultRecord;
    expect(() =>
      assertGuardedAuthorizationUrl(
        new URL('http://auth.example.test/authorize?state=expected'),
        record,
        'http://127.0.0.1:1234/oauth/callback/id',
        'expected'
      )
    ).toThrow(/secure opener policy/i);

    const fixedQueryRecord = {
      ...record,
      discovery: {
        ...record.discovery,
        authorizationServerMetadata: {
          ...record.discovery.authorizationServerMetadata,
          authorization_endpoint: 'https://auth.example.test/authorize?audience=fixed',
        },
      },
    } satisfies OAuthVaultRecord;
    expect(() =>
      assertGuardedAuthorizationUrl(
        new URL(
          `https://auth.example.test/authorize?response_type=code&redirect_uri=${encodeURIComponent('http://127.0.0.1:1234/oauth/callback/id')}&state=expected&resource=${encodeURIComponent(record.resource)}&code_challenge=${'c'.repeat(43)}&code_challenge_method=S256`
        ),
        fixedQueryRecord,
        'http://127.0.0.1:1234/oauth/callback/id',
        'expected'
      )
    ).toThrow(/fixed parameters/i);

    const required =
      `response_type=code&redirect_uri=${encodeURIComponent('http://127.0.0.1:1234/oauth/callback/id')}` +
      `&state=expected&resource=${encodeURIComponent(record.resource)}` +
      `&code_challenge=${'c'.repeat(43)}&code_challenge_method=S256`;
    expect(() =>
      assertGuardedAuthorizationUrl(
        new URL(`https://auth.example.test/authorize?audience=fixed&audience=extra&${required}`),
        fixedQueryRecord,
        'http://127.0.0.1:1234/oauth/callback/id',
        'expected'
      )
    ).toThrow(/fixed parameters/i);

    const repeatedFixedQueryRecord = {
      ...record,
      discovery: {
        ...record.discovery,
        authorizationServerMetadata: {
          ...record.discovery.authorizationServerMetadata,
          authorization_endpoint:
            'https://auth.example.test/authorize?audience=fixed&audience=fixed',
        },
      },
    } satisfies OAuthVaultRecord;
    expect(() =>
      assertGuardedAuthorizationUrl(
        new URL(`https://auth.example.test/authorize?audience=fixed&${required}`),
        repeatedFixedQueryRecord,
        'http://127.0.0.1:1234/oauth/callback/id',
        'expected'
      )
    ).toThrow(/fixed parameters/i);
  });

  it('cleans the broker and durable flow when transport construction throws', async () => {
    const vault = testVault(
      join(await mkdtemp(join(tmpdir(), 'newcc-oauth-constructor-failure-')), 'vault.json')
    );
    const ref = '11111111-1111-4111-8111-111111111111';
    const runAuth = vi.fn();
    const manager = new McpOAuthManager({
      vault,
      runAuth,
      createTransport: () => {
        throw new Error('transport construction failed');
      },
    });

    await expect(
      manager.startOAuthFlow('linear', 'https://mcp.example.test/mcp', ref, async () => undefined)
    ).rejects.toThrow(/transport construction failed/i);
    expect(runAuth).not.toHaveBeenCalled();
    expect((await vault.read(ref))?.flow).toBeUndefined();
    expect(manager.getSanitizedState(ref)).toMatchObject({
      state: 'error',
      errorCode: 'oauth_failed',
    });
  });

  it('keeps cancellation terminal when finishAuth resolves after cancel', async () => {
    const vault = testVault(
      join(await mkdtemp(join(tmpdir(), 'newcc-oauth-cancel-race-')), 'vault.json')
    );
    const opened: string[] = [];
    let finishStarted!: () => void;
    let releaseFinish!: () => void;
    const started = new Promise<void>((resolve) => (finishStarted = resolve));
    const finishAuth = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          releaseFinish = resolve;
          finishStarted();
        })
    );
    const close = vi.fn(async () => undefined);
    const onAuthorized = vi.fn(async () => undefined);
    const manager = new McpOAuthManager({
      vault,
      openExternal: async (url) => void opened.push(url),
      createTransport: () => ({ finishAuth, close }),
      runAuth: async (provider) => {
        await provider.saveDiscoveryState?.({
          authorizationServerUrl: 'https://auth.example.test/',
          authorizationServerMetadata: {
            issuer: 'https://auth.example.test/',
            authorization_endpoint: 'https://auth.example.test/authorize',
          },
        });
        const state = await provider.state?.();
        await provider.saveCodeVerifier('v'.repeat(48));
        await provider.redirectToAuthorization(
          new URL(
            `https://auth.example.test/authorize?response_type=code&redirect_uri=${encodeURIComponent(String(provider.redirectUrl))}&state=${state}&resource=${encodeURIComponent('https://mcp.example.test/mcp')}&code_challenge=${'c'.repeat(43)}&code_challenge_method=S256`
          )
        );
        return 'REDIRECT';
      },
    });
    const ref = manager.createCredentialRef();
    await manager.startOAuthFlow('linear', 'https://mcp.example.test/mcp', ref, onAuthorized);
    const redirect = new URL(new URL(opened[0]!).searchParams.get('redirect_uri')!);
    redirect.search = new URLSearchParams({
      code: 'authorization-code',
      state: new URL(opened[0]!).searchParams.get('state')!,
      iss: 'https://auth.example.test/',
    }).toString();
    const response = callback(redirect).then(
      (status) => String(status),
      () => 'closed'
    );
    await started;

    await manager.cancelOAuth(ref);
    const callbackStatus = await Promise.race([
      response,
      new Promise<string>((resolve) => setTimeout(() => resolve('timeout'), 250)),
    ]);
    releaseFinish();

    expect(callbackStatus).toBe('closed');
    expect(onAuthorized).not.toHaveBeenCalled();
    expect(manager.getSanitizedState(ref).state).toBe('cancelled');
    expect((await vault.read(ref))?.flow).toBeUndefined();
  });

  it('commits authorized before deferred transport cleanup so a late cancel cannot overwrite it', async () => {
    const vault = testVault(
      join(await mkdtemp(join(tmpdir(), 'newcc-oauth-close-cancel-race-')), 'vault.json')
    );
    const opened: string[] = [];
    let closeStarted!: () => void;
    let releaseClose!: () => void;
    const started = new Promise<void>((resolve) => (closeStarted = resolve));
    const close = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          releaseClose = resolve;
          closeStarted();
        })
    );
    const onAuthorized = vi.fn(async () => undefined);
    const manager = new McpOAuthManager({
      vault,
      openExternal: async (url) => void opened.push(url),
      createTransport: () => ({ finishAuth: vi.fn(async () => undefined), close }),
      runAuth: async (provider) => {
        await provider.saveDiscoveryState?.({
          authorizationServerUrl: 'https://auth.example.test/',
          authorizationServerMetadata: {
            issuer: 'https://auth.example.test/',
            authorization_endpoint: 'https://auth.example.test/authorize',
          },
        });
        const state = await provider.state?.();
        await provider.saveCodeVerifier('v'.repeat(48));
        await provider.redirectToAuthorization(
          new URL(
            `https://auth.example.test/authorize?response_type=code&redirect_uri=${encodeURIComponent(String(provider.redirectUrl))}&state=${state}&resource=${encodeURIComponent('https://mcp.example.test/mcp')}&code_challenge=${'c'.repeat(43)}&code_challenge_method=S256`
          )
        );
        return 'REDIRECT';
      },
    });
    const ref = manager.createCredentialRef();
    await manager.startOAuthFlow('linear', 'https://mcp.example.test/mcp', ref, onAuthorized);
    const redirect = new URL(new URL(opened[0]!).searchParams.get('redirect_uri')!);
    redirect.search = new URLSearchParams({
      code: 'authorization-code',
      state: new URL(opened[0]!).searchParams.get('state')!,
    }).toString();
    const response = callback(redirect);
    await started;

    expect(manager.getSanitizedState(ref).state).toBe('authorized');
    await manager.cancelOAuth(ref);
    expect(manager.getSanitizedState(ref).state).toBe('authorized');
    releaseClose();

    expect(await response).toBe(200);
    expect(onAuthorized).toHaveBeenCalledTimes(1);
    expect(manager.getSanitizedState(ref).state).toBe('authorized');
  });

  it('keeps the exchange under the flow TTL and never authorizes after expiry', async () => {
    const vault = testVault(
      join(await mkdtemp(join(tmpdir(), 'newcc-oauth-exchange-expiry-')), 'vault.json')
    );
    const opened: string[] = [];
    let finishStarted!: () => void;
    let releaseFinish!: () => void;
    const started = new Promise<void>((resolve) => (finishStarted = resolve));
    const onAuthorized = vi.fn(async () => undefined);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const manager = new McpOAuthManager({
        vault,
        flowTtlMs: 60_000,
        openExternal: async (url) => void opened.push(url),
        createTransport: () => ({
          finishAuth: () =>
            new Promise<void>((resolve) => {
              releaseFinish = resolve;
              finishStarted();
            }),
          close: vi.fn(async () => undefined),
        }),
        runAuth: async (provider) => {
          await provider.saveDiscoveryState?.({
            authorizationServerUrl: 'https://auth.example.test/',
            authorizationServerMetadata: {
              issuer: 'https://auth.example.test/',
              authorization_endpoint: 'https://auth.example.test/authorize',
            },
          });
          const state = await provider.state?.();
          await provider.saveCodeVerifier('v'.repeat(48));
          await provider.redirectToAuthorization(
            new URL(
              `https://auth.example.test/authorize?response_type=code&redirect_uri=${encodeURIComponent(String(provider.redirectUrl))}&state=${state}&resource=${encodeURIComponent('https://mcp.example.test/mcp')}&code_challenge=${'c'.repeat(43)}&code_challenge_method=S256`
            )
          );
          return 'REDIRECT';
        },
      });
      const ref = manager.createCredentialRef();
      const expired = new Promise<void>((resolve) => {
        manager.onStatusChanged((changedRef, state) => {
          if (changedRef === ref && state.state === 'expired') resolve();
        });
      });
      await manager.startOAuthFlow('linear', 'https://mcp.example.test/mcp', ref, onAuthorized);
      const redirect = new URL(new URL(opened[0]!).searchParams.get('redirect_uri')!);
      redirect.search = new URLSearchParams({
        code: 'authorization-code',
        state: new URL(opened[0]!).searchParams.get('state')!,
      }).toString();
      const response = callback(redirect).then(
        (status) => String(status),
        () => 'closed'
      );
      await started;
      expect(vi.getTimerCount()).toBeGreaterThan(0);
      await vi.runAllTimersAsync();
      await expired;
      const stateAtDeadline = manager.getSanitizedState(ref).state;
      releaseFinish();

      expect(stateAtDeadline).toBe('expired');
      expect(await response).toBe('closed');
      expect(onAuthorized).not.toHaveBeenCalled();
      expect(manager.getSanitizedState(ref).state).toBe('expired');
    } finally {
      vi.useRealTimers();
    }
  });

  it('rejects an old callback when durable flow state was replaced', async () => {
    const vault = testVault(
      join(await mkdtemp(join(tmpdir(), 'newcc-oauth-stale-callback-')), 'vault.json')
    );
    const opened: string[] = [];
    const finishAuth = vi.fn(async () => undefined);
    const manager = new McpOAuthManager({
      vault,
      openExternal: async (url) => void opened.push(url),
      createTransport: () => ({ finishAuth, close: vi.fn(async () => undefined) }),
      runAuth: async (provider) => {
        await provider.saveDiscoveryState?.({
          authorizationServerUrl: 'https://auth.example.test/',
          authorizationServerMetadata: {
            issuer: 'https://auth.example.test/',
            authorization_endpoint: 'https://auth.example.test/authorize',
          },
        });
        const state = await provider.state?.();
        await provider.saveCodeVerifier('v'.repeat(48));
        await provider.redirectToAuthorization(
          new URL(
            `https://auth.example.test/authorize?response_type=code&redirect_uri=${encodeURIComponent(String(provider.redirectUrl))}&state=${state}&resource=${encodeURIComponent('https://mcp.example.test/mcp')}&code_challenge=${'c'.repeat(43)}&code_challenge_method=S256`
          )
        );
        return 'REDIRECT';
      },
    });
    const ref = manager.createCredentialRef();
    await manager.startOAuthFlow(
      'linear',
      'https://mcp.example.test/mcp',
      ref,
      async () => undefined
    );
    const oldState = new URL(opened[0]!).searchParams.get('state')!;
    const stored = (await vault.read(ref))!;
    stored.flow = {
      state: 'replacement-state',
      createdAt: stored.flow!.createdAt,
      expiresAt: stored.flow!.expiresAt,
    };
    await vault.write(stored);

    const redirect = new URL(new URL(opened[0]!).searchParams.get('redirect_uri')!);
    redirect.search = new URLSearchParams({ code: 'old-code', state: oldState }).toString();

    expect(await callback(redirect)).toBe(400);
    expect(finishAuth).not.toHaveBeenCalled();
    const replacementFlow = (await vault.read(ref))?.flow;
    expect(replacementFlow?.state).toBe('replacement-state');
    expect(replacementFlow).not.toHaveProperty('consumedAt');
  });

  it('invalidates a superseded initiate epoch before it can open a browser', async () => {
    const vault = testVault(
      join(await mkdtemp(join(tmpdir(), 'newcc-oauth-double-initiate-')), 'vault.json')
    );
    const providers: OAuthClientProvider[] = [];
    const releases: Array<(result: AuthResult) => void> = [];
    const opened: string[] = [];
    const manager = new McpOAuthManager({
      vault,
      openExternal: async (url) => void opened.push(url),
      createTransport: () => ({
        finishAuth: vi.fn(async () => undefined),
        close: vi.fn(async () => undefined),
      }),
      runAuth: (provider) => {
        providers.push(provider);
        return new Promise<AuthResult>((resolve) => releases.push(resolve));
      },
    });
    const ref = manager.createCredentialRef();
    const first = manager.startOAuthFlow(
      'linear',
      'https://mcp.example.test/mcp',
      ref,
      async () => undefined
    );
    await vi.waitFor(() => expect(providers).toHaveLength(1));
    const firstState = (await vault.read(ref))!.flow!.state;
    const second = manager.startOAuthFlow(
      'linear',
      'https://mcp.example.test/mcp',
      ref,
      async () => undefined
    );
    await vi.waitFor(() => expect(providers).toHaveLength(2));

    const redirectProvider = async (provider: OAuthClientProvider, stateOverride?: string) => {
      await provider.saveDiscoveryState?.({
        authorizationServerUrl: 'https://auth.example.test/',
        authorizationServerMetadata: {
          issuer: 'https://auth.example.test/',
          authorization_endpoint: 'https://auth.example.test/authorize',
        },
      });
      const state = stateOverride ?? (await provider.state?.());
      await provider.saveCodeVerifier('v'.repeat(48));
      await provider.redirectToAuthorization(
        new URL(
          `https://auth.example.test/authorize?response_type=code&redirect_uri=${encodeURIComponent(String(provider.redirectUrl))}&state=${state}&resource=${encodeURIComponent('https://mcp.example.test/mcp')}&code_challenge=${'c'.repeat(43)}&code_challenge_method=S256`
        )
      );
    };

    await expect(redirectProvider(providers[0]!, firstState)).rejects.toThrow(
      /superseded|cancelled/i
    );
    releases[0]!('REDIRECT');
    await expect(first).rejects.toThrow(/superseded|cancelled/i);

    await redirectProvider(providers[1]!);
    releases[1]!('REDIRECT');
    await second;
    expect(opened).toHaveLength(1);
    expect(manager.getSanitizedState(ref).state).toBe('awaiting-callback');
    await manager.cancelOAuth(ref);
  });

  it('singleflights background refresh and never uses an authorization opener', async () => {
    const vault = testVault(
      join(await mkdtemp(join(tmpdir(), 'newcc-oauth-refresh-')), 'vault.json')
    );
    const openExternal = vi.fn(async () => undefined);
    const manager = new McpOAuthManager({ vault, openExternal });
    let release!: () => void;
    const refresh = vi.fn(() => new Promise<void>((resolve) => (release = resolve)));
    const one = manager.runBackgroundRefresh('ref', refresh);
    const two = manager.runBackgroundRefresh('ref', refresh);
    expect(refresh).toHaveBeenCalledTimes(1);
    release();
    await Promise.all([one, two]);
    expect(openExternal).not.toHaveBeenCalled();
    expect(manager.getSanitizedState('ref').state).toBe('authorized');
  });

  it('does not turn an authorized durable record into cancelled when no flow is active', async () => {
    const vault = testVault(
      join(await mkdtemp(join(tmpdir(), 'newcc-oauth-cancel-idle-')), 'vault.json')
    );
    const ref = '11111111-1111-4111-8111-111111111111';
    await vault.write({
      version: 1,
      credentialRef: ref,
      resource: 'https://mcp.example.test/mcp',
      issuers: {},
      updatedAt: new Date().toISOString(),
    });
    const manager = new McpOAuthManager({ vault });
    manager.markAuthorized(ref);

    await manager.cancelOAuth(ref);

    expect(manager.getSanitizedState(ref).state).toBe('authorized');
  });

  it('keeps authorized terminal when direct cancel arrives while onAuthorized is pending', async () => {
    const vault = testVault(
      join(await mkdtemp(join(tmpdir(), 'newcc-oauth-authorized-cancel-race-')), 'vault.json')
    );
    const opened: string[] = [];
    let reconnectStarted!: () => void;
    let releaseReconnect!: () => void;
    const started = new Promise<void>((resolve) => (reconnectStarted = resolve));
    const onAuthorized = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          releaseReconnect = resolve;
          reconnectStarted();
        })
    );
    const manager = new McpOAuthManager({
      vault,
      openExternal: async (url) => void opened.push(url),
      createTransport: () => ({
        finishAuth: vi.fn(async () => undefined),
        close: vi.fn(async () => undefined),
      }),
      runAuth: async (provider) => {
        await provider.saveDiscoveryState?.({
          authorizationServerUrl: 'https://auth.example.test/',
          authorizationServerMetadata: {
            issuer: 'https://auth.example.test/',
            authorization_endpoint: 'https://auth.example.test/authorize',
          },
        });
        const state = await provider.state?.();
        await provider.saveCodeVerifier('v'.repeat(48));
        await provider.redirectToAuthorization(
          new URL(
            `https://auth.example.test/authorize?response_type=code&redirect_uri=${encodeURIComponent(String(provider.redirectUrl))}&state=${state}&resource=${encodeURIComponent('https://mcp.example.test/mcp')}&code_challenge=${'c'.repeat(43)}&code_challenge_method=S256`
          )
        );
        return 'REDIRECT';
      },
    });
    const ref = manager.createCredentialRef();
    await manager.startOAuthFlow('linear', 'https://mcp.example.test/mcp', ref, onAuthorized);
    const redirect = new URL(new URL(opened[0]!).searchParams.get('redirect_uri')!);
    redirect.search = new URLSearchParams({
      code: 'authorization-code',
      state: new URL(opened[0]!).searchParams.get('state')!,
    }).toString();
    const response = callback(redirect);
    await started;

    expect(manager.getSanitizedState(ref).state).toBe('authorized');
    await manager.cancelOAuth(ref);
    expect(manager.getSanitizedState(ref).state).toBe('authorized');
    releaseReconnect();
    expect(await response).toBe(200);
    expect(onAuthorized).toHaveBeenCalledTimes(1);
  });

  it('preflights durable refresh credentials, rotates tokens once for concurrent 401s, and never opens a browser', async () => {
    const vault = testVault(
      join(await mkdtemp(join(tmpdir(), 'newcc-oauth-rotation-')), 'vault.json')
    );
    const ref = '11111111-1111-4111-8111-111111111111';
    const issuer = 'https://auth.example.test/';
    await vault.write({
      version: 1,
      credentialRef: ref,
      resource: 'https://mcp.example.test/mcp',
      activeIssuer: issuer,
      discovery: {
        authorizationServerUrl: issuer,
        authorizationServerMetadata: {
          issuer,
          authorization_endpoint: `${issuer}authorize`,
          token_endpoint: `${issuer}token`,
        },
      },
      issuers: {
        [issuer]: {
          client: {
            client_id: 'newcc-client',
            redirect_uris: ['http://127.0.0.1/callback'],
            token_endpoint_auth_method: 'none',
            issuer,
          },
          tokens: {
            access_token: 'old-access',
            token_type: 'bearer',
            refresh_token: 'old-refresh',
            issuer,
          },
        },
      },
      updatedAt: new Date().toISOString(),
    });
    const openExternal = vi.fn(async () => undefined);
    let release!: () => void;
    const runAuth = vi.fn(
      (provider: OAuthClientProvider) =>
        new Promise<'AUTHORIZED'>((resolve) => {
          release = () => {
            void provider
              .saveTokens(
                {
                  access_token: 'rotated-access',
                  token_type: 'bearer',
                  refresh_token: 'rotated-refresh',
                  issuer,
                },
                { issuer }
              )
              .then(() => resolve('AUTHORIZED'));
          };
        })
    );
    const manager = new McpOAuthManager({ vault, openExternal, runAuth });
    const background = manager.createBackgroundAuthProvider(ref, 'https://mcp.example.test/mcp');
    expect(await background.token()).toBe('old-access');
    const one = background.onUnauthorized!({} as never);
    const two = background.onUnauthorized!({} as never);
    await vi.waitFor(() => expect(runAuth).toHaveBeenCalledTimes(1));
    expect(vi.mocked(runAuth).mock.calls[0]?.[0].redirectUrl).toBe('http://127.0.0.1/');
    expect(manager.getSanitizedState(ref).state).toBe('refreshing');
    release();
    await Promise.all([one, two]);
    expect(await background.token()).toBe('rotated-access');
    expect((await vault.read(ref))?.issuers[issuer]?.tokens?.refresh_token).toBe('rotated-refresh');
    expect(openExternal).not.toHaveBeenCalled();
  });

  it('short-circuits background auth before SDK discovery/DCR when refresh prerequisites are missing', async () => {
    const vault = testVault(
      join(await mkdtemp(join(tmpdir(), 'newcc-oauth-preflight-')), 'vault.json')
    );
    const ref = '11111111-1111-4111-8111-111111111111';
    await vault.write({
      version: 1,
      credentialRef: ref,
      resource: 'https://mcp.example.test/mcp',
      issuers: {},
      updatedAt: new Date().toISOString(),
    });
    const runAuth = vi.fn();
    const openExternal = vi.fn();
    const manager = new McpOAuthManager({ vault, runAuth, openExternal });
    const background = manager.createBackgroundAuthProvider(ref, 'https://mcp.example.test/mcp');
    await expect(background.onUnauthorized!({} as never)).rejects.toThrow(/explicit user gesture/i);
    expect(runAuth).not.toHaveBeenCalled();
    expect(openExternal).not.toHaveBeenCalled();
    expect(manager.getSanitizedState(ref).state).toBe('auth-required');
  });

  it('expires by closing the temporary transport and erasing flow state', async () => {
    const vault = testVault(
      join(await mkdtemp(join(tmpdir(), 'newcc-oauth-expiry-')), 'vault.json')
    );
    const close = vi.fn(async () => undefined);
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    vi.setSystemTime(new Date('2026-07-30T00:00:00.000Z'));
    try {
      const manager = new McpOAuthManager({
        vault,
        flowTtlMs: 60_000,
        openExternal: async () => undefined,
        createTransport: () => ({ finishAuth: vi.fn(), close }),
        runAuth: async (provider) => {
          await provider.saveDiscoveryState?.({
            authorizationServerUrl: 'https://auth.example.test/',
            authorizationServerMetadata: {
              issuer: 'https://auth.example.test/',
              authorization_endpoint: 'https://auth.example.test/authorize',
            },
          });
          const state = await provider.state?.();
          await provider.saveCodeVerifier('v'.repeat(48));
          await provider.redirectToAuthorization(
            new URL(
              `https://auth.example.test/authorize?response_type=code&redirect_uri=${encodeURIComponent(String(provider.redirectUrl))}&state=${state}&resource=${encodeURIComponent('https://mcp.example.test/mcp')}&code_challenge=${'c'.repeat(43)}&code_challenge_method=S256`
            )
          );
          return 'REDIRECT';
        },
      });
      const ref = manager.createCredentialRef();
      await manager.startOAuthFlow(
        'linear',
        'https://mcp.example.test/mcp',
        ref,
        async () => undefined
      );
      expect(manager.getSanitizedState(ref).state).toBe('awaiting-callback');
      const expired = new Promise<void>((resolve) => {
        manager.onStatusChanged((changedRef, state) => {
          if (changedRef === ref && state.state === 'expired') resolve();
        });
      });

      await vi.advanceTimersByTimeAsync(60_001);
      await expired;

      expect(close).toHaveBeenCalledTimes(1);
      expect((await vault.read(ref))?.flow).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });
});
