import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ConnectorAccountReferencedError,
  ConnectorAccountStore,
  ConnectorAccountStoreReadError,
  type ConnectorAccountOwner,
} from '@electron/modules/connectors/account-store';
import { createFixedProviderAdapter } from '@electron/modules/connectors/provider-adapter';
import {
  CONNECTOR_TRANSACTION_STATES,
  ConnectorTransactionJournal,
  ConnectorTransactionReadError,
} from '@electron/modules/connectors/connector-store';

const roots: string[] = [];

function storagePath(label: string): string {
  const root = mkdtempSync(join(tmpdir(), `newcc-account-${label}-`));
  roots.push(root);
  return join(root, 'connector-accounts.json');
}

function owner(fill: string): ConnectorAccountOwner {
  return {
    ownerId: `owner_${fill.repeat(64).slice(0, 64)}` as ConnectorAccountOwner['ownerId'],
    packageDigest: fill.repeat(64).slice(0, 64),
    declarationDigest: (fill === 'a' ? 'b' : 'c').repeat(64),
  };
}

const provider = createFixedProviderAdapter({
  providerKey: 'fixture-provider',
  resource: 'https://api.fixture.test/',
  issuer: 'https://auth.fixture.test/',
  requiredScopes: ['documents.read', 'profile.read'],
});

afterEach(() => {
  vi.restoreAllMocks();
  while (roots.length > 0) rmSync(roots.pop()!, { recursive: true, force: true });
});

describe('ConnectorAccountStore owner-scoped shared bindings', () => {
  it('lets two digest owners bind one selected account and removes only the requested owner binding', () => {
    const store = new ConnectorAccountStore(storagePath('shared'));
    const account = store.createAccount({
      provider: provider.definition,
      credentialRef: '11111111-1111-4111-8111-111111111111',
      grantedScopes: ['profile.read', 'documents.read', 'extra.scope'],
      state: 'authorized',
    });
    const first = owner('a');
    const second = owner('d');

    store.bindSelectedAccount({
      owner: first,
      appKey: 'workspace',
      accountId: account.accountId,
      provider,
    });
    store.bindSelectedAccount({
      owner: second,
      appKey: 'workspace',
      accountId: account.accountId,
      provider,
    });

    expect(store.lookupBinding(first, 'workspace')?.accountId).toBe(account.accountId);
    expect(store.lookupBinding(second, 'workspace')?.accountId).toBe(account.accountId);
    expect(store.removeOwnerBindings(first.ownerId)).toBe(1);
    expect(store.lookupBinding(first, 'workspace')).toBeUndefined();
    expect(store.lookupBinding(second, 'workspace')?.accountId).toBe(account.accountId);
    expect(store.getAccount(account.accountId)).toBeDefined();
  });

  it('rejects forget while referenced and reports only local deletion for zero-reference records', () => {
    const store = new ConnectorAccountStore(storagePath('forget'));
    const account = store.createAccount({
      provider: provider.definition,
      credentialRef: '22222222-2222-4222-8222-222222222222',
      grantedScopes: provider.definition.requiredScopes,
      state: 'authorized',
    });
    const selectedOwner = owner('a');
    store.bindSelectedAccount({
      owner: selectedOwner,
      appKey: 'workspace',
      accountId: account.accountId,
      provider,
    });

    expect(() => store.forget(account.accountId)).toThrow(ConnectorAccountReferencedError);
    store.removeOwnerBindings(selectedOwner.ownerId);
    expect(store.forget(account.accountId)).toEqual({ localDeleted: true, remoteRevoked: false });
    expect(store.getAccount(account.accountId)).toBeUndefined();
  });

  it.each([
    ['resource', { resource: 'https://other.fixture.test/' }],
    ['issuer', { issuer: 'https://other-auth.fixture.test/' }],
    ['scope', { grantedScopes: ['profile.read'] }],
  ])('fails closed when the account %s does not match the trusted provider', (_label, override) => {
    const store = new ConnectorAccountStore(storagePath(`mismatch-${_label}`));
    const account = store.createAccount({
      provider: provider.definition,
      credentialRef: '33333333-3333-4333-8333-333333333333',
      grantedScopes: provider.definition.requiredScopes,
      state: 'authorized',
      ...override,
    });

    expect(() =>
      store.bindSelectedAccount({
        owner: owner('a'),
        appKey: 'workspace',
        accountId: account.accountId,
        provider,
      })
    ).toThrow('binding is not valid');
    expect(store.snapshot().bindings).toEqual([]);
  });

  it('does not treat an expired but mismatched account as belonging to the trusted provider', () => {
    const store = new ConnectorAccountStore(storagePath('expired-mismatch'));
    const account = store.createAccount({
      provider: provider.definition,
      credentialRef: 'abababab-abab-4bab-8bab-abababababab',
      grantedScopes: provider.definition.requiredScopes,
      state: 'expired',
      issuer: 'https://attacker.test/',
    });
    expect(provider.validateBinding(account)).toEqual({
      valid: false,
      accountState: 'required',
    });
  });

  it('rejects a same-named store outside an explicitly trusted persistence root', () => {
    const trustedPath = storagePath('trusted-root');
    const siblingPath = storagePath('sibling-root');
    expect(
      () =>
        new ConnectorAccountStore(siblingPath, {
          trustedRoot: join(trustedPath, '..'),
        })
    ).toThrow('path is invalid');
  });

  it('keys a binding to the exact current owner digests and rejects stale replacement identity', () => {
    const store = new ConnectorAccountStore(storagePath('digest'));
    const selectedOwner = owner('a');
    const account = store.createAccount({
      provider: provider.definition,
      credentialRef: '44444444-4444-4444-8444-444444444444',
      grantedScopes: provider.definition.requiredScopes,
      state: 'authorized',
    });
    store.bindSelectedAccount({
      owner: selectedOwner,
      appKey: 'workspace',
      accountId: account.accountId,
      provider,
    });

    expect(
      store.lookupBinding({ ...selectedOwner, packageDigest: 'f'.repeat(64) }, 'workspace')
    ).toBeUndefined();
    expect(store.lookupBinding(selectedOwner, 'workspace')).toBeDefined();
  });

  it('persists restart state with owner-only permissions and rolls a rejected atomic write back in memory and on disk', () => {
    const path = storagePath('restart');
    const store = new ConnectorAccountStore(path);
    const account = store.createAccount({
      provider: provider.definition,
      credentialRef: '55555555-5555-4555-8555-555555555555',
      grantedScopes: provider.definition.requiredScopes,
      state: 'authorized',
    });
    store.bindSelectedAccount({
      owner: owner('a'),
      appKey: 'workspace',
      accountId: account.accountId,
      provider,
    });
    const before = readFileSync(path, 'utf8');
    const restarted = new ConnectorAccountStore(path);
    expect(restarted.lookupBinding(owner('a'), 'workspace')).toBeDefined();
    if (process.platform !== 'win32')
      expect((restarted.fileMode() & 0o777).toString(8)).toBe('600');

    const failing = new ConnectorAccountStore(path, {
      beforeCommit: () => {
        throw new Error('injected write rejection');
      },
    });
    expect(() => failing.removeOwnerBindings(owner('a').ownerId)).toThrow('write rejection');
    expect(readFileSync(path, 'utf8')).toBe(before);
    expect(failing.lookupBinding(owner('a'), 'workspace')).toBeDefined();
  });

  it('uses the durable version to reject a conditional restore after another store instance writes', () => {
    const path = storagePath('cross-instance-cas');
    const first = new ConnectorAccountStore(path);
    const account = first.createAccount({
      provider: provider.definition,
      credentialRef: '51515151-5151-4151-8151-515151515151',
      grantedScopes: provider.definition.requiredScopes,
      state: 'authorized',
    });
    const selectedOwner = owner('a');
    first.bindSelectedAccount({
      owner: selectedOwner,
      appKey: 'workspace',
      accountId: account.accountId,
      provider,
    });
    const beforeRemoval = first.snapshot();
    first.removeOwnerBindings(selectedOwner.ownerId);
    const expectedRestoreVersion = first.snapshot().storeVersion;

    const concurrent = new ConnectorAccountStore(path);
    concurrent.createAccount({
      provider: provider.definition,
      credentialRef: '52525252-5252-4252-8252-525252525252',
      grantedScopes: provider.definition.requiredScopes,
      state: 'authorized',
    });

    expect(() => first.restore(beforeRemoval, expectedRestoreVersion)).toThrow(
      'changed during a protected operation'
    );
    expect(new ConnectorAccountStore(path).snapshot().storeVersion).toBe(
      concurrent.snapshot().storeVersion
    );
  });

  it('advances storeVersion when a conditional runtime restore reinstates prior content', () => {
    const path = storagePath('restore-no-aba');
    const store = new ConnectorAccountStore(path);
    const account = store.createAccount({
      provider: provider.definition,
      credentialRef: '53535353-5353-4353-8353-535353535353',
      grantedScopes: provider.definition.requiredScopes,
      state: 'authorized',
    });
    const selectedOwner = owner('a');
    store.bindSelectedAccount({
      owner: selectedOwner,
      appKey: 'workspace',
      accountId: account.accountId,
      provider,
    });
    const beforeRemoval = store.snapshot();
    store.removeOwnerBindings(selectedOwner.ownerId);
    const removedVersion = store.snapshot().storeVersion;

    store.restore(beforeRemoval, removedVersion);

    expect(store.snapshot().storeVersion).toBe(removedVersion + 1);
    expect(store.lookupBinding(selectedOwner, 'workspace')).toBeDefined();
  });

  it('migrates legacy v1 idempotently and fails closed on corrupt/future stores without overwriting evidence', () => {
    const legacyPath = storagePath('migration');
    const accountId = '66666666-6666-4666-8666-666666666666';
    writeFileSync(
      legacyPath,
      `${JSON.stringify({
        schemaVersion: 1,
        storeVersion: 4,
        accounts: [
          {
            accountId,
            providerKey: provider.definition.providerKey,
            resource: provider.definition.resource,
            issuer: provider.definition.issuer,
            grantedScopes: provider.definition.requiredScopes,
            credentialRef: '77777777-7777-4777-8777-777777777777',
            authorized: true,
          },
        ],
        bindings: [],
      })}\n`,
      { mode: 0o600 }
    );
    chmodSync(legacyPath, 0o600);
    const migrated = new ConnectorAccountStore(legacyPath);
    expect(migrated.snapshot()).toMatchObject({ schemaVersion: 2, storeVersion: 5 });
    const once = readFileSync(legacyPath, 'utf8');
    expect(new ConnectorAccountStore(legacyPath).snapshot()).toEqual(migrated.snapshot());
    expect(readFileSync(legacyPath, 'utf8')).toBe(once);

    for (const raw of ['{broken-secret', JSON.stringify({ schemaVersion: 99 })]) {
      const path = storagePath('corrupt');
      writeFileSync(path, raw, { mode: 0o600 });
      chmodSync(path, 0o600);
      const failClosed = new ConnectorAccountStore(path);
      expect(() => failClosed.snapshot()).toThrow(ConnectorAccountStoreReadError);
      expect(() =>
        failClosed.createAccount({
          provider: provider.definition,
          credentialRef: '88888888-8888-4888-8888-888888888888',
          grantedScopes: provider.definition.requiredScopes,
          state: 'authorized',
        })
      ).toThrow(ConnectorAccountStoreReadError);
      expect(readFileSync(path, 'utf8')).toBe(raw);
      expect(existsSync(path)).toBe(true);
    }
  });

  it('rejects symlink and non-regular account-store leaves without touching their targets', () => {
    const symlinkPath = storagePath('symlink');
    const victim = join(symlinkPath, '..', 'victim.json');
    writeFileSync(victim, 'preserve', { mode: 0o600 });
    symlinkSync(victim, symlinkPath);
    expect(() => new ConnectorAccountStore(symlinkPath).snapshot()).toThrow(
      ConnectorAccountStoreReadError
    );
    expect(readFileSync(victim, 'utf8')).toBe('preserve');
    unlinkSync(symlinkPath);
    mkdirSync(symlinkPath);
    expect(() => new ConnectorAccountStore(symlinkPath).snapshot()).toThrow(
      ConnectorAccountStoreReadError
    );
  });

  it('restores the account/binding tuple during connector transaction recovery', () => {
    const bindingsTarget = storagePath('journal-bindings');
    const root = join(bindingsTarget, '..');
    const pluginsRoot = join(root, 'plugins');
    const transactionRoot = join(pluginsRoot, '.connector-transaction-v1');
    const packageTarget = join(pluginsRoot, 'fixture-plugin');
    mkdirSync(packageTarget, { recursive: true });
    mkdirSync(transactionRoot, { recursive: true, mode: 0o700 });
    writeFileSync(join(packageTarget, 'version'), 'new');
    const packageBackup = join(transactionRoot, 'previous');
    mkdirSync(packageBackup);
    writeFileSync(join(packageBackup, 'version'), 'old');
    const registryTarget = join(root, 'plugins.json');
    const brokerTarget = join(root, 'connector-broker.json');
    const registryBackup = join(transactionRoot, 'plugins.previous.json');
    const brokerBackup = join(transactionRoot, 'broker.previous.json');
    const bindingsBackup = join(transactionRoot, 'accounts.previous.json');
    writeFileSync(registryTarget, JSON.stringify({ schemaVersion: 2, marker: 'new' }));
    writeFileSync(registryBackup, JSON.stringify({ schemaVersion: 2, marker: 'old' }));
    writeFileSync(
      brokerTarget,
      JSON.stringify({ schemaVersion: 1, storeVersion: 2, marker: 'new' })
    );
    writeFileSync(
      brokerBackup,
      JSON.stringify({ schemaVersion: 1, storeVersion: 2, marker: 'old' })
    );
    const oldBindings = { schemaVersion: 2, storeVersion: 1, accounts: [], bindings: [] };
    const newBindings = { schemaVersion: 2, storeVersion: 2, accounts: [], bindings: [] };
    writeFileSync(bindingsTarget, JSON.stringify(newBindings), { mode: 0o600 });
    writeFileSync(bindingsBackup, JSON.stringify(oldBindings), { mode: 0o600 });
    chmodSync(bindingsTarget, 0o600);
    chmodSync(bindingsBackup, 0o600);
    const journal = new ConnectorTransactionJournal(join(root, 'connector-transaction-v1.json'));
    const paths = {
      packageTarget,
      packageBackup,
      registryTarget,
      registryBackup,
      brokerTarget,
      brokerBackup,
      bindingsTarget,
      bindingsBackup,
    };
    journal.prepare({
      transactionId: '90000000-0000-4000-8000-000000000005',
      paths,
      preRecordHashes: {
        package: journal.hashPath(packageBackup),
        registry: journal.hashPath(registryBackup),
        broker: journal.hashPath(brokerBackup),
        bindings: journal.hashPath(bindingsBackup),
      },
      postRecordHashes: {
        package: journal.hashPath(packageTarget),
        registry: journal.hashPath(registryTarget),
        broker: journal.hashPath(brokerTarget),
        bindings: journal.hashPath(bindingsTarget),
      },
      ownerGenerations: { previous: 1, next: 2 },
      expectedStoreVersions: { registry: 2, broker: 2, bindings: 1 },
      workingStoreVersions: { registry: 2, broker: 2, bindings: 2 },
    });
    journal.transition(CONNECTOR_TRANSACTION_STATES[1]!, {
      workingStoreVersions: { registry: 2, broker: 2, bindings: 2 },
    });

    expect(
      journal.recover({
        revokeOwner: vi.fn(),
        trustedContext: {
          userDataDir: root,
          pluginsRoot,
          registryTarget,
          brokerTarget,
          bindingsTarget,
          transactionArtifactsRoot: transactionRoot,
        },
      })
    ).toBe('rolled-back');
    expect(JSON.parse(readFileSync(bindingsTarget, 'utf8'))).toEqual(oldBindings);
    expect(readFileSync(join(packageTarget, 'version'), 'utf8')).toBe('old');
  });

  it('canonicalizes an unfinished legacy v1 journal that predates binding tuple fields', () => {
    const path = storagePath('legacy-journal');
    const root = join(path, '..');
    const pluginsRoot = join(root, 'plugins');
    const transactionRoot = join(pluginsRoot, '.connector-transaction-v1');
    mkdirSync(transactionRoot, { recursive: true, mode: 0o700 });
    const journalPath = join(root, 'connector-transaction-v1.json');
    const journal = new ConnectorTransactionJournal(journalPath);
    const paths = {
      packageTarget: join(pluginsRoot, 'fixture'),
      packageBackup: join(transactionRoot, 'previous'),
      registryTarget: join(root, 'plugins.json'),
      registryBackup: join(transactionRoot, 'plugins.previous.json'),
      brokerTarget: join(root, 'connector-broker.json'),
      brokerBackup: join(transactionRoot, 'broker.previous.json'),
    };
    journal.prepare({
      transactionId: '90000000-0000-4000-8000-000000000006',
      paths,
      preRecordHashes: {
        package: 'absent',
        registry: 'absent',
        broker: 'absent',
        bindings: 'absent',
      },
      postRecordHashes: {
        package: 'absent',
        registry: 'absent',
        broker: 'absent',
        bindings: 'absent',
      },
      ownerGenerations: {},
      expectedStoreVersions: { registry: 0, broker: 0, bindings: 0 },
    });
    const legacy = JSON.parse(readFileSync(journalPath, 'utf8')) as {
      preRecordHashes: Record<string, unknown>;
      postRecordHashes: Record<string, unknown>;
      expectedStoreVersions: Record<string, unknown>;
      workingStoreVersions?: Record<string, unknown>;
    };
    delete legacy.preRecordHashes.bindings;
    delete legacy.postRecordHashes.bindings;
    delete legacy.expectedStoreVersions.bindings;
    delete legacy.workingStoreVersions;
    writeFileSync(journalPath, JSON.stringify(legacy));
    chmodSync(journalPath, 0o600);

    expect(
      journal.recover({
        revokeOwner: vi.fn(),
        trustedContext: {
          userDataDir: root,
          pluginsRoot,
          registryTarget: paths.registryTarget,
          brokerTarget: paths.brokerTarget,
          transactionArtifactsRoot: transactionRoot,
        },
      })
    ).toBe('rolled-back');
    expect(existsSync(journalPath)).toBe(false);
  });

  it('uses mutable account storeVersion evidence for a normal binding rollback', () => {
    const bindingsTarget = storagePath('versioned-rollback');
    const root = join(bindingsTarget, '..');
    const pluginsRoot = join(root, 'plugins');
    const transactionRoot = join(pluginsRoot, '.connector-transaction-v1');
    const packageTarget = join(pluginsRoot, 'fixture');
    const packageBackup = join(transactionRoot, 'previous');
    mkdirSync(packageTarget, { recursive: true });
    mkdirSync(packageBackup, { recursive: true, mode: 0o700 });
    writeFileSync(join(packageTarget, 'version'), 'new');
    writeFileSync(join(packageBackup, 'version'), 'old');
    const registryTarget = join(root, 'plugins.json');
    const registryBackup = join(transactionRoot, 'plugins.previous.json');
    const brokerTarget = join(root, 'connector-broker.json');
    const brokerBackup = join(transactionRoot, 'broker.previous.json');
    const bindingsBackup = join(transactionRoot, 'accounts.previous.json');
    writeFileSync(registryTarget, JSON.stringify({ schemaVersion: 2 }));
    writeFileSync(registryBackup, JSON.stringify({ schemaVersion: 2 }));
    writeFileSync(brokerTarget, JSON.stringify({ schemaVersion: 1, storeVersion: 1 }));
    writeFileSync(brokerBackup, JSON.stringify({ schemaVersion: 1, storeVersion: 1 }));
    const before = { schemaVersion: 2, storeVersion: 1, accounts: [], bindings: [] };
    const transactionWrite = { schemaVersion: 2, storeVersion: 2, accounts: [], bindings: [] };
    writeFileSync(bindingsTarget, JSON.stringify(before), { mode: 0o600 });
    writeFileSync(bindingsBackup, JSON.stringify(before), { mode: 0o600 });
    const journal = new ConnectorTransactionJournal(join(root, 'connector-transaction-v1.json'));
    const paths = {
      packageTarget,
      packageBackup,
      registryTarget,
      registryBackup,
      brokerTarget,
      brokerBackup,
      bindingsTarget,
      bindingsBackup,
    };
    journal.prepare({
      transactionId: '90000000-0000-4000-8000-000000000007',
      paths,
      preRecordHashes: {
        package: journal.hashPath(packageBackup),
        registry: journal.hashPath(registryBackup),
        broker: journal.hashPath(brokerBackup),
        bindings: journal.hashPath(bindingsBackup),
      },
      postRecordHashes: {
        package: 'absent',
        registry: 'absent',
        broker: 'absent',
        bindings: 'absent',
      },
      ownerGenerations: {},
      expectedStoreVersions: { registry: 2, broker: 1, bindings: 1 },
      workingStoreVersions: { registry: 2, broker: 1, bindings: 1 },
    } as never);
    journal.transition('package-swapped');
    writeFileSync(bindingsTarget, JSON.stringify(transactionWrite), { mode: 0o600 });
    journal.transition('registry-written', {
      workingStoreVersions: { registry: 2, broker: 1, bindings: 2 },
    } as never);

    expect(
      journal.recover({
        revokeOwner: vi.fn(),
        trustedContext: {
          userDataDir: root,
          pluginsRoot,
          registryTarget,
          brokerTarget,
          bindingsTarget,
          transactionArtifactsRoot: transactionRoot,
        },
      })
    ).toBe('rolled-back');
    expect(JSON.parse(readFileSync(bindingsTarget, 'utf8'))).toEqual(before);
  });

  it('refuses to overwrite a concurrent account mutation during transaction rollback', () => {
    const bindingsTarget = storagePath('versioned-concurrent');
    const root = join(bindingsTarget, '..');
    const pluginsRoot = join(root, 'plugins');
    const transactionRoot = join(pluginsRoot, '.connector-transaction-v1');
    const packageTarget = join(pluginsRoot, 'fixture');
    const packageBackup = join(transactionRoot, 'previous');
    mkdirSync(packageTarget, { recursive: true });
    mkdirSync(packageBackup, { recursive: true, mode: 0o700 });
    writeFileSync(join(packageTarget, 'version'), 'new');
    writeFileSync(join(packageBackup, 'version'), 'old');
    const registryTarget = join(root, 'plugins.json');
    const registryBackup = join(transactionRoot, 'plugins.previous.json');
    const brokerTarget = join(root, 'connector-broker.json');
    const brokerBackup = join(transactionRoot, 'broker.previous.json');
    const bindingsBackup = join(transactionRoot, 'accounts.previous.json');
    writeFileSync(registryTarget, JSON.stringify({ schemaVersion: 2 }));
    writeFileSync(registryBackup, JSON.stringify({ schemaVersion: 2 }));
    writeFileSync(brokerTarget, JSON.stringify({ schemaVersion: 1, storeVersion: 1 }));
    writeFileSync(brokerBackup, JSON.stringify({ schemaVersion: 1, storeVersion: 1 }));
    const before = { schemaVersion: 2, storeVersion: 1, accounts: [], bindings: [] };
    const transactionWrite = { schemaVersion: 2, storeVersion: 2, accounts: [], bindings: [] };
    const concurrentWrite = { schemaVersion: 2, storeVersion: 3, accounts: [], bindings: [] };
    writeFileSync(bindingsTarget, JSON.stringify(before), { mode: 0o600 });
    writeFileSync(bindingsBackup, JSON.stringify(before), { mode: 0o600 });
    const journal = new ConnectorTransactionJournal(join(root, 'connector-transaction-v1.json'));
    const paths = {
      packageTarget,
      packageBackup,
      registryTarget,
      registryBackup,
      brokerTarget,
      brokerBackup,
      bindingsTarget,
      bindingsBackup,
    };
    journal.prepare({
      transactionId: '90000000-0000-4000-8000-000000000008',
      paths,
      preRecordHashes: {
        package: journal.hashPath(packageBackup),
        registry: journal.hashPath(registryBackup),
        broker: journal.hashPath(brokerBackup),
        bindings: journal.hashPath(bindingsBackup),
      },
      postRecordHashes: {
        package: 'absent',
        registry: 'absent',
        broker: 'absent',
        bindings: 'absent',
      },
      ownerGenerations: {},
      expectedStoreVersions: { registry: 2, broker: 1, bindings: 1 },
      workingStoreVersions: { registry: 2, broker: 1, bindings: 1 },
    } as never);
    journal.transition('package-swapped');
    writeFileSync(bindingsTarget, JSON.stringify(transactionWrite), { mode: 0o600 });
    journal.transition('registry-written', {
      workingStoreVersions: { registry: 2, broker: 1, bindings: 2 },
    } as never);
    writeFileSync(bindingsTarget, JSON.stringify(concurrentWrite), { mode: 0o600 });

    expect(() =>
      journal.recover({
        revokeOwner: vi.fn(),
        trustedContext: {
          userDataDir: root,
          pluginsRoot,
          registryTarget,
          brokerTarget,
          bindingsTarget,
          transactionArtifactsRoot: transactionRoot,
        },
      })
    ).toThrow('store version');
    expect(JSON.parse(readFileSync(bindingsTarget, 'utf8'))).toEqual(concurrentWrite);
  });

  it('validates a committed binding tuple against its mutable post storeVersion', () => {
    const bindingsTarget = storagePath('versioned-commit');
    const root = join(bindingsTarget, '..');
    const pluginsRoot = join(root, 'plugins');
    const transactionRoot = join(pluginsRoot, '.connector-transaction-v1');
    const packageTarget = join(pluginsRoot, 'fixture');
    const packageBackup = join(transactionRoot, 'previous');
    mkdirSync(packageTarget, { recursive: true });
    mkdirSync(packageBackup, { recursive: true, mode: 0o700 });
    writeFileSync(join(packageTarget, 'version'), 'new');
    writeFileSync(join(packageBackup, 'version'), 'old');
    const registryTarget = join(root, 'plugins.json');
    const registryBackup = join(transactionRoot, 'plugins.previous.json');
    const brokerTarget = join(root, 'connector-broker.json');
    const brokerBackup = join(transactionRoot, 'broker.previous.json');
    const bindingsBackup = join(transactionRoot, 'accounts.previous.json');
    writeFileSync(registryTarget, JSON.stringify({ schemaVersion: 2 }));
    writeFileSync(registryBackup, JSON.stringify({ schemaVersion: 2 }));
    writeFileSync(brokerTarget, JSON.stringify({ schemaVersion: 1, storeVersion: 1 }));
    writeFileSync(brokerBackup, JSON.stringify({ schemaVersion: 1, storeVersion: 1 }));
    const before = { schemaVersion: 2, storeVersion: 1, accounts: [], bindings: [] };
    const committed = { schemaVersion: 2, storeVersion: 2, accounts: [], bindings: [] };
    writeFileSync(bindingsTarget, JSON.stringify(committed), { mode: 0o600 });
    writeFileSync(bindingsBackup, JSON.stringify(before), { mode: 0o600 });
    const journal = new ConnectorTransactionJournal(join(root, 'connector-transaction-v1.json'));
    const paths = {
      packageTarget,
      packageBackup,
      registryTarget,
      registryBackup,
      brokerTarget,
      brokerBackup,
      bindingsTarget,
      bindingsBackup,
    };
    journal.prepare({
      transactionId: '90000000-0000-4000-8000-000000000009',
      paths,
      preRecordHashes: {
        package: journal.hashPath(packageBackup),
        registry: journal.hashPath(registryBackup),
        broker: journal.hashPath(brokerBackup),
        bindings: journal.hashPath(bindingsBackup),
      },
      postRecordHashes: {
        package: 'absent',
        registry: 'absent',
        broker: 'absent',
        bindings: 'absent',
      },
      ownerGenerations: {},
      expectedStoreVersions: { registry: 2, broker: 1, bindings: 1 },
      workingStoreVersions: { registry: 2, broker: 1, bindings: 2 },
    } as never);
    for (const state of CONNECTOR_TRANSACTION_STATES.slice(1, -2)) journal.transition(state);
    journal.transition('committed', {
      postRecordHashes: {
        package: journal.hashPath(packageTarget),
        registry: journal.hashPath(registryTarget),
        broker: journal.hashPath(brokerTarget),
        bindings: journal.hashPath(bindingsTarget),
      },
      expectedStoreVersions: { registry: 2, broker: 1, bindings: 2 },
      workingStoreVersions: { registry: 2, broker: 1, bindings: 2 },
    } as never);

    expect(
      journal.recover({
        revokeOwner: vi.fn(),
        trustedContext: {
          userDataDir: root,
          pluginsRoot,
          registryTarget,
          brokerTarget,
          bindingsTarget,
          transactionArtifactsRoot: transactionRoot,
        },
      })
    ).toBe('committed');
    expect(JSON.parse(readFileSync(bindingsTarget, 'utf8'))).toEqual(committed);
  });

  function prepareOwnerIntentJournal(
    label: string,
    operation: 'install' | 'update' | 'remove'
  ): {
    journal: ConnectorTransactionJournal;
    journalPath: string;
    record: Record<string, any>;
  } {
    const path = storagePath(`owner-intent-${label}`);
    const root = join(path, '..');
    const journalPath = join(root, 'connector-transaction-v1.json');
    const journal = new ConnectorTransactionJournal(journalPath);
    const previous = {
      ownerId: owner('a').ownerId,
      ownerGeneration: 11,
      recordHash: 'a'.repeat(64),
    };
    const next = {
      ownerId: owner('d').ownerId,
      ownerGeneration: 12,
      recordHash: 'd'.repeat(64),
    };
    journal.prepare({
      transactionId: '90000000-0000-4000-8000-000000000020',
      paths: {
        packageTarget: join(root, 'plugins', 'fixture'),
        packageBackup: join(root, 'transaction', 'package.previous'),
        registryTarget: join(root, 'plugins.json'),
        registryBackup: join(root, 'transaction', 'plugins.previous.json'),
        brokerTarget: join(root, 'connector-broker.json'),
        brokerBackup: join(root, 'transaction', 'broker.previous.json'),
        bindingsTarget: path,
        bindingsBackup: join(root, 'transaction', 'accounts.previous.json'),
      },
      preRecordHashes: {
        package: 'absent',
        registry: 'absent',
        broker: 'absent',
        bindings: 'absent',
      },
      postRecordHashes: {
        package: 'absent',
        registry: 'absent',
        broker: 'absent',
        bindings: 'absent',
      },
      ownerGenerations: {
        ...(operation !== 'install' ? { previous: previous.ownerGeneration } : {}),
        ...(operation !== 'remove' ? { next: next.ownerGeneration } : {}),
      },
      expectedStoreVersions: { registry: 0, broker: 0, bindings: 0 },
      workingStoreVersions: { registry: 0, broker: 0, bindings: 0 },
      brokerMutationIntent: {
        schema: 'connector-broker-mutation-v1',
        ...(operation !== 'install' ? { previous } : {}),
        ...(operation !== 'remove' ? { next } : {}),
        expectedPostStoreVersions: { broker: 0, bindings: 0 },
        expectedPostRecordHashes: { broker: 'absent', bindings: 'absent' },
        expectedCompensatedBinding: { storeVersion: 0, recordHash: 'absent' },
      },
    });
    return {
      journal,
      journalPath,
      record: JSON.parse(readFileSync(journalPath, 'utf8')) as Record<string, any>,
    };
  }

  it.each(['install', 'update', 'remove'] as const)(
    'accepts a complete %s broker owner intent',
    (operation) => {
      const { journal } = prepareOwnerIntentJournal(`valid-${operation}`, operation);
      expect(() => journal.transition('package-swapped')).not.toThrow();
    }
  );

  it.each([
    [
      'remove missing intent previous',
      'remove',
      (record: Record<string, any>) => {
        delete record.brokerMutationIntent.previous;
      },
    ],
    [
      'install missing intent next',
      'install',
      (record: Record<string, any>) => {
        delete record.brokerMutationIntent.next;
      },
    ],
    [
      'update missing intent previous',
      'update',
      (record: Record<string, any>) => {
        delete record.brokerMutationIntent.previous;
      },
    ],
    [
      'update missing intent next',
      'update',
      (record: Record<string, any>) => {
        delete record.brokerMutationIntent.next;
      },
    ],
    [
      'update undefined intent previous',
      'update',
      (record: Record<string, any>) => {
        record.brokerMutationIntent.previous = undefined;
      },
    ],
    [
      'update undefined intent next',
      'update',
      (record: Record<string, any>) => {
        record.brokerMutationIntent.next = undefined;
      },
    ],
    [
      'update orphan intent previous',
      'update',
      (record: Record<string, any>) => {
        delete record.ownerGenerations.previous;
      },
    ],
    [
      'update orphan intent next',
      'update',
      (record: Record<string, any>) => {
        delete record.ownerGenerations.next;
      },
    ],
    [
      'install forged intent previous',
      'install',
      (record: Record<string, any>) => {
        record.brokerMutationIntent.previous = {
          ownerId: owner('a').ownerId,
          ownerGeneration: 11,
          recordHash: 'a'.repeat(64),
        };
      },
    ],
    [
      'remove forged intent next',
      'remove',
      (record: Record<string, any>) => {
        record.brokerMutationIntent.next = {
          ownerId: owner('d').ownerId,
          ownerGeneration: 12,
          recordHash: 'd'.repeat(64),
        };
      },
    ],
    [
      'update null intent previous',
      'update',
      (record: Record<string, any>) => {
        record.brokerMutationIntent.previous = null;
      },
    ],
    [
      'update null owner generation',
      'update',
      (record: Record<string, any>) => {
        record.ownerGenerations.previous = null;
      },
    ],
    [
      'update mismatched previous generation',
      'update',
      (record: Record<string, any>) => {
        record.brokerMutationIntent.previous.ownerGeneration = 13;
      },
    ],
    [
      'update mismatched next generation',
      'update',
      (record: Record<string, any>) => {
        record.ownerGenerations.next = 13;
      },
    ],
    [
      'update missing previous tuple generation',
      'update',
      (record: Record<string, any>) => {
        delete record.brokerMutationIntent.previous.ownerGeneration;
      },
    ],
  ] as const)(
    'rejects a partial or forged broker owner intent: %s',
    (_label, operation, mutate) => {
      const { journal, journalPath, record } = prepareOwnerIntentJournal(
        `invalid-${_label.replaceAll(' ', '-')}`,
        operation
      );
      mutate(record);
      writeFileSync(journalPath, JSON.stringify(record), { mode: 0o600 });

      expect(() => journal.transition('package-swapped')).toThrow(ConnectorTransactionReadError);
    }
  );

  it.each(['pre-pre', 'binding-post', 'post-post', 'compensated', 'concurrent'] as const)(
    'recovers a registry-written exact broker mutation intent from %s evidence',
    (evidence) => {
      const bindingsTarget = storagePath(`intent-${evidence}`);
      const root = join(bindingsTarget, '..');
      const pluginsRoot = join(root, 'plugins');
      const transactionRoot = join(pluginsRoot, '.connector-transaction-v1');
      const packageTarget = join(pluginsRoot, 'fixture');
      const packageBackup = join(transactionRoot, 'previous');
      mkdirSync(packageTarget, { recursive: true });
      mkdirSync(packageBackup, { recursive: true, mode: 0o700 });
      writeFileSync(join(packageTarget, 'version'), 'new');
      writeFileSync(join(packageBackup, 'version'), 'old');
      const registryTarget = join(root, 'plugins.json');
      const registryBackup = join(transactionRoot, 'plugins.previous.json');
      const brokerTarget = join(root, 'connector-broker.json');
      const brokerBackup = join(transactionRoot, 'broker.previous.json');
      const bindingsBackup = join(transactionRoot, 'accounts.previous.json');
      writeFileSync(registryTarget, JSON.stringify({ schemaVersion: 2 }));
      writeFileSync(registryBackup, JSON.stringify({ schemaVersion: 2 }));
      const previousOwner = owner('a');
      const accountId = '70707070-7070-4070-8070-707070707070';
      const account = {
        accountId,
        providerKey: provider.definition.providerKey,
        resource: provider.definition.resource,
        issuer: provider.definition.issuer,
        grantedScopes: provider.definition.requiredScopes,
        credentialRef: '71717171-7171-4171-8171-717171717171',
        state: 'authorized',
      };
      const preBroker = {
        schemaVersion: 1,
        storeVersion: 1,
        owners: [
          {
            ownerId: previousOwner.ownerId,
            pluginId: 'fixture-plugin',
            enabled: true,
            recordHash: 'd'.repeat(64),
            ownerGeneration: 1,
            entries: [],
          },
        ],
      };
      const postBroker = { schemaVersion: 1, storeVersion: 2, owners: [] };
      const preBindings = {
        schemaVersion: 2,
        storeVersion: 2,
        accounts: [account],
        bindings: [
          {
            ...previousOwner,
            appKey: 'workspace',
            providerKey: provider.definition.providerKey,
            accountId,
          },
        ],
      };
      const postBindings = {
        ...preBindings,
        storeVersion: 3,
        bindings: [],
      };
      const compensatedBindings = { ...preBindings, storeVersion: 4 };
      const concurrentBindings = {
        ...postBindings,
        storeVersion: 4,
        accounts: [
          ...postBindings.accounts,
          {
            ...account,
            accountId: '72727272-7272-4272-8272-727272727272',
            credentialRef: '73737373-7373-4373-8373-737373737373',
          },
        ],
      };
      writeFileSync(brokerTarget, `${JSON.stringify(preBroker, null, 2)}\n`, { mode: 0o600 });
      writeFileSync(brokerBackup, `${JSON.stringify(preBroker, null, 2)}\n`, { mode: 0o600 });
      writeFileSync(bindingsTarget, `${JSON.stringify(preBindings, null, 2)}\n`, { mode: 0o600 });
      writeFileSync(bindingsBackup, `${JSON.stringify(preBindings, null, 2)}\n`, { mode: 0o600 });
      const journal = new ConnectorTransactionJournal(join(root, 'connector-transaction-v1.json'));
      const postBrokerEvidence = join(root, 'broker.post.json');
      const postBindingEvidence = join(root, 'accounts.post.json');
      const compensatedBindingEvidence = join(root, 'accounts.compensated.json');
      writeFileSync(postBrokerEvidence, `${JSON.stringify(postBroker, null, 2)}\n`, {
        mode: 0o600,
      });
      writeFileSync(postBindingEvidence, `${JSON.stringify(postBindings, null, 2)}\n`, {
        mode: 0o600,
      });
      writeFileSync(
        compensatedBindingEvidence,
        `${JSON.stringify(compensatedBindings, null, 2)}\n`,
        { mode: 0o600 }
      );
      const brokerPostHash = journal.hashPath(postBrokerEvidence);
      const bindingPostHash = journal.hashPath(postBindingEvidence);
      const compensatedBindingHash = journal.hashPath(compensatedBindingEvidence);
      unlinkSync(postBrokerEvidence);
      unlinkSync(postBindingEvidence);
      unlinkSync(compensatedBindingEvidence);
      const paths = {
        packageTarget,
        packageBackup,
        registryTarget,
        registryBackup,
        brokerTarget,
        brokerBackup,
        bindingsTarget,
        bindingsBackup,
      };
      journal.prepare({
        transactionId: `90000000-0000-4000-8000-00000000001${
          evidence === 'pre-pre'
            ? '0'
            : evidence === 'binding-post'
              ? '1'
              : evidence === 'post-post'
                ? '2'
                : evidence === 'compensated'
                  ? '3'
                  : '4'
        }`,
        paths,
        preRecordHashes: {
          package: journal.hashPath(packageBackup),
          registry: journal.hashPath(registryBackup),
          broker: journal.hashPath(brokerBackup),
          bindings: journal.hashPath(bindingsBackup),
        },
        postRecordHashes: {
          package: 'absent',
          registry: 'absent',
          broker: 'absent',
          bindings: 'absent',
        },
        ownerGenerations: { previous: 1 },
        expectedStoreVersions: { registry: 2, broker: 1, bindings: 2 },
        workingStoreVersions: { registry: 2, broker: 1, bindings: 2 },
        brokerMutationIntent: {
          schema: 'connector-broker-mutation-v1',
          previous: {
            ownerId: previousOwner.ownerId,
            ownerGeneration: 1,
            recordHash: 'd'.repeat(64),
          },
          expectedPostStoreVersions: { broker: 2, bindings: 3 },
          expectedPostRecordHashes: {
            broker: brokerPostHash,
            bindings: bindingPostHash,
          },
          expectedCompensatedBinding: {
            storeVersion: 4,
            recordHash: compensatedBindingHash,
          },
        },
      } as never);
      journal.transition('package-swapped');
      journal.transition('registry-written');
      if (evidence === 'concurrent') {
        writeFileSync(bindingsTarget, `${JSON.stringify(concurrentBindings, null, 2)}\n`, {
          mode: 0o600,
        });
      } else if (evidence === 'compensated') {
        writeFileSync(bindingsTarget, `${JSON.stringify(compensatedBindings, null, 2)}\n`, {
          mode: 0o600,
        });
      } else if (evidence !== 'pre-pre') {
        writeFileSync(bindingsTarget, `${JSON.stringify(postBindings, null, 2)}\n`, {
          mode: 0o600,
        });
      }
      if (evidence === 'post-post') {
        writeFileSync(brokerTarget, `${JSON.stringify(postBroker, null, 2)}\n`, { mode: 0o600 });
      }

      const recover = () =>
        journal.recover({
          revokeOwner: vi.fn(),
          trustedContext: {
            userDataDir: root,
            pluginsRoot,
            registryTarget,
            brokerTarget,
            bindingsTarget,
            transactionArtifactsRoot: transactionRoot,
          },
        });
      if (evidence === 'concurrent') {
        expect(recover).toThrow('broker mutation evidence mismatch');
        expect(JSON.parse(readFileSync(bindingsTarget, 'utf8'))).toEqual(concurrentBindings);
        return;
      }
      expect(recover()).toBe('rolled-back');
      expect(JSON.parse(readFileSync(brokerTarget, 'utf8'))).toEqual(preBroker);
      expect(JSON.parse(readFileSync(bindingsTarget, 'utf8'))).toEqual(
        evidence === 'compensated' ? compensatedBindings : preBindings
      );
    }
  );

  it('cleans a strictly validated no-journal orphan transaction directory on startup', () => {
    const path = storagePath('orphan-cleanup');
    const root = join(path, '..');
    const pluginsRoot = join(root, 'plugins');
    const transactionRoot = join(pluginsRoot, '.connector-transaction-v1');
    mkdirSync(pluginsRoot, { recursive: true, mode: 0o700 });
    mkdirSync(join(transactionRoot, 'package', 'nested'), {
      recursive: true,
      mode: 0o700,
    });
    writeFileSync(join(transactionRoot, 'package', 'nested', 'payload'), 'staged', {
      mode: 0o600,
    });
    writeFileSync(
      join(transactionRoot, 'accounts.previous.json'),
      JSON.stringify({ schemaVersion: 2, storeVersion: 1, accounts: [], bindings: [] }),
      { mode: 0o600 }
    );
    const journal = new ConnectorTransactionJournal(join(root, 'connector-transaction-v1.json'), {
      userDataDir: root,
      pluginsRoot,
      registryTarget: join(root, 'plugins.json'),
      brokerTarget: join(root, 'connector-broker.json'),
      bindingsTarget: path,
      transactionArtifactsRoot: transactionRoot,
    });

    expect(journal.recover({ revokeOwner: vi.fn() })).toBe('none');
    expect(existsSync(transactionRoot)).toBe(false);
  });

  it('preserves and rejects an untrusted no-journal orphan transaction directory', () => {
    const path = storagePath('orphan-untrusted');
    const root = join(path, '..');
    const pluginsRoot = join(root, 'plugins');
    const transactionRoot = join(pluginsRoot, '.connector-transaction-v1');
    mkdirSync(transactionRoot, { recursive: true, mode: 0o700 });
    const sentinel = join(transactionRoot, 'unexpected-user-data');
    writeFileSync(sentinel, 'preserve');
    const journal = new ConnectorTransactionJournal(join(root, 'connector-transaction-v1.json'), {
      userDataDir: root,
      pluginsRoot,
      registryTarget: join(root, 'plugins.json'),
      brokerTarget: join(root, 'connector-broker.json'),
      bindingsTarget: path,
      transactionArtifactsRoot: transactionRoot,
    });

    expect(() => journal.recover({ revokeOwner: vi.fn() })).toThrow(ConnectorTransactionReadError);
    expect(readFileSync(sentinel, 'utf8')).toBe('preserve');
  });
});
