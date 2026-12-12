import type { ConnectorAccountOwner, ConnectorAccountStore } from './account-store';
import type { ConnectorErrorCode, ConnectorRuntimeStatus } from '../../shared/connector-snapshot';
import type { ConnectorProviderAdapter } from './provider-adapter';

export interface TrustedAppOwner extends ConnectorAccountOwner {
  pluginId: string;
}

export interface TrustedAppAdapter {
  readonly appKey: string;
  readonly trustedOwner: TrustedAppOwner;
  readonly provider: ConnectorProviderAdapter;
  readonly lifecycle: 'status-only';
}

export interface ConnectorAppStatusProjection {
  status: ConnectorRuntimeStatus;
  accountState: 'not-required' | 'required' | 'authorized' | 'expired';
  errorCode?: ConnectorErrorCode;
}

const SAFE_ID = /^[a-z0-9][a-z0-9.-]{0,127}$/;
const HASH_PATTERN = /^[a-f0-9]{64}$/;
const OWNER_PATTERN = /^owner_[a-f0-9]{64}$/;

export function createTrustedAppAdapter(input: TrustedAppAdapter): TrustedAppAdapter {
  if (
    !SAFE_ID.test(input.appKey) ||
    !SAFE_ID.test(input.trustedOwner.pluginId) ||
    !OWNER_PATTERN.test(input.trustedOwner.ownerId) ||
    !HASH_PATTERN.test(input.trustedOwner.packageDigest) ||
    !HASH_PATTERN.test(input.trustedOwner.declarationDigest) ||
    input.lifecycle !== 'status-only'
  ) {
    throw new TypeError('Trusted App adapter identity is invalid.');
  }
  return Object.freeze({
    appKey: input.appKey,
    trustedOwner: Object.freeze({ ...input.trustedOwner }),
    provider: input.provider,
    lifecycle: 'status-only',
  });
}

function exactOwner(left: TrustedAppOwner, right: TrustedAppOwner): boolean {
  return (
    left.ownerId === right.ownerId &&
    left.pluginId === right.pluginId &&
    left.packageDigest === right.packageDigest &&
    left.declarationDigest === right.declarationDigest
  );
}

/** Main-only registry and status projection. It intentionally exposes no execution or OAuth API. */
export class ConnectorAppAdapterService {
  private readonly adapters: readonly TrustedAppAdapter[];

  constructor(
    private readonly accounts: ConnectorAccountStore,
    adapters: readonly TrustedAppAdapter[] = []
  ) {
    const keys = adapters.map(
      (adapter) =>
        `${adapter.trustedOwner.ownerId}\0${adapter.trustedOwner.packageDigest}\0${adapter.trustedOwner.declarationDigest}\0${adapter.appKey}`
    );
    if (new Set(keys).size !== keys.length) throw new TypeError('Duplicate trusted App adapter.');
    this.adapters = Object.freeze(adapters.map(createTrustedAppAdapter));
  }

  bindSelectedAccount(owner: TrustedAppOwner, appKey: string, accountId: string): void {
    const adapter = this.resolve(owner, appKey);
    if (!adapter) throw new Error('Trusted App adapter is unavailable.');
    this.accounts.bindSelectedAccount({ owner, appKey, accountId, provider: adapter.provider });
  }

  project(owner: TrustedAppOwner, appKey: string): ConnectorAppStatusProjection {
    const adapter = this.resolve(owner, appKey);
    if (!adapter) {
      return {
        status: 'needs-setup',
        accountState: 'not-required',
        errorCode: 'adapter_unavailable',
      };
    }
    const binding = this.accounts.lookupBinding(owner, appKey);
    if (!binding) return { status: 'needs-setup', accountState: 'required' };
    const account = this.accounts.getAccount(binding.accountId);
    if (!account) return { status: 'needs-setup', accountState: 'required' };
    const validation = adapter.provider.validateBinding(account);
    if (!validation.valid) {
      return { status: 'needs-setup', accountState: validation.accountState };
    }
    return {
      status: 'needs-setup',
      accountState: 'authorized',
      errorCode: 'adapter_unavailable',
    };
  }

  removeOwnerBindings(ownerId: TrustedAppOwner['ownerId']): number {
    return this.accounts.removeOwnerBindings(ownerId);
  }

  snapshotAccounts() {
    return this.accounts.snapshot();
  }

  restoreAccountsIfVersion(
    snapshot: ReturnType<ConnectorAccountStore['snapshot']>,
    expectedCurrentStoreVersion: number
  ): void {
    this.accounts.restore(snapshot, expectedCurrentStoreVersion);
  }

  flush(): void {
    this.accounts.flush();
  }

  private resolve(owner: TrustedAppOwner, appKey: string): TrustedAppAdapter | undefined {
    return this.adapters.find(
      (adapter) => adapter.appKey === appKey && exactOwner(adapter.trustedOwner, owner)
    );
  }
}
