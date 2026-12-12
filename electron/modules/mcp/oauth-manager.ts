import { randomBytes, randomUUID } from 'node:crypto';
import { shell } from 'electron';
import {
  auth,
  StreamableHTTPClientTransport,
  type AuthResult,
  type AuthProvider,
  type OAuthClientProvider,
} from '@modelcontextprotocol/client';
import { OAuthCallbackBroker } from './oauth-callback-broker';
import {
  canonicalizeOAuthResource,
  constantTimeStateMatches,
  NativeOAuthClientProvider,
} from './oauth-provider';
import { mcpOAuthVault, type OAuthVault, type OAuthVaultRecord } from './oauth-vault';
import type { SanitizedMcpAuthState } from './types';

const FLOW_TTL_MS = 5 * 60_000;
// SDK v2 treats a provider without redirectUrl as a non-interactive client-credentials flow.
// This sentinel selects the refresh-token branch only; the preflight below prevents discovery or
// authorization fallback, and onAuthorization always rejects without opening a browser.
const BACKGROUND_REDIRECT_SENTINEL = 'http://127.0.0.1/';

class OAuthInteractionRequiredError extends Error {
  readonly code = 'interaction_required';
}

interface FlowTransport {
  finishAuth(searchParams: URLSearchParams): Promise<void>;
  close(): Promise<void>;
}

interface ActiveOAuthFlow {
  epoch: string;
  credentialRef: string;
  resource: string;
  state: string;
  broker: OAuthCallbackBroker;
  transport?: FlowTransport;
  expiresAt: string;
  deadline?: ReturnType<typeof setTimeout>;
}

export interface McpOAuthManagerOptions {
  vault?: OAuthVault;
  openExternal?: (url: string) => Promise<void>;
  runAuth?: (provider: OAuthClientProvider, serverUrl: string) => Promise<AuthResult>;
  createTransport?: (url: URL, provider: OAuthClientProvider) => FlowTransport;
  now?: () => number;
  flowTtlMs?: number;
}

function publicState(
  state: SanitizedMcpAuthState['state'],
  options: Pick<SanitizedMcpAuthState, 'expiresAt' | 'errorCode'> = {}
): SanitizedMcpAuthState {
  const canCancel = ['discovering', 'awaiting-callback', 'exchanging'].includes(state);
  return {
    state,
    canAuthorize: ['auth-required', 'authorized', 'cancelled', 'expired', 'error'].includes(state),
    canCancel,
    canClear: ['authorized', 'refreshing', 'auth-required', 'error'].includes(state),
    ...options,
  };
}

function endpointIdentity(url: URL): string {
  return `${url.protocol}//${url.host}${url.pathname}`;
}

function hasSingleParam(url: URL, name: string, expected: string): boolean {
  const values = url.searchParams.getAll(name);
  return values.length === 1 && values[0] === expected;
}

function hasExactFixedQuery(discovered: URL, authorizationUrl: URL): boolean {
  const names = new Set(discovered.searchParams.keys());
  for (const name of names) {
    const expected = discovered.searchParams.getAll(name).sort();
    const received = authorizationUrl.searchParams.getAll(name).sort();
    if (
      expected.length !== received.length ||
      expected.some((value, index) => value !== received[index])
    ) {
      return false;
    }
  }
  return true;
}

export function assertGuardedAuthorizationUrl(
  authorizationUrl: URL,
  record: OAuthVaultRecord,
  redirectUrl: string,
  expectedState: string
): void {
  if (
    authorizationUrl.protocol !== 'https:' ||
    authorizationUrl.username ||
    authorizationUrl.password ||
    authorizationUrl.hash ||
    authorizationUrl.href.length > 8_192
  ) {
    throw new Error('OAuth authorization URL failed the secure opener policy.');
  }
  const metadata = record.discovery?.authorizationServerMetadata;
  if (!metadata?.authorization_endpoint)
    throw new Error('OAuth authorization endpoint was not discovered.');
  const discovered = new URL(metadata.authorization_endpoint);
  if (
    discovered.protocol !== 'https:' ||
    endpointIdentity(discovered) !== endpointIdentity(authorizationUrl)
  ) {
    throw new Error('OAuth authorization endpoint does not match validated discovery.');
  }
  if (!hasExactFixedQuery(discovered, authorizationUrl)) {
    throw new Error('OAuth authorization endpoint fixed parameters were not preserved.');
  }
  const params = authorizationUrl.searchParams;
  if (
    !hasSingleParam(authorizationUrl, 'response_type', 'code') ||
    !hasSingleParam(authorizationUrl, 'redirect_uri', redirectUrl) ||
    !hasSingleParam(authorizationUrl, 'state', expectedState) ||
    !hasSingleParam(authorizationUrl, 'resource', record.resource) ||
    !hasSingleParam(authorizationUrl, 'code_challenge_method', 'S256') ||
    (params.get('code_challenge')?.length ?? 0) < 43
  ) {
    throw new Error('OAuth authorization request failed binding validation.');
  }
}

export class McpOAuthManager {
  private readonly vault: OAuthVault;
  private readonly openExternal: (url: string) => Promise<void>;
  private readonly runAuth: NonNullable<McpOAuthManagerOptions['runAuth']>;
  private readonly createTransport: NonNullable<McpOAuthManagerOptions['createTransport']>;
  private readonly now: () => number;
  private readonly flowTtlMs: number;
  private readonly states = new Map<string, SanitizedMcpAuthState>();
  private readonly activeFlows = new Map<string, ActiveOAuthFlow>();
  private readonly flowEpochs = new Map<string, string>();
  private readonly listeners = new Set<
    (credentialRef: string, state: SanitizedMcpAuthState) => void
  >();
  private readonly refreshes = new Map<string, Promise<void>>();

  constructor(options: McpOAuthManagerOptions = {}) {
    this.vault = options.vault ?? mcpOAuthVault;
    this.openExternal =
      options.openExternal ?? (async (url) => void (await shell.openExternal(url)));
    this.runAuth = options.runAuth ?? ((provider, serverUrl) => auth(provider, { serverUrl }));
    this.createTransport =
      options.createTransport ??
      ((url, provider) => new StreamableHTTPClientTransport(url, { authProvider: provider }));
    this.now = options.now ?? Date.now;
    this.flowTtlMs = options.flowTtlMs ?? FLOW_TTL_MS;
  }

  createCredentialRef(): string {
    return randomUUID();
  }

  onStatusChanged(
    listener: (credentialRef: string, state: SanitizedMcpAuthState) => void
  ): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private setState(credentialRef: string, state: SanitizedMcpAuthState): void {
    this.states.set(credentialRef, state);
    for (const listener of this.listeners) listener(credentialRef, state);
  }

  getSanitizedState(credentialRef: string): SanitizedMcpAuthState {
    return this.states.get(credentialRef) ?? publicState('auth-required');
  }

  markAuthorized(credentialRef: string): void {
    this.setState(credentialRef, publicState('authorized'));
  }

  markAuthRequired(credentialRef: string): void {
    this.setState(credentialRef, publicState('auth-required'));
  }

  markError(credentialRef: string, errorCode = 'oauth_failed'): void {
    const allowed = ['secure_storage_unavailable', 'oauth_failed', 'network_error'];
    this.setState(
      credentialRef,
      publicState('error', { errorCode: allowed.includes(errorCode) ? errorCode : 'oauth_failed' })
    );
  }

  isInteractionRequired(error: unknown): boolean {
    return error instanceof OAuthInteractionRequiredError;
  }

  createBackgroundAuthProvider(credentialRef: string, serverUrl: string): AuthProvider {
    const resource = canonicalizeOAuthResource(serverUrl);
    const provider = new NativeOAuthClientProvider({
      credentialRef,
      resource,
      redirectUrl: BACKGROUND_REDIRECT_SENTINEL,
      vault: this.vault,
      onAuthorization: async () => {
        this.markAuthRequired(credentialRef);
        throw new OAuthInteractionRequiredError(
          'Interactive OAuth requires an explicit user gesture.'
        );
      },
    });
    return {
      token: async () => {
        const record = await this.vault.read(credentialRef);
        if (!record) {
          this.markAuthRequired(credentialRef);
          return undefined;
        }
        return (await provider.tokens())?.access_token;
      },
      onUnauthorized: async () => {
        const record = await this.vault.read(credentialRef);
        const issuer = record?.activeIssuer;
        const credentials = issuer ? record?.issuers[issuer] : undefined;
        if (
          !record ||
          record.resource !== resource ||
          !record.discovery ||
          !issuer ||
          !credentials?.client ||
          !credentials.tokens?.refresh_token
        ) {
          this.markAuthRequired(credentialRef);
          throw new OAuthInteractionRequiredError(
            'Interactive OAuth requires an explicit user gesture.'
          );
        }
        await this.runBackgroundRefresh(credentialRef, async () => {
          const result = await this.runAuth(provider, resource);
          if (result !== 'AUTHORIZED') throw new OAuthInteractionRequiredError();
        });
      },
    };
  }

  async runBackgroundRefresh(credentialRef: string, refresh: () => Promise<void>): Promise<void> {
    const existing = this.refreshes.get(credentialRef);
    if (existing) return existing;
    this.setState(credentialRef, publicState('refreshing'));
    const current = refresh()
      .then(() => this.markAuthorized(credentialRef))
      .catch((error) => {
        this.markAuthRequired(credentialRef);
        throw error;
      })
      .finally(() => this.refreshes.delete(credentialRef));
    this.refreshes.set(credentialRef, current);
    return current;
  }

  async startOAuthFlow(
    serverName: string,
    serverUrl: string,
    credentialRef: string,
    onAuthorized: () => Promise<void>
  ): Promise<void> {
    void serverName;
    const epoch = randomUUID();
    this.flowEpochs.set(credentialRef, epoch);
    let resource!: string;
    let state!: string;
    let expiresAt!: string;
    try {
      await this.cancelActiveFlow(credentialRef, false);
      this.assertCurrentEpoch(credentialRef, epoch);
      resource = canonicalizeOAuthResource(serverUrl);
      const current = await this.vault.read(credentialRef);
      if (current && current.resource !== resource) {
        throw new Error('OAuth credential resource binding changed.');
      }

      state = randomBytes(32).toString('base64url');
      const createdAt = new Date(this.now()).toISOString();
      expiresAt = new Date(this.now() + this.flowTtlMs).toISOString();
      const record: OAuthVaultRecord = {
        ...(current ?? {
          version: 1,
          credentialRef,
          resource,
          issuers: {},
          updatedAt: createdAt,
        }),
        flow: { state, createdAt, expiresAt },
        updatedAt: createdAt,
      };
      await this.vault.write(record);
      this.assertCurrentEpoch(credentialRef, epoch);
    } catch (error) {
      if (this.flowEpochs.get(credentialRef) === epoch) this.flowEpochs.delete(credentialRef);
      throw error;
    }

    let transport: FlowTransport | undefined;
    let brokerStarted = false;
    let keepFlow = false;
    const broker = new OAuthCallbackBroker({
      expectedState: state,
      ttlMs: this.flowTtlMs,
      onExpired: async () => {
        await this.terminateFlow(credentialRef, epoch, 'expired');
      },
      complete: async (searchParams) => {
        if (!this.isCurrentFlow(credentialRef, epoch)) {
          throw new Error('OAuth flow was superseded or cancelled.');
        }
        const fresh = await this.vault.read(credentialRef);
        if (
          !fresh?.flow ||
          fresh.flow.consumedAt ||
          Date.parse(fresh.flow.expiresAt) <= this.now() ||
          !constantTimeStateMatches(state, fresh.flow.state) ||
          !this.isCurrentFlow(credentialRef, epoch)
        ) {
          throw new Error('OAuth callback state has expired or was already consumed.');
        }
        // Broker has already compared state in constant time. Persist consumption before SDK exchange.
        fresh.flow.consumedAt = new Date(this.now()).toISOString();
        fresh.updatedAt = fresh.flow.consumedAt;
        await this.vault.write(fresh);
        if (!this.isCurrentFlow(credentialRef, epoch)) {
          throw new Error('OAuth flow was superseded or cancelled.');
        }
        this.setState(credentialRef, publicState('exchanging', { expiresAt }));
        try {
          if (!transport) throw new Error('OAuth transport is unavailable.');
          await transport.finishAuth(searchParams);
          const completed = this.claimFlow(credentialRef, epoch);
          if (!completed) throw new Error('OAuth flow was superseded or cancelled.');
          // Commit the terminal state synchronously with the successful claim.
          // Cleanup and reconnect may await, but cancellation must no longer see
          // an exchange state that it can overwrite after finishAuth succeeded.
          this.markAuthorized(credentialRef);
          await completed.transport?.close().catch(() => undefined);
          await this.clearDurableFlow(credentialRef, state);
          await onAuthorized();
        } catch (error) {
          const failed = this.claimFlow(credentialRef, epoch);
          if (failed) {
            await failed.transport?.close().catch(() => undefined);
            await this.clearDurableFlow(credentialRef, state);
            this.markError(credentialRef);
          }
          throw error;
        }
      },
    });
    let gesturePermit = true;
    try {
      const redirect = await broker.start();
      brokerStarted = true;
      this.assertCurrentEpoch(credentialRef, epoch);
      const provider = new NativeOAuthClientProvider({
        credentialRef,
        resource,
        redirectUrl: redirect.href,
        vault: this.vault,
        onAuthorization: async (authorizationUrl, latest) => {
          if (!gesturePermit || !this.isCurrentFlow(credentialRef, epoch)) {
            throw new Error('OAuth flow was superseded or cancelled.');
          }
          assertGuardedAuthorizationUrl(authorizationUrl, latest, redirect.href, state);
          this.setState(credentialRef, publicState('awaiting-callback', { expiresAt }));
          await this.openExternal(authorizationUrl.href);
        },
      });
      const active: ActiveOAuthFlow = {
        epoch,
        credentialRef,
        resource,
        state,
        broker,
        expiresAt,
      };
      this.activeFlows.set(credentialRef, active);
      active.deadline = setTimeout(
        () => {
          void this.terminateFlow(credentialRef, epoch, 'expired');
        },
        Math.max(0, Date.parse(expiresAt) - this.now())
      );
      active.deadline.unref?.();
      transport = this.createTransport(new URL(resource), provider);
      active.transport = transport;
      this.setState(credentialRef, publicState('discovering', { expiresAt }));
      const result = await this.runAuth(provider, resource);
      gesturePermit = false;
      if (!this.isCurrentFlow(credentialRef, epoch)) {
        throw new Error('OAuth flow was superseded or cancelled.');
      }
      if (result === 'AUTHORIZED') {
        const completed = this.claimFlow(credentialRef, epoch);
        if (!completed) throw new Error('OAuth flow was superseded or cancelled.');
        this.markAuthorized(credentialRef);
        await this.closeFlowResources(completed);
        await this.clearDurableFlow(credentialRef, state);
        await onAuthorized();
      } else if (this.getSanitizedState(credentialRef).state !== 'awaiting-callback') {
        throw new Error('OAuth flow redirected without a validated authorization request.');
      } else {
        keepFlow = true;
      }
    } catch (error) {
      gesturePermit = false;
      const failed = this.claimFlow(credentialRef, epoch);
      if (failed) {
        await this.closeFlowResources(failed);
        await this.clearDurableFlow(credentialRef, state);
        this.markError(credentialRef);
      } else if (this.flowEpochs.get(credentialRef) === epoch) {
        this.flowEpochs.delete(credentialRef);
        if (brokerStarted) await broker.cancel().catch(() => undefined);
        await transport?.close().catch(() => undefined);
        await this.clearDurableFlow(credentialRef, state);
        this.markError(credentialRef);
      }
      throw error;
    } finally {
      gesturePermit = false;
      if (!keepFlow && this.isCurrentFlow(credentialRef, epoch)) {
        const unfinished = this.claimFlow(credentialRef, epoch);
        if (unfinished) await this.closeFlowResources(unfinished);
      }
    }
  }

  async cancelOAuth(credentialRef: string, publish = true): Promise<void> {
    this.flowEpochs.delete(credentialRef);
    await this.cancelActiveFlow(credentialRef, publish);
  }

  private async cancelActiveFlow(credentialRef: string, publish: boolean): Promise<void> {
    const flow = this.activeFlows.get(credentialRef);
    if (flow) this.activeFlows.delete(credentialRef);
    if (flow?.deadline) clearTimeout(flow.deadline);
    if (flow) await this.closeFlowResources(flow);
    const record = await this.vault.read(credentialRef).catch(() => undefined);
    let clearedDurableFlow = false;
    if (record?.flow) {
      record.flow = undefined;
      record.updatedAt = new Date(this.now()).toISOString();
      await this.vault.write(record);
      clearedDurableFlow = true;
    }
    if (
      publish &&
      (flow || clearedDurableFlow) &&
      this.getSanitizedState(credentialRef).state !== 'authorized'
    ) {
      this.setState(credentialRef, publicState('cancelled'));
    }
  }

  private assertCurrentEpoch(credentialRef: string, epoch: string): void {
    if (this.flowEpochs.get(credentialRef) !== epoch) {
      throw new Error('OAuth flow was superseded or cancelled.');
    }
  }

  private isCurrentFlow(credentialRef: string, epoch: string): boolean {
    const flow = this.activeFlows.get(credentialRef);
    return this.flowEpochs.get(credentialRef) === epoch && flow?.epoch === epoch;
  }

  private claimFlow(credentialRef: string, epoch: string): ActiveOAuthFlow | undefined {
    if (!this.isCurrentFlow(credentialRef, epoch)) return undefined;
    const flow = this.activeFlows.get(credentialRef);
    this.activeFlows.delete(credentialRef);
    if (this.flowEpochs.get(credentialRef) === epoch) this.flowEpochs.delete(credentialRef);
    if (flow?.deadline) clearTimeout(flow.deadline);
    return flow;
  }

  private async closeFlowResources(flow: ActiveOAuthFlow): Promise<void> {
    await flow.broker.cancel().catch(() => undefined);
    await flow.transport?.close().catch(() => undefined);
  }

  private async clearDurableFlow(credentialRef: string, expectedState: string): Promise<void> {
    const record = await this.vault.read(credentialRef).catch(() => undefined);
    if (!record?.flow || !constantTimeStateMatches(expectedState, record.flow.state)) return;
    record.flow = undefined;
    record.updatedAt = new Date(this.now()).toISOString();
    await this.vault.write(record).catch(() => undefined);
  }

  private async terminateFlow(
    credentialRef: string,
    epoch: string,
    terminal: 'expired'
  ): Promise<void> {
    const flow = this.claimFlow(credentialRef, epoch);
    if (!flow) return;
    await this.closeFlowResources(flow);
    await this.clearDurableFlow(credentialRef, flow.state);
    this.setState(credentialRef, publicState(terminal));
  }

  async clearServerAuth(
    credentialRef: string
  ): Promise<{ localDeleted: boolean; remoteRevoked: false }> {
    await this.cancelOAuth(credentialRef, false);
    const localDeleted = await this.vault.delete(credentialRef);
    this.markAuthRequired(credentialRef);
    return { localDeleted, remoteRevoked: false };
  }

  async snapshotEncrypted(credentialRef: string) {
    return this.vault.snapshotEncrypted(credentialRef);
  }

  async restoreEncrypted(
    credentialRef: string,
    snapshot: NonNullable<Awaited<ReturnType<OAuthVault['snapshotEncrypted']>>>
  ): Promise<void> {
    await this.vault.restoreEncrypted(credentialRef, snapshot);
  }
}

export const mcpOAuthManager = new McpOAuthManager();
