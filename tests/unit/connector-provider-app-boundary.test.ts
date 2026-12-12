import { createHash } from 'node:crypto';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ConnectorAccountStore,
  type ConnectorAccountOwner,
} from '@electron/modules/connectors/account-store';
import {
  ConnectorAppAdapterService,
  createTrustedAppAdapter,
} from '@electron/modules/connectors/app-adapter';
import { createFixedProviderAdapter } from '@electron/modules/connectors/provider-adapter';
import {
  ConnectorBroker,
  ConnectorDeactivationRollbackError,
} from '@electron/modules/connectors/connector-broker';
import { ConnectorStore } from '@electron/modules/connectors/connector-store';
import { ApprovedStdioPolicy } from '@electron/modules/connectors/approved-stdio-policy';
import type { ConnectorOwner } from '@electron/modules/connectors/types';
import { serializeConnectorSnapshot } from '@electron/shared/connector-snapshot';
import { projectConnectorSnapshotRows } from '@/features/plugin-management/model/connector-presenter';

const roots: string[] = [];

function accountStore(): ConnectorAccountStore {
  const root = mkdtempSync(join(tmpdir(), 'newcc-app-boundary-'));
  roots.push(root);
  return new ConnectorAccountStore(join(root, 'connector-accounts.json'));
}

function owner(overrides: Partial<ConnectorAccountOwner & { pluginId: string }> = {}) {
  return {
    ownerId:
      'owner_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' as ConnectorAccountOwner['ownerId'],
    pluginId: 'fixture-plugin',
    packageDigest: 'a'.repeat(64),
    declarationDigest: 'b'.repeat(64),
    ...overrides,
  };
}

function connectorOwner(identity: ReturnType<typeof owner>, enabled = true): ConnectorOwner {
  return {
    ...identity,
    packageRoot: '/managed/fixture',
    enabled,
    inventory: {
      schemaVersion: 1,
      provenance: {
        ...identity,
        installedVersion: '1.0.0',
        sourceKind: 'local',
        installationKind: 'local-path',
      },
      packageEntries: [],
      declarations: [{ kind: 'app', key: 'workspace', support: 'unsupported' }],
    },
  };
}

function mixedConnectorOwner(
  root: string,
  identity: ReturnType<typeof owner>,
  enabled = true
): ConnectorOwner {
  const executable = join(root, 'bin', 'connector');
  mkdirSync(join(root, 'bin'), { recursive: true });
  const bytes = Buffer.from('#!/bin/sh\nexit 0\n');
  writeFileSync(executable, bytes, { mode: 0o700 });
  chmodSync(executable, 0o700);
  return {
    ...identity,
    packageRoot: root,
    enabled,
    inventory: {
      schemaVersion: 1,
      provenance: {
        ...identity,
        installedVersion: '1.0.0',
        sourceKind: 'local',
        installationKind: 'local-path',
      },
      packageEntries: [
        {
          path: 'bin/connector',
          kind: 'regular-file',
          executable: true,
          byteLength: bytes.length,
          byteDigest: createHash('sha256').update(bytes).digest('hex'),
        },
      ],
      declarations: [
        { kind: 'app', key: 'workspace', support: 'unsupported' },
        {
          kind: 'mcp',
          key: 'main',
          transport: 'stdio',
          runtime: {
            executable: 'managed-package',
            relativeExecutable: 'bin/connector',
            args: ['--stdio'],
          },
          requiredComponents: [],
        },
      ],
    },
  };
}

function inertRuntime() {
  return {
    upsert: vi.fn(),
    connect: vi.fn(),
    remove: vi.fn(async () => undefined),
    observe: vi.fn(() => undefined),
    onChanged: vi.fn(() => () => undefined),
    leaseTool: vi.fn(),
    callLease: vi.fn(),
    agentToolName: vi.fn(),
    revokeOwner: vi.fn(),
    list: vi.fn(() => []),
  };
}

const provider = createFixedProviderAdapter({
  providerKey: 'trusted-fixture',
  resource: 'https://api.trusted.test/',
  issuer: 'https://auth.trusted.test/',
  requiredScopes: ['documents.read'],
});

afterEach(() => {
  while (roots.length > 0) rmSync(roots.pop()!, { recursive: true, force: true });
});

describe('trusted-provider App boundary', () => {
  it('does not resolve an arbitrary plugin declaration that copies provider/resource/issuer/credential fields', () => {
    const service = new ConnectorAppAdapterService(accountStore(), [
      createTrustedAppAdapter({
        appKey: 'workspace',
        trustedOwner: owner(),
        provider,
        lifecycle: 'status-only',
      }),
    ]);
    const forgedManifest = {
      kind: 'app',
      key: 'workspace',
      providerKey: 'trusted-fixture',
      resource: 'https://api.trusted.test/',
      issuer: 'https://auth.trusted.test/',
      credentialRef: 'secret-ref',
      accountId: 'secret-account',
    };
    const attacker = owner({
      ownerId:
        'owner_cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc' as ConnectorAccountOwner['ownerId'],
      pluginId: 'slack',
      packageDigest: 'c'.repeat(64),
      declarationDigest: 'd'.repeat(64),
    });

    expect(service.project(attacker, forgedManifest.key)).toEqual({
      status: 'needs-setup',
      accountState: 'not-required',
      errorCode: 'adapter_unavailable',
    });
    expect(JSON.stringify(service.project(attacker, forgedManifest.key))).not.toMatch(
      /providerKey|resource|issuer|credentialRef|accountId|secret-ref|trusted-fixture/i
    );
  });

  it('projects required, expired and authorized account state while keeping the status-only App unavailable', () => {
    const store = accountStore();
    const trustedOwner = owner();
    const service = new ConnectorAppAdapterService(store, [
      createTrustedAppAdapter({
        appKey: 'workspace',
        trustedOwner,
        provider,
        lifecycle: 'status-only',
      }),
    ]);

    expect(service.project(trustedOwner, 'workspace')).toEqual({
      status: 'needs-setup',
      accountState: 'required',
    });
    const expired = store.createAccount({
      provider: provider.definition,
      credentialRef: '99999999-9999-4999-8999-999999999999',
      grantedScopes: provider.definition.requiredScopes,
      state: 'expired',
    });
    service.bindSelectedAccount(trustedOwner, 'workspace', expired.accountId);
    expect(service.project(trustedOwner, 'workspace')).toEqual({
      status: 'needs-setup',
      accountState: 'expired',
    });

    store.removeOwnerBindings(trustedOwner.ownerId);
    const authorized = store.createAccount({
      provider: provider.definition,
      credentialRef: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      grantedScopes: provider.definition.requiredScopes,
      state: 'authorized',
    });
    service.bindSelectedAccount(trustedOwner, 'workspace', authorized.accountId);
    expect(service.project(trustedOwner, 'workspace')).toEqual({
      status: 'needs-setup',
      accountState: 'authorized',
      errorCode: 'adapter_unavailable',
    });
  });

  it('redacts account/provider internals through DTO serialization and the safe presenter', () => {
    const serialized = serializeConnectorSnapshot({
      epoch: '12345678-1234-4123-8123-123456789abc',
      revision: 1,
      entries: [
        {
          entryId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
          pluginId: 'fixture-plugin',
          kind: 'app',
          status: 'needs-setup',
          requiredComponents: [],
          accountState: 'authorized',
          errorCode: 'adapter_unavailable',
          accountId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
          credentialRef: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
          providerKey: 'trusted-fixture',
          resource: 'https://api.trusted.test/',
          issuer: 'https://auth.trusted.test/',
          scopes: ['documents.read'],
          token: 'provider-secret',
        },
      ],
    });
    const rows = projectConnectorSnapshotRows(serialized);
    const publicText = JSON.stringify({ serialized, rows });

    expect(publicText).not.toMatch(
      /accountId|credentialRef|providerKey|resource|issuer|scopes|token|provider-secret|trusted-fixture/
    );
    expect(rows[0]).toMatchObject({
      kind: 'app',
      statusLabel: 'Setup required',
      accountState: 'authorized',
    });
    expect(rows[0]).not.toHaveProperty('action');
    expect(publicText).not.toMatch(/Slack|Notion|Gmail|Drive/);
  });

  it('rejects impossible public account-state combinations', () => {
    expect(() =>
      serializeConnectorSnapshot({
        epoch: '12345678-1234-4123-8123-123456789abc',
        revision: 1,
        entries: [
          {
            entryId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
            pluginId: 'fixture-plugin',
            kind: 'mcp',
            status: 'needs-setup',
            requiredComponents: [],
            accountState: 'authorized',
          },
        ],
      })
    ).toThrow('account state');
  });

  it('projects trusted App account state through the broker and removes only successful disable/remove owner bindings', async () => {
    const root = mkdtempSync(join(tmpdir(), 'newcc-app-broker-'));
    roots.push(root);
    const accounts = new ConnectorAccountStore(join(root, 'connector-accounts.json'));
    const firstIdentity = owner();
    const secondIdentity = owner({
      ownerId:
        'owner_dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd' as ConnectorAccountOwner['ownerId'],
      pluginId: 'second-fixture',
      packageDigest: 'd'.repeat(64),
      declarationDigest: 'e'.repeat(64),
    });
    const apps = new ConnectorAppAdapterService(accounts, [
      createTrustedAppAdapter({
        appKey: 'workspace',
        trustedOwner: firstIdentity,
        provider,
        lifecycle: 'status-only',
      }),
      createTrustedAppAdapter({
        appKey: 'workspace',
        trustedOwner: secondIdentity,
        provider,
        lifecycle: 'status-only',
      }),
    ]);
    const account = accounts.createAccount({
      provider: provider.definition,
      credentialRef: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
      grantedScopes: provider.definition.requiredScopes,
      state: 'authorized',
    });
    apps.bindSelectedAccount(firstIdentity, 'workspace', account.accountId);
    apps.bindSelectedAccount(secondIdentity, 'workspace', account.accountId);
    const broker = new ConnectorBroker({
      store: new ConnectorStore(join(root, 'connector-broker.json')),
      runtimeRegistry: inertRuntime(),
      toolRegistration: { registerOwnerTools: vi.fn(), unregisterOwnerTools: vi.fn() },
      appAdapter: apps,
    });
    await broker.stage(connectorOwner(firstIdentity));
    await broker.stage(connectorOwner(secondIdentity));
    await broker.activate(firstIdentity.ownerId);
    await broker.activate(secondIdentity.ownerId);
    expect(broker.snapshot().entries).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          pluginId: 'fixture-plugin',
          accountState: 'authorized',
          status: 'needs-setup',
        }),
        expect.objectContaining({
          pluginId: 'second-fixture',
          accountState: 'authorized',
          status: 'needs-setup',
        }),
      ])
    );

    await broker.deactivate(firstIdentity.ownerId, 'disable');
    expect(accounts.lookupBinding(firstIdentity, 'workspace')).toBeUndefined();
    expect(accounts.lookupBinding(secondIdentity, 'workspace')).toBeDefined();
    expect(accounts.getAccount(account.accountId)).toBeDefined();
    await broker.deactivate(secondIdentity.ownerId, 'remove');
    expect(accounts.lookupBinding(secondIdentity, 'workspace')).toBeUndefined();
    expect(accounts.getAccount(account.accountId)).toBeDefined();
  });

  it('restores the old binding tuple when broker replacement fails', async () => {
    const root = mkdtempSync(join(tmpdir(), 'newcc-app-rollback-'));
    roots.push(root);
    const accounts = new ConnectorAccountStore(join(root, 'connector-accounts.json'));
    const identity = owner();
    const apps = new ConnectorAppAdapterService(accounts, [
      createTrustedAppAdapter({
        appKey: 'workspace',
        trustedOwner: identity,
        provider,
        lifecycle: 'status-only',
      }),
    ]);
    const account = accounts.createAccount({
      provider: provider.definition,
      credentialRef: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
      grantedScopes: provider.definition.requiredScopes,
      state: 'authorized',
    });
    apps.bindSelectedAccount(identity, 'workspace', account.accountId);
    const connectorStore = new ConnectorStore(join(root, 'connector-broker.json'));
    const broker = new ConnectorBroker({
      store: connectorStore,
      runtimeRegistry: inertRuntime(),
      toolRegistration: { registerOwnerTools: vi.fn(), unregisterOwnerTools: vi.fn() },
      appAdapter: apps,
    });
    await broker.stage(connectorOwner(identity));
    vi.spyOn(connectorStore, 'replace').mockImplementationOnce(() => {
      throw new Error('injected broker write failure');
    });
    const next = owner({
      ownerId:
        'owner_ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff' as ConnectorAccountOwner['ownerId'],
      packageDigest: 'f'.repeat(64),
      declarationDigest: 'c'.repeat(64),
    });
    await expect(broker.replace(identity.ownerId, connectorOwner(next))).rejects.toThrow(
      'broker write failure'
    );
    expect(accounts.lookupBinding(identity, 'workspace')).toBeDefined();
    expect(accounts.getAccount(account.accountId)).toBeDefined();
  });

  it('removes only the superseded owner binding after a successful digest-owner update', async () => {
    const root = mkdtempSync(join(tmpdir(), 'newcc-app-update-'));
    roots.push(root);
    const accounts = new ConnectorAccountStore(join(root, 'connector-accounts.json'));
    const previous = owner();
    const unrelated = owner({
      ownerId:
        'owner_9999999999999999999999999999999999999999999999999999999999999999' as ConnectorAccountOwner['ownerId'],
      pluginId: 'unrelated-fixture',
      packageDigest: '9'.repeat(64),
      declarationDigest: '8'.repeat(64),
    });
    const next = owner({
      ownerId:
        'owner_7777777777777777777777777777777777777777777777777777777777777777' as ConnectorAccountOwner['ownerId'],
      packageDigest: '7'.repeat(64),
      declarationDigest: '6'.repeat(64),
    });
    const apps = new ConnectorAppAdapterService(accounts, [
      createTrustedAppAdapter({
        appKey: 'workspace',
        trustedOwner: previous,
        provider,
        lifecycle: 'status-only',
      }),
      createTrustedAppAdapter({
        appKey: 'workspace',
        trustedOwner: unrelated,
        provider,
        lifecycle: 'status-only',
      }),
      createTrustedAppAdapter({
        appKey: 'workspace',
        trustedOwner: next,
        provider,
        lifecycle: 'status-only',
      }),
    ]);
    const account = accounts.createAccount({
      provider: provider.definition,
      credentialRef: '34343434-3434-4434-8434-343434343434',
      grantedScopes: provider.definition.requiredScopes,
      state: 'authorized',
    });
    apps.bindSelectedAccount(previous, 'workspace', account.accountId);
    apps.bindSelectedAccount(unrelated, 'workspace', account.accountId);
    const broker = new ConnectorBroker({
      store: new ConnectorStore(join(root, 'connector-broker.json')),
      runtimeRegistry: inertRuntime(),
      toolRegistration: { registerOwnerTools: vi.fn(), unregisterOwnerTools: vi.fn() },
      appAdapter: apps,
    });
    await broker.stage(connectorOwner(previous));
    await broker.stage(connectorOwner(unrelated));
    await broker.replace(previous.ownerId, connectorOwner(next), false);

    expect(accounts.lookupBinding(previous, 'workspace')).toBeUndefined();
    expect(accounts.lookupBinding(unrelated, 'workspace')).toBeDefined();
    expect(accounts.lookupBinding(next, 'workspace')).toBeUndefined();
    expect(accounts.getAccount(account.accountId)).toBeDefined();
  });

  it('restores bindings when a same-owner digest stage fails and drops stale bindings on rehydrate', async () => {
    const root = mkdtempSync(join(tmpdir(), 'newcc-app-stage-rollback-'));
    roots.push(root);
    const accounts = new ConnectorAccountStore(join(root, 'connector-accounts.json'));
    const identity = owner();
    const apps = new ConnectorAppAdapterService(accounts, [
      createTrustedAppAdapter({
        appKey: 'workspace',
        trustedOwner: identity,
        provider,
        lifecycle: 'status-only',
      }),
    ]);
    const account = accounts.createAccount({
      provider: provider.definition,
      credentialRef: '12121212-1212-4212-8212-121212121212',
      grantedScopes: provider.definition.requiredScopes,
      state: 'authorized',
    });
    apps.bindSelectedAccount(identity, 'workspace', account.accountId);
    const connectorPath = join(root, 'connector-broker.json');
    const firstStore = new ConnectorStore(connectorPath);
    const first = new ConnectorBroker({
      store: firstStore,
      runtimeRegistry: inertRuntime(),
      toolRegistration: { registerOwnerTools: vi.fn(), unregisterOwnerTools: vi.fn() },
      appAdapter: apps,
    });
    await first.stage(connectorOwner(identity));
    const changedIdentity = owner({
      packageDigest: 'c'.repeat(64),
      declarationDigest: 'd'.repeat(64),
    });
    vi.spyOn(firstStore, 'upsert').mockImplementationOnce(() => {
      throw new Error('injected stage failure');
    });
    await expect(first.stage(connectorOwner(changedIdentity))).rejects.toThrow('stage failure');
    expect(accounts.lookupBinding(identity, 'workspace')).toBeDefined();
    await first.shutdown();

    const restarted = new ConnectorBroker({
      store: new ConnectorStore(connectorPath),
      runtimeRegistry: inertRuntime(),
      toolRegistration: { registerOwnerTools: vi.fn(), unregisterOwnerTools: vi.fn() },
      appAdapter: apps,
      resolveOwner: async () => connectorOwner(changedIdentity),
    });
    await restarted.rehydrate();
    expect(accounts.lookupBinding(identity, 'workspace')).toBeUndefined();
    expect(accounts.forget(account.accountId)).toEqual({
      localDeleted: true,
      remoteRevoked: false,
    });
  });

  it.each(['missing', 'verification-failed'] as const)(
    'clears only terminally invalid owner bindings on %s rehydrate',
    async (failure) => {
      const root = mkdtempSync(join(tmpdir(), `newcc-app-rehydrate-${failure}-`));
      roots.push(root);
      const accounts = new ConnectorAccountStore(join(root, 'connector-accounts.json'));
      const invalidIdentity = owner();
      const otherIdentity = owner({
        ownerId:
          'owner_5656565656565656565656565656565656565656565656565656565656565656' as ConnectorAccountOwner['ownerId'],
        pluginId: 'other-fixture',
        packageDigest: '5'.repeat(64),
        declarationDigest: '6'.repeat(64),
      });
      const apps = new ConnectorAppAdapterService(accounts, [
        createTrustedAppAdapter({
          appKey: 'workspace',
          trustedOwner: invalidIdentity,
          provider,
          lifecycle: 'status-only',
        }),
        createTrustedAppAdapter({
          appKey: 'workspace',
          trustedOwner: otherIdentity,
          provider,
          lifecycle: 'status-only',
        }),
      ]);
      const staleAccount = accounts.createAccount({
        provider: provider.definition,
        credentialRef: '45454545-4545-4545-8545-454545454545',
        grantedScopes: provider.definition.requiredScopes,
        state: 'authorized',
      });
      const otherAccount = accounts.createAccount({
        provider: provider.definition,
        credentialRef: '46464646-4646-4646-8646-464646464646',
        grantedScopes: provider.definition.requiredScopes,
        state: 'authorized',
      });
      apps.bindSelectedAccount(invalidIdentity, 'workspace', staleAccount.accountId);
      apps.bindSelectedAccount(otherIdentity, 'workspace', otherAccount.accountId);
      const connectorPath = join(root, 'connector-broker.json');
      const first = new ConnectorBroker({
        store: new ConnectorStore(connectorPath),
        runtimeRegistry: inertRuntime(),
        toolRegistration: { registerOwnerTools: vi.fn(), unregisterOwnerTools: vi.fn() },
        appAdapter: apps,
      });
      await first.stage(connectorOwner(invalidIdentity));
      await first.stage(connectorOwner(otherIdentity));
      await first.shutdown();

      const restarted = new ConnectorBroker({
        store: new ConnectorStore(connectorPath),
        runtimeRegistry: inertRuntime(),
        toolRegistration: { registerOwnerTools: vi.fn(), unregisterOwnerTools: vi.fn() },
        appAdapter: apps,
        resolveOwner: async (ownerId) => {
          if (ownerId === invalidIdentity.ownerId && failure === 'missing') return undefined;
          return ownerId === invalidIdentity.ownerId
            ? connectorOwner(invalidIdentity)
            : connectorOwner(otherIdentity);
        },
        verifyOwner: async (resolved) => {
          if (resolved.ownerId === invalidIdentity.ownerId && failure === 'verification-failed') {
            throw new Error('tampered');
          }
        },
      });
      await restarted.rehydrate();

      expect(accounts.lookupBinding(invalidIdentity, 'workspace')).toBeUndefined();
      expect(accounts.lookupBinding(otherIdentity, 'workspace')).toBeDefined();
      expect(accounts.forget(staleAccount.accountId)).toEqual({
        localDeleted: true,
        remoteRevoked: false,
      });
      expect(accounts.getAccount(otherAccount.accountId)).toBeDefined();
    }
  );

  it('restores an App binding after a revoke-first disable transport failure and then rehydrates', async () => {
    const root = mkdtempSync(join(tmpdir(), 'newcc-app-disable-rollback-'));
    roots.push(root);
    const identity = owner();
    const fixture = mixedConnectorOwner(join(root, 'package'), identity);
    const accounts = new ConnectorAccountStore(join(root, 'connector-accounts.json'));
    const apps = new ConnectorAppAdapterService(accounts, [
      createTrustedAppAdapter({
        appKey: 'workspace',
        trustedOwner: identity,
        provider,
        lifecycle: 'status-only',
      }),
    ]);
    const account = accounts.createAccount({
      provider: provider.definition,
      credentialRef: '47474747-4747-4747-8747-474747474747',
      grantedScopes: provider.definition.requiredScopes,
      state: 'authorized',
    });
    apps.bindSelectedAccount(identity, 'workspace', account.accountId);
    let runtimeKey: unknown;
    let ownerGeneration = 0;
    const remove = vi.fn().mockRejectedValueOnce(new Error('transport close failed'));
    const revokeOwner = vi.fn();
    const runtime = {
      upsert: vi.fn(async (key: unknown, _config: unknown, options: { ownerGeneration: number }) => {
        runtimeKey = key;
        ownerGeneration = options.ownerGeneration;
      }),
      connect: vi.fn(async () => ({
        key: runtimeKey,
        displayName: 'fixture-plugin:main',
        generation: 1,
        ownerGeneration,
        connectionState: 'connected',
        discovery: 'succeeded',
        discoveryGeneration: 1,
        role: 'normal',
        connection: {
          server: {
            name: 'fixture-plugin:main',
            config: { type: 'stdio', command: '/redacted' },
            status: 'connected',
            tools: [],
          },
          client: null,
          transport: null,
          status: 'connected',
        },
      })),
      remove,
      observe: vi.fn(() => undefined),
      onChanged: vi.fn(() => () => undefined),
      leaseTool: vi.fn(),
      callLease: vi.fn(),
      agentToolName: vi.fn(),
      revokeOwner,
      list: vi.fn(() => []),
    };
    const broker = new ConnectorBroker({
      store: new ConnectorStore(join(root, 'connector-broker.json')),
      runtimeRegistry: runtime as never,
      toolRegistration: { registerOwnerTools: vi.fn(), unregisterOwnerTools: vi.fn() },
      appAdapter: apps,
      policy: new ApprovedStdioPolicy(),
      resolveOwner: async () => fixture,
    });
    await broker.stage(fixture);
    await broker.activate(identity.ownerId);

    await expect(broker.deactivate(identity.ownerId, 'disable')).rejects.toThrow(
      'transport close failed'
    );
    expect(revokeOwner).toHaveBeenCalled();
    expect(accounts.lookupBinding(identity, 'workspace')).toBeDefined();
    await broker.rehydrate();
    expect(accounts.lookupBinding(identity, 'workspace')).toBeDefined();
  });

  it('fails closed when disable transport and binding rollback both fail', async () => {
    const root = mkdtempSync(join(tmpdir(), 'newcc-app-disable-rollback-failure-'));
    roots.push(root);
    const identity = owner();
    const fixture = mixedConnectorOwner(join(root, 'package'), identity);
    const accounts = new ConnectorAccountStore(join(root, 'connector-accounts.json'));
    const apps = new ConnectorAppAdapterService(accounts, [
      createTrustedAppAdapter({
        appKey: 'workspace',
        trustedOwner: identity,
        provider,
        lifecycle: 'status-only',
      }),
    ]);
    const account = accounts.createAccount({
      provider: provider.definition,
      credentialRef: '48484848-4848-4848-8848-484848484848',
      grantedScopes: provider.definition.requiredScopes,
      state: 'authorized',
    });
    apps.bindSelectedAccount(identity, 'workspace', account.accountId);
    let runtimeKey: unknown;
    let ownerGeneration = 0;
    const runtime = {
      upsert: vi.fn(async (key: unknown, _config: unknown, options: { ownerGeneration: number }) => {
        runtimeKey = key;
        ownerGeneration = options.ownerGeneration;
      }),
      connect: vi.fn(async () => ({
        key: runtimeKey,
        displayName: 'fixture-plugin:main',
        generation: 1,
        ownerGeneration,
        connectionState: 'connected',
        discovery: 'succeeded',
        discoveryGeneration: 1,
        role: 'normal',
        connection: {
          server: {
            name: 'fixture-plugin:main',
            config: { type: 'stdio', command: '/redacted' },
            status: 'connected',
            tools: [],
          },
          client: null,
          transport: null,
          status: 'connected',
        },
      })),
      remove: vi.fn().mockRejectedValueOnce(new Error('transport close failed')),
      observe: vi.fn(() => undefined),
      onChanged: vi.fn(() => () => undefined),
      leaseTool: vi.fn(),
      callLease: vi.fn(),
      agentToolName: vi.fn(),
      revokeOwner: vi.fn(),
      list: vi.fn(() => []),
    };
    const broker = new ConnectorBroker({
      store: new ConnectorStore(join(root, 'connector-broker.json')),
      runtimeRegistry: runtime as never,
      toolRegistration: { registerOwnerTools: vi.fn(), unregisterOwnerTools: vi.fn() },
      appAdapter: apps,
      policy: new ApprovedStdioPolicy(),
    });
    await broker.stage(fixture);
    await broker.activate(identity.ownerId);
    vi.spyOn(apps, 'restoreAccountsIfVersion').mockImplementationOnce(() => {
      throw new Error('binding rollback failed');
    });

    const rejection = await broker
      .deactivate(identity.ownerId, 'disable')
      .catch((error: unknown) => error);
    expect(rejection).toBeInstanceOf(ConnectorDeactivationRollbackError);
    expect(String(rejection)).not.toContain('binding rollback failed');
    expect(accounts.lookupBinding(identity, 'workspace')).toBeUndefined();
    expect(broker.snapshot().entries.every((entry) => entry.status === 'disabled')).toBe(true);
  });
});
