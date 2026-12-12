import { createHash, timingSafeEqual } from 'node:crypto';
import { resourceUrlFromServerUrl } from '@modelcontextprotocol/client';
import type {
  OAuthClientInformationContext,
  OAuthClientMetadata,
  OAuthClientProvider,
  OAuthDiscoveryState,
  StoredOAuthClientInformation,
  StoredOAuthTokens,
} from '@modelcontextprotocol/client';
import type { OAuthVault, OAuthVaultRecord } from './oauth-vault';

export function canonicalizeOAuthResource(value: string | URL): string {
  const url = new URL(value);
  if (url.username || url.password)
    throw new Error('OAuth resource URL cannot contain credentials.');
  if (
    url.protocol !== 'https:' &&
    !(url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname))
  ) {
    throw new Error('OAuth resource must use HTTPS or a loopback HTTP endpoint.');
  }
  return resourceUrlFromServerUrl(url).href;
}

export function validateOAuthIssuer(value: string | URL): string {
  const exact = typeof value === 'string' ? value : value.href;
  const url = new URL(value);
  if (url.username || url.password || url.hash || url.search)
    throw new Error('OAuth issuer is invalid.');
  const loopback = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) {
    throw new Error('OAuth issuer must use a secure HTTPS endpoint.');
  }
  return exact;
}

export function constantTimeStateMatches(expected: string, received: string | undefined): boolean {
  if (!received) return false;
  const expectedDigest = createHash('sha256').update(expected).digest();
  const receivedDigest = createHash('sha256').update(received).digest();
  return timingSafeEqual(expectedDigest, receivedDigest) && expected.length === received.length;
}

function issuerFromContext(ctx?: OAuthClientInformationContext): string | undefined {
  return ctx?.issuer ? validateOAuthIssuer(ctx.issuer) : undefined;
}

function requireStampedIssuer(
  value: { issuer?: string },
  ctx?: OAuthClientInformationContext
): string {
  const issuer = issuerFromContext(ctx) ?? value.issuer;
  if (!issuer) throw new Error('OAuth SDK credential is missing its validated issuer binding.');
  return validateOAuthIssuer(issuer);
}

export interface NativeOAuthProviderOptions {
  credentialRef: string;
  resource: string;
  redirectUrl?: string;
  vault: OAuthVault;
  onAuthorization: (url: URL, record: OAuthVaultRecord) => Promise<void>;
}

export class NativeOAuthClientProvider implements OAuthClientProvider {
  readonly redirectUrl: string | undefined;
  readonly clientMetadata: OAuthClientMetadata;
  private readonly credentialRef: string;
  private readonly resource: string;
  private readonly vault: OAuthVault;
  private readonly onAuthorization: NativeOAuthProviderOptions['onAuthorization'];

  constructor(options: NativeOAuthProviderOptions) {
    this.credentialRef = options.credentialRef;
    this.resource = canonicalizeOAuthResource(options.resource);
    this.redirectUrl = options.redirectUrl;
    this.vault = options.vault;
    this.onAuthorization = options.onAuthorization;
    this.clientMetadata = {
      client_name: 'Oria',
      client_uri: 'https://github.com/Audrey-cn/Oria',
      redirect_uris: [this.redirectUrl ?? 'http://127.0.0.1/'],
      ...(this.redirectUrl
        ? { grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'] }
        : {}),
      token_endpoint_auth_method: 'none',
    };
  }

  private async requireRecord(): Promise<OAuthVaultRecord> {
    const record = await this.vault.read(this.credentialRef);
    if (!record || record.resource !== this.resource)
      throw new Error('OAuth credential binding is unavailable.');
    return record;
  }

  async state(): Promise<string> {
    const record = await this.requireRecord();
    if (!record.flow?.state) throw new Error('OAuth state is unavailable.');
    return record.flow.state;
  }

  async clientInformation(
    ctx?: OAuthClientInformationContext
  ): Promise<StoredOAuthClientInformation | undefined> {
    const issuer = issuerFromContext(ctx);
    if (!issuer) return undefined;
    return (await this.requireRecord()).issuers[issuer]?.client;
  }

  async saveClientInformation(
    value: StoredOAuthClientInformation,
    ctx?: OAuthClientInformationContext
  ): Promise<void> {
    const issuer = requireStampedIssuer(value, ctx);
    const record = await this.requireRecord();
    record.issuers[issuer] = { ...record.issuers[issuer], client: value };
    record.activeIssuer = issuer;
    record.updatedAt = new Date().toISOString();
    await this.vault.write(record);
  }

  async tokens(ctx?: OAuthClientInformationContext): Promise<StoredOAuthTokens | undefined> {
    const record = await this.requireRecord();
    const issuer = issuerFromContext(ctx) ?? record.activeIssuer;
    return issuer ? record.issuers[issuer]?.tokens : undefined;
  }

  async saveTokens(tokens: StoredOAuthTokens, ctx?: OAuthClientInformationContext): Promise<void> {
    const issuer = requireStampedIssuer(tokens, ctx);
    const record = await this.requireRecord();
    record.issuers[issuer] = {
      ...record.issuers[issuer],
      tokens,
      tokenSavedAt: new Date().toISOString(),
    };
    record.activeIssuer = issuer;
    record.updatedAt = new Date().toISOString();
    await this.vault.write(record);
  }

  async redirectToAuthorization(url: URL): Promise<void> {
    await this.onAuthorization(url, await this.requireRecord());
  }

  async saveCodeVerifier(codeVerifier: string): Promise<void> {
    const record = await this.requireRecord();
    if (!record.flow) throw new Error('OAuth flow is unavailable.');
    record.flow.codeVerifier = codeVerifier;
    record.updatedAt = new Date().toISOString();
    await this.vault.write(record);
  }

  async codeVerifier(): Promise<string> {
    const record = await this.requireRecord();
    if (!record.flow?.codeVerifier) throw new Error('OAuth PKCE verifier is unavailable.');
    return record.flow.codeVerifier;
  }

  async saveDiscoveryState(discovery: OAuthDiscoveryState): Promise<void> {
    const issuer = validateOAuthIssuer(
      discovery.authorizationServerMetadata?.issuer ?? discovery.authorizationServerUrl
    );
    const record = await this.requireRecord();
    if (record.activeIssuer && record.activeIssuer !== issuer) {
      throw new Error('OAuth issuer binding changed; clear authorization before retrying.');
    }
    record.discovery = discovery;
    record.activeIssuer = issuer;
    record.issuers[issuer] ??= {};
    record.updatedAt = new Date().toISOString();
    await this.vault.write(record);
  }

  async discoveryState(): Promise<OAuthDiscoveryState | undefined> {
    return (await this.requireRecord()).discovery;
  }

  async saveResourceUrl(resourceUrl: string): Promise<void> {
    if (canonicalizeOAuthResource(resourceUrl) !== this.resource)
      throw new Error('OAuth resource binding changed.');
  }

  async resourceUrl(): Promise<string> {
    return this.resource;
  }

  async invalidateCredentials(
    scope: 'all' | 'client' | 'tokens' | 'verifier' | 'discovery'
  ): Promise<void> {
    const record = await this.requireRecord();
    if (scope === 'all') {
      record.issuers = {};
      record.activeIssuer = undefined;
      record.flow = undefined;
      record.discovery = undefined;
    } else if (scope === 'verifier') {
      if (record.flow) record.flow.codeVerifier = undefined;
    } else if (scope === 'discovery') {
      record.discovery = undefined;
    } else {
      for (const credentials of Object.values(record.issuers)) delete credentials[scope];
    }
    record.updatedAt = new Date().toISOString();
    await this.vault.write(record);
  }
}
