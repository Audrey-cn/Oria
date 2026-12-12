import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { McpRuntimeRegistry } from '@electron/modules/mcp/runtime-registry';
import { ConnectorBroker } from '@electron/modules/connectors/connector-broker';
import {
  CONNECTOR_TRANSACTION_STATES,
  ConnectorStore,
  ConnectorStoreReadError,
  ConnectorTransactionJournal,
  ConnectorTransactionReadError,
} from '@electron/modules/connectors/connector-store';
import { ApprovedStdioPolicy } from '@electron/modules/connectors/approved-stdio-policy';
import type { ConnectorOwner } from '@electron/modules/connectors/types';

const roots: string[] = [];

function createRoot(label: string): string {
  const root = mkdtempSync(join(tmpdir(), `newcc-${label}-`));
  roots.push(root);
  return root;
}

afterEach(() => {
  while (roots.length > 0) rmSync(roots.pop()!, { recursive: true, force: true });
});

function ownerFixture(root: string, suffix: string, enabled = true): ConnectorOwner {
  const executable = join(root, 'bin', 'connector');
  mkdirSync(join(root, 'bin'), { recursive: true });
  const executableBytes = Buffer.from('#!/bin/sh\nexit 0\n');
  writeFileSync(executable, executableBytes, { mode: 0o700 });
  chmodSync(executable, 0o700);
  const ownerId = `owner_${suffix.repeat(64).slice(0, 64)}` as ConnectorOwner['ownerId'];
  const provenance = {
    ownerId,
    pluginId: 'same-display-name',
    installedVersion: suffix === '1' ? '1.0.0' : '2.0.0',
    packageDigest: suffix.repeat(64).slice(0, 64),
    declarationDigest: (suffix === '1' ? 'a' : 'b').repeat(64),
    sourceKind: 'local' as const,
    installationKind: 'local-path' as const,
  };
  return {
    ownerId,
    pluginId: provenance.pluginId,
    packageRoot: root,
    packageDigest: provenance.packageDigest,
    declarationDigest: provenance.declarationDigest,
    enabled,
    inventory: {
      schemaVersion: 1,
      provenance,
      packageEntries: [
        {
          path: 'bin/connector',
          kind: 'regular-file',
          executable: true,
          byteLength: executableBytes.length,
          byteDigest: createHash('sha256').update(executableBytes).digest('hex'),
        },
      ],
      declarations: [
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

function connectedRegistry() {
  const request = vi.fn(async ({ method }: { method: string }) =>
    method === 'tools/list'
      ? { tools: [{ name: 'run', inputSchema: { type: 'object' } }] }
      : { content: [{ type: 'text', text: 'ok' }] }
  );
  const clients: Array<{ close: ReturnType<typeof vi.fn> }> = [];
  const registry = new McpRuntimeRegistry({
    createClient: () => {
      const client = {
        close: vi.fn(async () => undefined),
        connect: vi.fn(async () => undefined),
        request,
        onclose: undefined as (() => void) | undefined,
        onerror: undefined as ((error: Error) => void) | undefined,
      };
      clients.push(client);
      return client;
    },
    createTransport: () => ({ close: vi.fn(async () => undefined) }) as never,
    maxReconnectAttempts: 0,
  });
  return { registry, clients, request };
}

describe('ConnectorBroker lifecycle transactions', () => {
  it('rejects forged, nested-mutated, and cross-owner connector store plans', () => {
    const first = ownerFixture(createRoot('plan-first-owner'), '1');
    const second = ownerFixture(createRoot('plan-second-owner'), '2');

    const forgedStore = new ConnectorStore(join(createRoot('plan-forged-state'), 'connector-broker.json'));
    const forged = structuredClone(forgedStore.planUpsert(first));
    expect(() => forgedStore.upsert(first, { plan: forged })).toThrow('mutation plan');
    expect(forgedStore.snapshot().owners).toEqual([]);

    const mutatedStore = new ConnectorStore(join(createRoot('plan-mutated-state'), 'connector-broker.json'));
    const mutated = mutatedStore.planUpsert(first);
    expect(() => {
      (
        mutated.postSnapshot.owners[0] as unknown as { recordHash: string }
      ).recordHash = 'f'.repeat(64);
    }).toThrow();
    expect(mutatedStore.snapshot().owners).toEqual([]);

    const crossOwnerStore = new ConnectorStore(
      join(createRoot('plan-cross-owner-state'), 'connector-broker.json')
    );
    const crossOwner = crossOwnerStore.planUpsert(first);
    expect(() => crossOwnerStore.upsert(second, { plan: crossOwner })).toThrow('mutation plan');
    expect(crossOwnerStore.snapshot().owners).toEqual([]);

    const crossOperationStore = new ConnectorStore(
      join(createRoot('plan-cross-operation-state'), 'connector-broker.json')
    );
    const crossOperation = crossOperationStore.planUpsert(first);
    expect(() => crossOperationStore.remove(first.ownerId, crossOperation)).toThrow('mutation plan');
    expect(crossOperationStore.snapshot().owners).toEqual([]);
  });

  it('preserves a second-store broker mutation when a prepared replace plan conflicts before apply', async () => {
    const oldRoot = createRoot('plan-conflict-old');
    const nextRoot = createRoot('plan-conflict-next');
    const storageRoot = createRoot('plan-conflict-state');
    const storePath = join(storageRoot, 'connector-broker.json');
    const store = new ConnectorStore(storePath);
    const broker = new ConnectorBroker({
      store,
      runtimeRegistry: connectedRegistry().registry,
      toolRegistration: { registerOwnerTools: vi.fn(), unregisterOwnerTools: vi.fn() },
    });
    const previous = ownerFixture(oldRoot, '1');
    const next = ownerFixture(nextRoot, '2');
    await broker.stage(previous);
    const plan = store.planReplace(previous.ownerId, next);
    const concurrent = new ConnectorStore(storePath);
    concurrent.setEnabled(previous.ownerId, false);

    await expect(broker.replace(previous.ownerId, next, false, plan)).rejects.toThrow(
      'changed before planned mutation'
    );

    expect(new ConnectorStore(storePath).snapshot().owners).toEqual([
      expect.objectContaining({ ownerId: previous.ownerId, enabled: false }),
    ]);
  });

  it('serializes owner transactions and persists no command, environment, header, or token material', async () => {
    const packageRoot = createRoot('broker-store-package');
    const storageRoot = createRoot('broker-store-state');
    const runtime = connectedRegistry();
    const store = new ConnectorStore(join(storageRoot, 'connector-broker.json'));
    const broker = new ConnectorBroker({
      store,
      runtimeRegistry: runtime.registry,
      policy: new ApprovedStdioPolicy(),
      toolRegistration: { registerOwnerTools: vi.fn(), unregisterOwnerTools: vi.fn() },
    });
    const owner = ownerFixture(packageRoot, '1');

    await Promise.all([broker.stage(owner), broker.activate(owner.ownerId)]);
    const persisted = readFileSync(join(storageRoot, 'connector-broker.json'), 'utf8');
    expect(persisted).not.toContain('bin/connector');
    expect(persisted).not.toContain('--stdio');
    expect(persisted).not.toMatch(/command|cwd|env|header|oauth|token/i);
    expect(broker.snapshot().entries).toHaveLength(1);
  });

  it('replace synchronously unregisters and revokes the old owner before activating the new owner', async () => {
    const oldRoot = createRoot('broker-replace-old');
    const nextRoot = createRoot('broker-replace-next');
    const storageRoot = createRoot('broker-replace-state');
    const runtime = connectedRegistry();
    const events: string[] = [];
    const broker = new ConnectorBroker({
      store: new ConnectorStore(join(storageRoot, 'connector-broker.json')),
      runtimeRegistry: runtime.registry,
      policy: new ApprovedStdioPolicy(),
      toolRegistration: {
        registerOwnerTools: vi.fn(() => events.push('register')),
        unregisterOwnerTools: vi.fn(() => events.push('unregister')),
      },
    });
    const previous = ownerFixture(oldRoot, '1');
    const next = ownerFixture(nextRoot, '2');
    await broker.stage(previous);
    await broker.activate(previous.ownerId);
    events.length = 0;

    await broker.replace(previous.ownerId, next);
    expect(events[0]).toBe('unregister');
    expect(events).toContain('register');
    expect(broker.snapshot().entries.every((entry) => entry.pluginId === next.pluginId)).toBe(true);
  });

  it('disable persists first, unregisters synchronously, then closes only connector runtimes', async () => {
    const packageRoot = createRoot('broker-disable-package');
    const storageRoot = createRoot('broker-disable-state');
    const runtime = connectedRegistry();
    const userKey = { sourceKind: 'user-settings' as const, sourceId: 'same-display-name' };
    await runtime.registry.upsert(
      userKey,
      { type: 'stdio', command: '/user/owned' },
      {
        displayName: 'same-display-name',
      }
    );
    let storeWasDisabledAtUnregister = false;
    const store = new ConnectorStore(join(storageRoot, 'connector-broker.json'));
    const broker = new ConnectorBroker({
      store,
      runtimeRegistry: runtime.registry,
      policy: new ApprovedStdioPolicy(),
      toolRegistration: {
        registerOwnerTools: vi.fn(),
        unregisterOwnerTools: vi.fn(() => {
          storeWasDisabledAtUnregister = store.snapshot().owners.every((owner) => !owner.enabled);
        }),
      },
    });
    const owner = ownerFixture(packageRoot, '1');
    await broker.stage(owner);
    await broker.activate(owner.ownerId);

    const deactivation = broker.deactivate(owner.ownerId, 'disable');
    expect(storeWasDisabledAtUnregister).toBe(true);
    await deactivation;
    expect(runtime.registry.observe(userKey)).toBeDefined();
    expect(broker.snapshot().entries[0]?.status).toBe('disabled');
  });

  it('remove deletes only desired owner state and never same-name user MCP state', async () => {
    const packageRoot = createRoot('broker-remove-package');
    const storageRoot = createRoot('broker-remove-state');
    const runtime = connectedRegistry();
    const userKey = { sourceKind: 'user-settings' as const, sourceId: 'same-display-name' };
    await runtime.registry.upsert(userKey, { type: 'stdio', command: '/user/owned' });
    const broker = new ConnectorBroker({
      store: new ConnectorStore(join(storageRoot, 'connector-broker.json')),
      runtimeRegistry: runtime.registry,
      policy: new ApprovedStdioPolicy(),
      toolRegistration: { registerOwnerTools: vi.fn(), unregisterOwnerTools: vi.fn() },
    });
    const owner = ownerFixture(packageRoot, '1');
    await broker.stage(owner);
    await broker.activate(owner.ownerId);
    await broker.deactivate(owner.ownerId, 'remove');

    expect(runtime.registry.observe(userKey)).toBeDefined();
    expect(runtime.registry.list('connector')).toHaveLength(0);
    expect(broker.snapshot().entries).toHaveLength(0);
  });

  it('allocates a fresh owner generation when a revoked connector is re-enabled', async () => {
    const packageRoot = createRoot('broker-reenable-package');
    const storageRoot = createRoot('broker-reenable-state');
    const runtime = connectedRegistry();
    const store = new ConnectorStore(join(storageRoot, 'connector-broker.json'));
    const registered: Array<Array<{ execute: (input: Record<string, unknown>) => Promise<unknown> }>> = [];
    const broker = new ConnectorBroker({
      store,
      runtimeRegistry: runtime.registry,
      policy: new ApprovedStdioPolicy(),
      toolRegistration: {
        registerOwnerTools: vi.fn((_generation, tools) => registered.push(tools as never)),
        unregisterOwnerTools: vi.fn(),
      },
    });
    const owner = ownerFixture(packageRoot, '1');
    await broker.stage(owner);
    await broker.activate(owner.ownerId);
    const firstGeneration = store.snapshot().owners[0]!.ownerGeneration;
    const oldRun = registered.at(-1)![0]!.execute;

    await broker.deactivate(owner.ownerId, 'disable');
    await broker.stage({ ...owner, enabled: true });
    await broker.activate(owner.ownerId);

    const secondGeneration = store.snapshot().owners[0]!.ownerGeneration;
    expect(secondGeneration).toBeGreaterThan(firstGeneration);
    expect(broker.snapshot().entries[0]).toMatchObject({ status: 'ready', toolCount: 1 });
    expect(await oldRun({})).toMatchObject({ isError: true });
    expect(await registered.at(-1)![0]!.execute({})).not.toMatchObject({ isError: true });
  });

  it('rehydrates verified enabled owners and fails closed for unresolved owner evidence', async () => {
    const packageRoot = createRoot('broker-rehydrate-package');
    const storageRoot = createRoot('broker-rehydrate-state');
    const owner = ownerFixture(packageRoot, '1');
    const firstRuntime = connectedRegistry();
    const storePath = join(storageRoot, 'connector-broker.json');
    const first = new ConnectorBroker({
      store: new ConnectorStore(storePath),
      runtimeRegistry: firstRuntime.registry,
      policy: new ApprovedStdioPolicy(),
      toolRegistration: { registerOwnerTools: vi.fn(), unregisterOwnerTools: vi.fn() },
    });
    await first.stage(owner);
    await first.shutdown();

    const secondRuntime = connectedRegistry();
    const second = new ConnectorBroker({
      store: new ConnectorStore(storePath),
      runtimeRegistry: secondRuntime.registry,
      policy: new ApprovedStdioPolicy(),
      resolveOwner: async (ownerId) => (ownerId === owner.ownerId ? owner : undefined),
      toolRegistration: { registerOwnerTools: vi.fn(), unregisterOwnerTools: vi.fn() },
    });
    await second.rehydrate();
    expect(second.snapshot().entries[0]).toMatchObject({ status: 'ready', toolCount: 1 });

    const missing = new ConnectorBroker({
      store: new ConnectorStore(storePath),
      runtimeRegistry: connectedRegistry().registry,
      policy: new ApprovedStdioPolicy(),
      resolveOwner: async () => undefined,
      toolRegistration: { registerOwnerTools: vi.fn(), unregisterOwnerTools: vi.fn() },
    });
    await missing.rehydrate();
    expect(missing.snapshot().entries[0]).toMatchObject({
      status: 'degraded',
      errorCode: 'integrity_mismatch',
    });
  });

  it('hands recovered revocations to a fresh broker before enabled-owner rehydrate', async () => {
    const root = createRoot('broker-fresh-start-recovery');
    const pluginsRoot = join(root, 'plugins');
    const packageTarget = join(pluginsRoot, 'same-display-name');
    const transactionRoot = join(pluginsRoot, '.connector-transaction-v1');
    const owner = ownerFixture(packageTarget, '1');
    const storePath = join(root, 'connector-broker.json');
    const oldStore = new ConnectorStore(storePath);
    const oldRuntime = connectedRegistry();
    let oldClosure:
      | { execute(input: Record<string, unknown>): Promise<unknown> }
      | undefined;
    const oldBroker = new ConnectorBroker({
      store: oldStore,
      runtimeRegistry: oldRuntime.registry,
      policy: new ApprovedStdioPolicy(),
      toolRegistration: {
        registerOwnerTools: (_generation, tools) => {
          oldClosure = tools[0] as never;
        },
        unregisterOwnerTools: vi.fn(),
      },
    });
    await oldBroker.stage(owner);
    await oldBroker.activate(owner.ownerId);
    const oldGeneration = oldStore.snapshot().owners[0]!.ownerGeneration;

    mkdirSync(transactionRoot, { recursive: true });
    const registryTarget = join(root, 'plugins.json');
    writeFileSync(registryTarget, JSON.stringify({ schemaVersion: 2, plugins: [] }));
    const paths = {
      packageTarget,
      packageBackup: join(transactionRoot, 'previous'),
      registryTarget,
      registryBackup: join(transactionRoot, 'plugins.previous.json'),
      brokerTarget: storePath,
      brokerBackup: join(transactionRoot, 'broker.previous.json'),
    };
    cpSync(packageTarget, paths.packageBackup, { recursive: true });
    cpSync(registryTarget, paths.registryBackup);
    cpSync(storePath, paths.brokerBackup);
    const journalPath = join(root, 'connector-transaction-v1.json');
    const oldJournal = new ConnectorTransactionJournal(journalPath);
    oldJournal.prepare({
      transactionId: '10000000-0000-4000-8000-000000000008',
      paths,
      preRecordHashes: {
        package: oldJournal.hashPath(paths.packageBackup),
        registry: oldJournal.hashPath(paths.registryBackup),
        broker: oldJournal.hashPath(paths.brokerBackup),
        bindings: 'absent',
      },
      postRecordHashes: {
        package: oldJournal.hashPath(paths.packageTarget),
        registry: oldJournal.hashPath(paths.registryTarget),
        broker: oldJournal.hashPath(paths.brokerTarget),
        bindings: 'absent',
      },
      ownerGenerations: { previous: oldGeneration },
      expectedStoreVersions: {
        registry: 2,
        broker: oldStore.snapshot().storeVersion,
        bindings: 0,
      },
    });
    for (const state of CONNECTOR_TRANSACTION_STATES.slice(1, -1)) oldJournal.transition(state);
    await oldRuntime.registry.shutdown();

    const freshRuntime = connectedRegistry();
    const freshJournal = new ConnectorTransactionJournal(journalPath, {
      userDataDir: root,
      pluginsRoot,
      registryTarget,
      brokerTarget: storePath,
      transactionArtifactsRoot: transactionRoot,
    });
    const recoveredGenerations: number[] = [];
    expect(
      freshJournal.recover({
        revokeOwner: (generation) => {
          recoveredGenerations.push(generation);
          freshRuntime.registry.revokeOwner(generation);
        },
      })
    ).toBe('committed');
    const freshStore = new ConnectorStore(storePath);
    const freshBroker = new ConnectorBroker({
      store: freshStore,
      runtimeRegistry: freshRuntime.registry,
      policy: new ApprovedStdioPolicy(),
      resolveOwner: async () => owner,
      recoveredOwnerGenerations: recoveredGenerations,
      toolRegistration: { registerOwnerTools: vi.fn(), unregisterOwnerTools: vi.fn() },
    });
    await freshBroker.rehydrate();

    expect(recoveredGenerations).toEqual([oldGeneration]);
    expect(freshStore.snapshot().owners[0]!.ownerGeneration).toBeGreaterThan(oldGeneration);
    expect(freshBroker.snapshot().entries[0]).toMatchObject({ status: 'ready', toolCount: 1 });
    await expect(oldClosure!.execute({})).resolves.toMatchObject({ isError: true });
  });
});

describe('connector transaction journal recovery', () => {
  it.each(CONNECTOR_TRANSACTION_STATES.slice(0, -2))(
    'restores the last complete tuple after a stop at %s',
    (stopState) => {
      const root = createRoot(`connector-journal-${stopState}`);
      const pluginsRoot = join(root, 'plugins');
      const transactionRoot = join(pluginsRoot, '.connector-transaction-v1');
      const paths = {
        packageTarget: join(pluginsRoot, 'plugin-package'),
        packageBackup: join(transactionRoot, 'previous'),
        registryTarget: join(root, 'plugins.json'),
        registryBackup: join(transactionRoot, 'plugins.previous.json'),
        brokerTarget: join(root, 'connector-broker.json'),
        brokerBackup: join(transactionRoot, 'broker.previous.json'),
      };
      mkdirSync(paths.packageTarget, { recursive: true });
      mkdirSync(paths.packageBackup, { recursive: true });
      writeFileSync(join(paths.packageTarget, 'version'), 'new');
      writeFileSync(join(paths.packageBackup, 'version'), 'old');
      writeFileSync(
        paths.registryTarget,
        JSON.stringify({ schemaVersion: 2, marker: 'new-registry' })
      );
      writeFileSync(
        paths.registryBackup,
        JSON.stringify({ schemaVersion: 2, marker: 'old-registry' })
      );
      writeFileSync(
        paths.brokerTarget,
        JSON.stringify({ schemaVersion: 1, storeVersion: 3, marker: 'new-broker' })
      );
      writeFileSync(
        paths.brokerBackup,
        JSON.stringify({ schemaVersion: 1, storeVersion: 3, marker: 'old-broker' })
      );
      const revokeOwner = vi.fn();
      const journal = new ConnectorTransactionJournal(join(root, 'connector-transaction.json'));
      journal.prepare({
        transactionId: '10000000-0000-4000-8000-000000000001',
        paths,
        preRecordHashes: {
          package: journal.hashPath(paths.packageBackup),
          registry: journal.hashPath(paths.registryBackup),
          broker: journal.hashPath(paths.brokerBackup),
          bindings: 'absent',
        },
        postRecordHashes: {
          package: journal.hashPath(paths.packageTarget),
          registry: journal.hashPath(paths.registryTarget),
          broker: journal.hashPath(paths.brokerTarget),
          bindings: 'absent',
        },
        ownerGenerations: { previous: 4, next: 5 },
        expectedStoreVersions: { registry: 2, broker: 3, bindings: 0 },
      });
      for (const state of CONNECTOR_TRANSACTION_STATES.slice(1)) {
        if (
          CONNECTOR_TRANSACTION_STATES.indexOf(state) >
          CONNECTOR_TRANSACTION_STATES.indexOf(stopState)
        )
          break;
        journal.transition(state);
      }

      journal.recover({
        revokeOwner,
        trustedContext: {
          userDataDir: root,
          pluginsRoot,
          registryTarget: paths.registryTarget,
          brokerTarget: paths.brokerTarget,
          transactionArtifactsRoot: transactionRoot,
        },
      } as never);
      expect(readFileSync(join(paths.packageTarget, 'version'), 'utf8')).toBe('old');
      expect(JSON.parse(readFileSync(paths.registryTarget, 'utf8'))).toMatchObject({
        marker: 'old-registry',
      });
      expect(JSON.parse(readFileSync(paths.brokerTarget, 'utf8'))).toMatchObject({
        marker: 'old-broker',
      });
      expect(revokeOwner).toHaveBeenCalledWith(4);
      expect(revokeOwner).toHaveBeenCalledWith(5);
      expect(existsSync(paths.packageTarget)).toBe(true);
    }
  );

  it('keeps the committed tuple and never deletes the last known-good package', () => {
    const root = createRoot('connector-journal-committed');
    const pluginsRoot = join(root, 'plugins');
    const transaction = join(pluginsRoot, '.connector-transaction-v1');
    const packageTarget = join(pluginsRoot, 'plugin-package');
    const packageBackup = join(transaction, 'previous');
    mkdirSync(packageTarget, { recursive: true });
    mkdirSync(packageBackup, { recursive: true });
    writeFileSync(join(packageTarget, 'version'), 'new');
    writeFileSync(join(packageBackup, 'version'), 'old');
    const registryTarget = join(root, 'plugins.json');
    const brokerTarget = join(root, 'connector-broker.json');
    const registryBackup = join(transaction, 'plugins.previous.json');
    const brokerBackup = join(transaction, 'broker.previous.json');
    writeFileSync(
      registryTarget,
      JSON.stringify({ schemaVersion: 2, marker: 'new-registry' })
    );
    writeFileSync(
      brokerTarget,
      JSON.stringify({ schemaVersion: 1, storeVersion: 3, marker: 'new-broker' })
    );
    writeFileSync(
      registryBackup,
      JSON.stringify({ schemaVersion: 2, marker: 'old-registry' })
    );
    writeFileSync(
      brokerBackup,
      JSON.stringify({ schemaVersion: 1, storeVersion: 3, marker: 'old-broker' })
    );
    const journal = new ConnectorTransactionJournal(join(root, 'connector-transaction.json'));
    journal.prepare({
      transactionId: '10000000-0000-4000-8000-000000000002',
      paths: {
        packageTarget,
        packageBackup,
        registryTarget,
        registryBackup,
        brokerTarget,
        brokerBackup,
      },
      preRecordHashes: {
        package: journal.hashPath(packageBackup),
        registry: journal.hashPath(registryBackup),
        broker: journal.hashPath(brokerBackup),
        bindings: 'absent',
      },
      postRecordHashes: {
        package: journal.hashPath(packageTarget),
        registry: journal.hashPath(registryTarget),
        broker: journal.hashPath(brokerTarget),
        bindings: 'absent',
      },
      ownerGenerations: { previous: 4, next: 5 },
      expectedStoreVersions: { registry: 2, broker: 3, bindings: 0 },
    });
    for (const state of CONNECTOR_TRANSACTION_STATES.slice(1, -1)) journal.transition(state);
    journal.recover({
      revokeOwner: vi.fn(),
      trustedContext: {
        userDataDir: root,
        pluginsRoot,
        registryTarget,
        brokerTarget,
        transactionArtifactsRoot: transaction,
      },
    } as never);

    expect(readFileSync(join(packageTarget, 'version'), 'utf8')).toBe('new');
    expect(existsSync(packageTarget)).toBe(true);
  });

  it('fails closed on unknown/corrupt journal without overwriting evidence', () => {
    const root = createRoot('connector-journal-corrupt');
    const journalPath = join(root, 'connector-transaction.json');
    writeFileSync(journalPath, '{"schemaVersion":999,"secret":"do-not-overwrite"}');
    const before = readFileSync(journalPath, 'utf8');
    const journal = new ConnectorTransactionJournal(journalPath);

    expect(() => journal.recover({ revokeOwner: vi.fn() })).toThrow(ConnectorTransactionReadError);
    expect(readFileSync(journalPath, 'utf8')).toBe(before);
  });

  it('fails closed on unknown nested journal fields without deleting evidence', () => {
    const root = createRoot('connector-journal-hidden-field');
    const journalPath = join(root, 'connector-transaction.json');
    const journal = new ConnectorTransactionJournal(journalPath);
    journal.prepare({
      transactionId: '10000000-0000-4000-8000-000000000003',
      paths: {
        packageTarget: join(root, 'plugin-package'),
        packageBackup: join(root, 'transaction', 'package.previous'),
        registryTarget: join(root, 'plugins.json'),
        registryBackup: join(root, 'transaction', 'plugins.previous.json'),
        brokerTarget: join(root, 'connector-broker.json'),
        brokerBackup: join(root, 'transaction', 'broker.previous.json'),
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
      ownerGenerations: {},
      expectedStoreVersions: { registry: 2, broker: 0, bindings: 0 },
    });
    const persisted = JSON.parse(readFileSync(journalPath, 'utf8')) as {
      paths: Record<string, string>;
    };
    persisted.paths.command = join(root, 'hidden-command');
    writeFileSync(journalPath, JSON.stringify(persisted));
    const before = readFileSync(journalPath, 'utf8');

    expect(() => journal.recover({ revokeOwner: vi.fn() })).toThrow(ConnectorTransactionReadError);
    expect(readFileSync(journalPath, 'utf8')).toBe(before);
  });

  it.each([
    ['MCP settings', 'mcp-settings.json'],
    ['database', 'new-cc.sqlite'],
    ['managed parent', 'plugins'],
    ['adjacent transaction', 'plugins/.install-other-123/previous'],
  ] as const)('rejects a journal backup alias targeting %s', (_label, victimRelativePath) => {
    const root = createRoot('connector-journal-path-attack');
    const pluginsRoot = join(root, 'plugins');
    const transactionRoot = join(pluginsRoot, '.connector-transaction-v1');
    mkdirSync(transactionRoot, { recursive: true });
    const victim = join(root, victimRelativePath);
    if (victimRelativePath === 'plugins') {
      writeFileSync(join(pluginsRoot, 'parent-sentinel'), 'preserve');
    } else {
      mkdirSync(join(victim, '..'), { recursive: true });
      writeFileSync(victim, 'preserve');
    }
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
      transactionId: '10000000-0000-4000-8000-000000000004',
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
    for (const state of CONNECTOR_TRANSACTION_STATES.slice(1, -1)) journal.transition(state);
    const record = JSON.parse(readFileSync(journalPath, 'utf8')) as {
      paths: Record<string, string>;
    };
    record.paths.packageBackup = victim;
    writeFileSync(journalPath, JSON.stringify(record));

    expect(() =>
      journal.recover({
        revokeOwner: vi.fn(),
        trustedContext: {
          userDataDir: root,
          pluginsRoot,
          registryTarget: join(root, 'plugins.json'),
          brokerTarget: join(root, 'connector-broker.json'),
          transactionArtifactsRoot: transactionRoot,
        },
      } as never)
    ).toThrow(ConnectorTransactionReadError);
    expect(existsSync(victimRelativePath === 'plugins' ? pluginsRoot : victim)).toBe(true);
  });

  it('rejects a committed journal whose complete evidence tuple is redirected to a sibling transaction', () => {
    const root = createRoot('connector-journal-sibling-tuple');
    const pluginsRoot = join(root, 'plugins');
    const trustedTransactionRoot = join(pluginsRoot, '.connector-transaction-v1');
    const siblingTransactionRoot = join(pluginsRoot, '.install-fixture-adjacent');
    const packageTarget = join(pluginsRoot, 'fixture');
    mkdirSync(join(packageTarget, 'payload'), { recursive: true });
    writeFileSync(join(packageTarget, 'payload', 'current'), 'current');
    mkdirSync(join(siblingTransactionRoot, 'previous'), { recursive: true });
    writeFileSync(join(siblingTransactionRoot, 'previous', 'sentinel'), 'preserve');
    const registryTarget = join(root, 'plugins.json');
    const brokerTarget = join(root, 'connector-broker.json');
    writeFileSync(registryTarget, JSON.stringify({ schemaVersion: 2, plugins: [] }));
    writeFileSync(
      brokerTarget,
      JSON.stringify({ schemaVersion: 1, storeVersion: 1, owners: [] })
    );
    const paths = {
      packageTarget,
      packageBackup: join(siblingTransactionRoot, 'previous'),
      registryTarget,
      registryBackup: join(siblingTransactionRoot, 'plugins.previous.json'),
      brokerTarget,
      brokerBackup: join(siblingTransactionRoot, 'broker.previous.json'),
    };
    writeFileSync(paths.registryBackup, JSON.stringify({ schemaVersion: 2, plugins: [] }));
    writeFileSync(
      paths.brokerBackup,
      JSON.stringify({ schemaVersion: 1, storeVersion: 1, owners: [] })
    );
    const journalPath = join(root, 'connector-transaction-v1.json');
    const journal = new ConnectorTransactionJournal(journalPath);
    journal.prepare({
      transactionId: '10000000-0000-4000-8000-000000000007',
      paths,
      preRecordHashes: {
        package: journal.hashPath(paths.packageBackup),
        registry: journal.hashPath(paths.registryBackup),
        broker: journal.hashPath(paths.brokerBackup),
        bindings: 'absent',
      },
      postRecordHashes: {
        package: journal.hashPath(paths.packageTarget),
        registry: journal.hashPath(paths.registryTarget),
        broker: journal.hashPath(paths.brokerTarget),
        bindings: 'absent',
      },
      ownerGenerations: {},
      expectedStoreVersions: { registry: 2, broker: 1, bindings: 0 },
    });
    for (const state of CONNECTOR_TRANSACTION_STATES.slice(1, -1)) journal.transition(state);

    expect(() =>
      journal.recover({
        revokeOwner: vi.fn(),
        trustedContext: {
          userDataDir: root,
          pluginsRoot,
          registryTarget,
          brokerTarget,
          transactionArtifactsRoot: trustedTransactionRoot,
        },
      } as never)
    ).toThrow(ConnectorTransactionReadError);
    expect(existsSync(paths.packageBackup)).toBe(true);
    expect(existsSync(paths.registryBackup)).toBe(true);
    expect(existsSync(paths.brokerBackup)).toBe(true);
  });

  it('reloads the cached ConnectorStore after rollback before the next broker write', () => {
    const root = createRoot('connector-journal-store-reload');
    const pluginsRoot = join(root, 'plugins');
    const transactionRoot = join(pluginsRoot, '.connector-transaction-v1');
    const oldPackage = createRoot('connector-journal-store-old-package');
    const nextPackage = createRoot('connector-journal-store-next-package');
    mkdirSync(transactionRoot, { recursive: true });
    const store = new ConnectorStore(join(root, 'connector-broker.json'));
    const previousOwner = ownerFixture(oldPackage, '1');
    const nextOwner = ownerFixture(nextPackage, '2');
    store.upsert(previousOwner);
    const previousSnapshot = store.snapshot();
    const paths = {
      packageTarget: join(pluginsRoot, 'fixture'),
      packageBackup: join(transactionRoot, 'previous'),
      registryTarget: join(root, 'plugins.json'),
      registryBackup: join(transactionRoot, 'plugins.previous.json'),
      brokerTarget: store.filePath,
      brokerBackup: join(transactionRoot, 'broker.previous.json'),
    };
    writeFileSync(paths.registryTarget, JSON.stringify({ schemaVersion: 2, plugins: [] }));
    cpSync(paths.registryTarget, paths.registryBackup);
    cpSync(paths.brokerTarget, paths.brokerBackup);
    const journal = new ConnectorTransactionJournal(join(root, 'connector-transaction-v1.json'));
    journal.prepare({
      transactionId: '10000000-0000-4000-8000-000000000005',
      paths,
      preRecordHashes: {
        package: 'absent',
        registry: journal.hashPath(paths.registryBackup),
        broker: journal.hashPath(paths.brokerBackup),
        bindings: 'absent',
      },
      postRecordHashes: {
        package: 'absent',
        registry: 'absent',
        broker: 'absent',
        bindings: 'absent',
      },
      ownerGenerations: {},
      expectedStoreVersions: {
        registry: 2,
        broker: previousSnapshot.storeVersion,
        bindings: 0,
      },
    });
    store.replace(previousOwner.ownerId, nextOwner);
    for (const state of ['package-swapped', 'registry-written', 'broker-written'] as const) {
      journal.transition(state, {
        workingStoreVersions: {
          registry: 2,
          broker: store.snapshot().storeVersion,
          bindings: 0,
        },
      });
    }

    journal.recover({
      revokeOwner: vi.fn(),
      trustedContext: {
        userDataDir: root,
        pluginsRoot,
        registryTarget: paths.registryTarget,
        brokerTarget: paths.brokerTarget,
        transactionArtifactsRoot: transactionRoot,
      },
      reloadBrokerStore: () => store.reload(),
    } as never);

    expect(store.snapshot()).toEqual(previousSnapshot);
    store.setEnabled(previousOwner.ownerId, false);
    expect(store.snapshot().owners).toEqual([
      expect.objectContaining({ ownerId: previousOwner.ownerId, enabled: false }),
    ]);
  });

  it('rejects recovery when expected store versions do not match the recovery tuple', () => {
    const root = createRoot('connector-journal-version-mismatch');
    const pluginsRoot = join(root, 'plugins');
    const transactionRoot = join(pluginsRoot, '.connector-transaction-v1');
    mkdirSync(transactionRoot, { recursive: true });
    const paths = {
      packageTarget: join(pluginsRoot, 'fixture'),
      packageBackup: join(transactionRoot, 'previous'),
      registryTarget: join(root, 'plugins.json'),
      registryBackup: join(transactionRoot, 'plugins.previous.json'),
      brokerTarget: join(root, 'connector-broker.json'),
      brokerBackup: join(transactionRoot, 'broker.previous.json'),
    };
    writeFileSync(paths.registryBackup, JSON.stringify({ schemaVersion: 2, plugins: [] }));
    writeFileSync(
      paths.brokerBackup,
      JSON.stringify({ schemaVersion: 1, storeVersion: 4, owners: [] })
    );
    const journal = new ConnectorTransactionJournal(join(root, 'connector-transaction-v1.json'));
    journal.prepare({
      transactionId: '10000000-0000-4000-8000-000000000006',
      paths,
      preRecordHashes: {
        package: 'absent',
        registry: journal.hashPath(paths.registryBackup),
        broker: journal.hashPath(paths.brokerBackup),
        bindings: 'absent',
      },
      postRecordHashes: {
        package: 'absent',
        registry: 'absent',
        broker: 'absent',
        bindings: 'absent',
      },
      ownerGenerations: {},
      expectedStoreVersions: { registry: 2, broker: 999, bindings: 0 },
    });
    journal.transition('package-swapped');

    expect(() =>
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
    ).toThrow(ConnectorTransactionReadError);
  });

  it('rejects symlinked stores, permissive POSIX stores, and duplicate owner generations', () => {
    const root = createRoot('connector-store-safe-read');
    const storePath = join(root, 'connector-broker.json');
    const external = join(root, 'external.json');
    writeFileSync(
      external,
      JSON.stringify({ schemaVersion: 1, storeVersion: 0, owners: [] }),
      { mode: 0o600 }
    );
    symlinkSync(external, storePath);
    expect(() => new ConnectorStore(storePath).snapshot()).toThrow(ConnectorStoreReadError);
    rmSync(storePath);
    cpSync(external, storePath);
    chmodSync(storePath, 0o644);
    if (process.platform === 'win32') {
      expect(new ConnectorStore(storePath).snapshot()).toMatchObject({ owners: [] });
    } else {
      expect(() => new ConnectorStore(storePath).snapshot()).toThrow(ConnectorStoreReadError);
    }
    writeFileSync(
      storePath,
      JSON.stringify({
        schemaVersion: 1,
        storeVersion: 2,
        owners: [
          {
            ownerId: `owner_${'1'.repeat(64)}`,
            pluginId: 'one',
            enabled: true,
            recordHash: 'a'.repeat(64),
            ownerGeneration: 1,
            entries: [],
          },
          {
            ownerId: `owner_${'2'.repeat(64)}`,
            pluginId: 'two',
            enabled: true,
            recordHash: 'b'.repeat(64),
            ownerGeneration: 1,
            entries: [],
          },
        ],
      }),
      { mode: 0o600 }
    );
    expect(() => new ConnectorStore(storePath).snapshot()).toThrow(ConnectorStoreReadError);
  });
});
