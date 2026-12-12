import {
  chmodSync,
  mkdirSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtempSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { McpRuntimeRegistry } from '@electron/modules/mcp/runtime-registry';
import { ConnectorBroker } from '@electron/modules/connectors/connector-broker';
import { ConnectorStore } from '@electron/modules/connectors/connector-store';
import {
  ApprovedStdioPolicy,
  ApprovedStdioPolicyError,
} from '@electron/modules/connectors/approved-stdio-policy';
import type { ConnectorOwner } from '@electron/modules/connectors/types';
import type { ConnectorRuntimeSnapshot } from '@electron/shared/connector-snapshot';

type Deferred<T> = {
  promise: Promise<T>;
  resolve(value: T): void;
  reject(error: unknown): void;
};

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

function ownerFixture(
  root: string,
  options: {
    ownerId?: string;
    pluginId?: string;
    enabled?: boolean;
    requiredComponents?: string[];
  } = {}
): ConnectorOwner {
  const executable = join(root, 'bin', 'connector');
  mkdirSync(join(root, 'bin'), { recursive: true });
  const executableBytes = Buffer.from('#!/bin/sh\nexit 0\n');
  writeFileSync(executable, executableBytes, { mode: 0o700 });
  chmodSync(executable, 0o700);
  const ownerId = (options.ownerId ?? 'owner_a'.padEnd(70, 'a')) as ConnectorOwner['ownerId'];
  const pluginId = options.pluginId ?? 'fixture-plugin';
  const provenance = {
    ownerId,
    pluginId,
    installedVersion: '1.0.0',
    packageDigest: 'a'.repeat(64),
    declarationDigest: 'b'.repeat(64),
    sourceKind: 'local' as const,
    installationKind: 'local-path' as const,
  };
  return {
    ownerId,
    pluginId,
    packageRoot: root,
    enabled: options.enabled ?? true,
    packageDigest: provenance.packageDigest,
    declarationDigest: provenance.declarationDigest,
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
          requiredComponents: options.requiredComponents ?? [],
        },
      ],
    },
  };
}

function mcpEntry(entries: readonly ConnectorRuntimeSnapshot[]): ConnectorRuntimeSnapshot {
  const entry = entries.find((candidate) => candidate.kind === 'mcp');
  if (!entry) throw new Error('Expected MCP entry.');
  return entry;
}

function runtimeHarness(listResult: Deferred<{ tools: Array<Record<string, unknown>> }>) {
  const request = vi.fn(() => listResult.promise);
  const client = {
    close: vi.fn(async () => undefined),
    connect: vi.fn(async () => undefined),
    request,
    onclose: undefined as (() => void) | undefined,
    onerror: undefined as ((error: Error) => void) | undefined,
  };
  const transport = { close: vi.fn(async () => undefined) };
  return {
    client,
    transport,
    registry: new McpRuntimeRegistry({
      createClient: () => client,
      createTransport: () => transport as never,
      maxReconnectAttempts: 0,
    }),
  };
}

const roots: string[] = [];

function createRoot(label: string): string {
  const root = mkdtempSync(join(tmpdir(), `newcc-${label}-`));
  roots.push(root);
  return root;
}

afterEach(() => {
  while (roots.length > 0) rmSync(roots.pop()!, { recursive: true, force: true });
});

describe('ConnectorBroker readiness', () => {
  it('rechecks the closed stdio policy and rejects extra execution fields or shell arguments', () => {
    const packageRoot = createRoot('broker-policy-package');
    const owner = ownerFixture(packageRoot);
    const declaration = owner.inventory.declarations[0]!;
    if (declaration.kind !== 'mcp') throw new Error('Expected MCP fixture.');
    const policy = new ApprovedStdioPolicy();

    const declarationWithExecutionFields = {
      ...declaration,
      runtime: {
        ...declaration.runtime,
        cwd: '/tmp/private',
        env: { SECRET: 'fixture-secret' },
      },
    } as never;
    expect(() =>
      policy.resolve(
        {
          ...owner,
          inventory: { ...owner.inventory, declarations: [declarationWithExecutionFields] },
        },
        declarationWithExecutionFields
      )
    ).toThrow('policy');
    for (const argument of [
      'https://evil.test/payload',
      '/etc/passwd',
      '@/tmp/evil',
      'config/connector.json',
    ]) {
      const indirectDeclaration = {
        ...declaration,
        runtime: { ...declaration.runtime, args: [argument] },
      };
      expect(() =>
        policy.resolve(
          {
            ...owner,
            inventory: { ...owner.inventory, declarations: [indirectDeclaration] },
          },
          indirectDeclaration
        )
      ).toThrow('policy');
    }
    const declarationWithShellArgument = {
      ...declaration,
      runtime: { ...declaration.runtime, args: ['--stdio; touch /tmp/owned'] },
    };
    expect(() =>
      policy.resolve(
        {
          ...owner,
          inventory: { ...owner.inventory, declarations: [declarationWithShellArgument] },
        },
        declarationWithShellArgument
      )
    ).toThrow('policy');
    expect(policy.resolve(owner, declaration)).toEqual({
      type: 'stdio',
      command: realpathSync(join(packageRoot, 'bin', 'connector')),
      args: ['--stdio'],
    });
  });

  it('matches the parser contract by not requiring a POSIX executable bit on Windows', () => {
    const packageRoot = createRoot('broker-policy-windows-package');
    const owner = ownerFixture(packageRoot);
    const declaration = owner.inventory.declarations[0]!;
    if (declaration.kind !== 'mcp') throw new Error('Expected MCP fixture.');
    const executable = join(packageRoot, 'bin', 'connector');
    chmodSync(executable, 0o600);
    const windowsOwner: ConnectorOwner = {
      ...owner,
      inventory: {
        ...owner.inventory,
        packageEntries: owner.inventory.packageEntries.map((entry) => ({
          ...entry,
          executable: false,
        })),
      },
    };

    expect(new ApprovedStdioPolicy('win32').resolve(windowsOwner, declaration)).toEqual({
      type: 'stdio',
      command: realpathSync(executable),
      args: ['--stdio'],
    });
    expect(() => new ApprovedStdioPolicy('linux').resolve(windowsOwner, declaration)).toThrow(
      'integrity'
    );
  });

  const executableAlterations = (['bytes', 'mode', 'symlink', 'replacement'] as const).filter(
    (alteration) => process.platform !== 'win32' || alteration !== 'mode'
  );

  it.each(executableAlterations)(
    'fails closed when executable %s changes after provenance capture',
    (alteration) => {
      const packageRoot = createRoot(`broker-policy-${alteration}`);
      const owner = ownerFixture(packageRoot);
      const declaration = owner.inventory.declarations[0]!;
      if (declaration.kind !== 'mcp') throw new Error('Expected MCP fixture.');
      const executable = join(packageRoot, 'bin', 'connector');
      if (alteration === 'bytes') {
        writeFileSync(executable, '#!/bin/sh\necho changed\n', { mode: 0o700 });
      } else if (alteration === 'mode') {
        chmodSync(executable, 0o600);
      } else if (alteration === 'symlink') {
        const target = join(packageRoot, 'bin', 'alternate');
        writeFileSync(target, '#!/bin/sh\necho alternate\n', { mode: 0o700 });
        rmSync(executable);
        symlinkSync(target, executable);
      } else {
        const replacement = join(packageRoot, 'bin', 'replacement');
        writeFileSync(replacement, '#!/bin/sh\necho replacement\n', { mode: 0o700 });
        renameSync(replacement, executable);
      }

      expect(() => new ApprovedStdioPolicy().resolve(owner, declaration)).toThrow('integrity');
    }
  );

  it('rechecks the verified executable after transport construction and immediately before start', async () => {
    const packageRoot = createRoot('broker-policy-launch-swap');
    const storageRoot = createRoot('broker-policy-launch-swap-store');
    const owner = ownerFixture(packageRoot);
    const executable = join(packageRoot, 'bin', 'connector');
    const delegateStart = vi.fn(async () => undefined);
    const transport = { start: delegateStart, close: vi.fn(async () => undefined) };
    const client = {
      close: vi.fn(async () => undefined),
      connect: vi.fn(async (candidate: { start(): Promise<void> }) => {
        const replacement = join(packageRoot, 'bin', 'replacement');
        writeFileSync(replacement, '#!/bin/sh\necho swapped\n', { mode: 0o700 });
        renameSync(replacement, executable);
        await candidate.start();
      }),
      request: vi.fn(async () => ({ tools: [] })),
      onclose: undefined as (() => void) | undefined,
      onerror: undefined as ((error: Error) => void) | undefined,
    };
    const createTransport = vi.fn(() => transport as never);
    const runtimeRegistry = new McpRuntimeRegistry({
      createClient: () => client,
      createTransport,
      maxReconnectAttempts: 0,
    });
    const policy = new ApprovedStdioPolicy();
    const broker = new ConnectorBroker({
      store: new ConnectorStore(join(storageRoot, 'connector-broker.json')),
      runtimeRegistry,
      policy,
      toolRegistration: { registerOwnerTools: vi.fn(), unregisterOwnerTools: vi.fn() },
    });
    await broker.stage(owner);

    await broker.activate(owner.ownerId);

    expect(createTransport).toHaveBeenCalledTimes(1);
    expect(delegateStart).not.toHaveBeenCalled();
    expect(mcpEntry(broker.snapshot().entries)).toMatchObject({
      status: 'degraded',
      errorCode: 'integrity_mismatch',
    });
    expect(runtimeRegistry.list('connector')).toHaveLength(0);
  });

  it('publishes discovering after connection and only current successful discovery becomes ready', async () => {
    const packageRoot = createRoot('broker-ready-package');
    const storageRoot = createRoot('broker-ready-store');
    const listing = deferred<{ tools: Array<Record<string, unknown>> }>();
    const runtime = runtimeHarness(listing);
    const registerOwnerTools = vi.fn();
    const broker = new ConnectorBroker({
      store: new ConnectorStore(join(storageRoot, 'connector-broker.json')),
      runtimeRegistry: runtime.registry,
      policy: new ApprovedStdioPolicy(),
      toolRegistration: { registerOwnerTools, unregisterOwnerTools: vi.fn() },
    });
    const owner = ownerFixture(packageRoot);
    await broker.stage(owner);

    const activation = broker.activate(owner.ownerId);
    await vi.waitFor(() => expect(mcpEntry(broker.snapshot().entries).status).toBe('discovering'));
    expect(mcpEntry(broker.snapshot().entries)).not.toHaveProperty('toolCount');

    listing.resolve({ tools: [] });
    await activation;
    expect(mcpEntry(broker.snapshot().entries)).toMatchObject({ status: 'ready', toolCount: 0 });
    expect(registerOwnerTools).not.toHaveBeenCalled();
  });

  it('maps failed or caught discovery to degraded without stale tool count', async () => {
    const packageRoot = createRoot('broker-failed-package');
    const storageRoot = createRoot('broker-failed-store');
    const listing = deferred<{ tools: Array<Record<string, unknown>> }>();
    const runtime = runtimeHarness(listing);
    const broker = new ConnectorBroker({
      store: new ConnectorStore(join(storageRoot, 'connector-broker.json')),
      runtimeRegistry: runtime.registry,
      policy: new ApprovedStdioPolicy(),
      toolRegistration: { registerOwnerTools: vi.fn(), unregisterOwnerTools: vi.fn() },
    });
    const owner = ownerFixture(packageRoot);
    await broker.stage(owner);
    const activation = broker.activate(owner.ownerId);
    listing.reject(new Error('secret discovery failure'));
    await activation;

    expect(mcpEntry(broker.snapshot().entries)).toEqual(
      expect.objectContaining({ status: 'degraded', errorCode: 'discovery_failed' })
    );
    expect(mcpEntry(broker.snapshot().entries)).not.toHaveProperty('toolCount');
  });

  it.each(['integrity', 'policy'] as const)(
    'fully removes a previously ready runtime after %s loss',
    async (loss) => {
      const packageRoot = createRoot(`broker-${loss}-loss-package`);
      const storageRoot = createRoot(`broker-${loss}-loss-store`);
      const listing = deferred<{ tools: Array<Record<string, unknown>> }>();
      listing.resolve({ tools: [{ name: 'run' }] });
      const runtime = runtimeHarness(listing);
      let integrityValid = true;
      let policyValid = true;
      const policy = new ApprovedStdioPolicy();
      const resolveApproved = policy.resolve.bind(policy);
      vi.spyOn(policy, 'resolve').mockImplementation((owner, declaration) => {
        if (!policyValid) throw new ApprovedStdioPolicyError('policy_unavailable');
        return resolveApproved(owner, declaration);
      });
      const broker = new ConnectorBroker({
        store: new ConnectorStore(join(storageRoot, 'connector-broker.json')),
        runtimeRegistry: runtime.registry,
        policy,
        verifyOwner: () => {
          if (!integrityValid) throw new Error('tampered');
        },
        toolRegistration: { registerOwnerTools: vi.fn(), unregisterOwnerTools: vi.fn() },
      });
      const owner = ownerFixture(packageRoot);
      await broker.stage(owner);
      await broker.activate(owner.ownerId);
      expect(mcpEntry(broker.snapshot().entries).status).toBe('ready');

      if (loss === 'integrity') integrityValid = false;
      else policyValid = false;
      await broker.activate(owner.ownerId);

      expect(mcpEntry(broker.snapshot().entries).status).not.toBe('ready');
      expect(runtime.registry.list('connector')).toHaveLength(0);
      expect(runtime.client.close).toHaveBeenCalledTimes(1);
      expect(runtime.transport.close).toHaveBeenCalledTimes(1);
    }
  );

  it.each(['registration failure', 'duplicate discovery'] as const)(
    'rolls back the entire owner after %s',
    async (failure) => {
      const packageRoot = createRoot(`broker-${failure.replace(' ', '-')}-package`);
      const storageRoot = createRoot(`broker-${failure.replace(' ', '-')}-store`);
      const listing = deferred<{ tools: Array<Record<string, unknown>> }>();
      listing.resolve({
        tools:
          failure === 'duplicate discovery'
            ? [{ name: 'same tool' }, { name: 'same-tool' }]
            : [{ name: 'run' }],
      });
      const runtime = runtimeHarness(listing);
      const broker = new ConnectorBroker({
        store: new ConnectorStore(join(storageRoot, 'connector-broker.json')),
        runtimeRegistry: runtime.registry,
        policy: new ApprovedStdioPolicy(),
        toolRegistration: {
          registerOwnerTools:
            failure === 'registration failure'
              ? vi.fn(() => {
                  throw new Error('private registry failure');
                })
              : vi.fn(),
          unregisterOwnerTools: vi.fn(),
        },
      });
      const owner = ownerFixture(packageRoot);
      await broker.stage(owner);

      await broker.activate(owner.ownerId);

      expect(mcpEntry(broker.snapshot().entries).status).toBe('degraded');
      expect(runtime.registry.list('connector')).toHaveLength(0);
      expect(runtime.client.close).toHaveBeenCalledTimes(1);
      expect(runtime.transport.close).toHaveBeenCalledTimes(1);
    }
  );

  it('ignores stale-generation discovery success after owner replacement', async () => {
    const oldRoot = createRoot('broker-stale-old');
    const nextRoot = createRoot('broker-stale-next');
    const storageRoot = createRoot('broker-stale-store');
    const oldListing = deferred<{ tools: Array<Record<string, unknown>> }>();
    const nextListing = deferred<{ tools: Array<Record<string, unknown>> }>();
    const clients = [runtimeHarness(oldListing), runtimeHarness(nextListing)];
    let clientIndex = 0;
    const registry = new McpRuntimeRegistry({
      createClient: () => clients[clientIndex++]!.client,
      createTransport: () => ({ close: vi.fn(async () => undefined) }) as never,
      maxReconnectAttempts: 0,
    });
    const registerOwnerTools = vi.fn();
    const broker = new ConnectorBroker({
      store: new ConnectorStore(join(storageRoot, 'connector-broker.json')),
      runtimeRegistry: registry,
      policy: new ApprovedStdioPolicy(),
      toolRegistration: { registerOwnerTools, unregisterOwnerTools: vi.fn() },
    });
    const previous = ownerFixture(oldRoot, { ownerId: 'owner_' + '1'.repeat(64) });
    const next = ownerFixture(nextRoot, { ownerId: 'owner_' + '2'.repeat(64) });
    await broker.stage(previous);
    const oldActivation = broker.activate(previous.ownerId);
    await vi.waitFor(() => expect(mcpEntry(broker.snapshot().entries).status).toBe('discovering'));
    const replacement = broker.replace(previous.ownerId, next);
    let replacementSettled = false;
    void replacement.then(() => {
      replacementSettled = true;
    });
    nextListing.resolve({ tools: [] });
    await Promise.resolve();
    await Promise.resolve();
    expect(replacementSettled).toBe(false);
    oldListing.resolve({ tools: [{ name: 'stale-tool' }] });
    await oldActivation;
    await replacement;

    expect(broker.snapshot().entries.some((entry) => entry.pluginId === next.pluginId)).toBe(true);
    expect(registerOwnerTools).not.toHaveBeenCalledWith(
      expect.any(Number),
      expect.arrayContaining([expect.objectContaining({ name: expect.stringContaining('stale') })])
    );
  });

  it('serializes replace before a concurrent rehydrate', async () => {
    const oldRoot = createRoot('broker-rehydrate-race-old');
    const nextRoot = createRoot('broker-rehydrate-race-next');
    const storageRoot = createRoot('broker-rehydrate-race-store');
    const listing = deferred<{ tools: Array<Record<string, unknown>> }>();
    listing.resolve({ tools: [] });
    const runtime = runtimeHarness(listing);
    const originalRemove = runtime.registry.remove.bind(runtime.registry);
    const removeGate = deferred<void>();
    vi.spyOn(runtime.registry, 'remove').mockImplementationOnce(async (key) => {
      await removeGate.promise;
      return originalRemove(key);
    });
    const previous = ownerFixture(oldRoot, { ownerId: 'owner_' + '1'.repeat(64) });
    const next = ownerFixture(nextRoot, { ownerId: 'owner_' + '2'.repeat(64) });
    const owners = new Map([
      [previous.ownerId, previous],
      [next.ownerId, next],
    ]);
    const resolveOwner = vi.fn(async (ownerId: ConnectorOwner['ownerId']) => owners.get(ownerId));
    const broker = new ConnectorBroker({
      store: new ConnectorStore(join(storageRoot, 'connector-broker.json')),
      runtimeRegistry: runtime.registry,
      policy: new ApprovedStdioPolicy(),
      resolveOwner,
      toolRegistration: { registerOwnerTools: vi.fn(), unregisterOwnerTools: vi.fn() },
    });
    await broker.stage(previous);
    await broker.activate(previous.ownerId);
    resolveOwner.mockClear();

    const replacement = broker.replace(previous.ownerId, next, false);
    const rehydrate = broker.rehydrate();
    removeGate.resolve();
    await Promise.all([replacement, rehydrate]);

    expect(resolveOwner).toHaveBeenCalled();
    expect(resolveOwner.mock.calls.every(([ownerId]) => ownerId === next.ownerId)).toBe(true);
    expect(broker.snapshot().entries.every((entry) => entry.pluginId === next.pluginId)).toBe(true);
  });

  it('does not let a queued replacement escape synchronous shutdown revocation', async () => {
    const oldRoot = createRoot('broker-shutdown-race-old');
    const nextRoot = createRoot('broker-shutdown-race-next');
    const storageRoot = createRoot('broker-shutdown-race-store');
    const oldListing = deferred<{ tools: Array<Record<string, unknown>> }>();
    const runtime = runtimeHarness(oldListing);
    const previous = ownerFixture(oldRoot, { ownerId: 'owner_' + '1'.repeat(64) });
    const next = ownerFixture(nextRoot, { ownerId: 'owner_' + '2'.repeat(64) });
    const broker = new ConnectorBroker({
      store: new ConnectorStore(join(storageRoot, 'connector-broker.json')),
      runtimeRegistry: runtime.registry,
      policy: new ApprovedStdioPolicy(),
      toolRegistration: { registerOwnerTools: vi.fn(), unregisterOwnerTools: vi.fn() },
    });
    await broker.stage(previous);
    const activation = broker.activate(previous.ownerId);
    await vi.waitFor(() => expect(mcpEntry(broker.snapshot().entries).status).toBe('discovering'));

    const replacement = broker.replace(previous.ownerId, next, false);
    const shutdown = broker.shutdown();
    oldListing.resolve({ tools: [] });
    await activation;

    await expect(replacement).rejects.toThrow('shutting down');
    await shutdown;
    expect(
      new ConnectorStore(join(storageRoot, 'connector-broker.json')).snapshot().owners.some(
        (owner) => owner.ownerId === next.ownerId
      )
    ).toBe(false);
  });

  it('uses needs-setup for unavailable policy/component and degraded after a component is lost', async () => {
    const packageRoot = createRoot('broker-components-package');
    const storageRoot = createRoot('broker-components-store');
    const listing = deferred<{ tools: Array<Record<string, unknown>> }>();
    const runtime = runtimeHarness(listing);
    let componentAvailable = false;
    const owner = ownerFixture(packageRoot, { requiredComponents: ['managed-runtime'] });
    const broker = new ConnectorBroker({
      store: new ConnectorStore(join(storageRoot, 'connector-broker.json')),
      runtimeRegistry: runtime.registry,
      policy: new ApprovedStdioPolicy(),
      hasComponent: () => componentAvailable,
      toolRegistration: { registerOwnerTools: vi.fn(), unregisterOwnerTools: vi.fn() },
    });
    await broker.stage(owner);
    await broker.activate(owner.ownerId);
    expect(mcpEntry(broker.snapshot().entries)).toMatchObject({ status: 'needs-setup' });

    componentAvailable = true;
    const activation = broker.activate(owner.ownerId);
    listing.resolve({ tools: [] });
    await activation;
    expect(mcpEntry(broker.snapshot().entries).status).toBe('ready');

    componentAvailable = false;
    await broker.activate(owner.ownerId);
    expect(mcpEntry(broker.snapshot().entries)).toMatchObject({
      status: 'degraded',
      errorCode: 'runtime_lost',
    });

    const noPolicyBroker = new ConnectorBroker({
      store: new ConnectorStore(join(storageRoot, 'connector-no-policy.json')),
      runtimeRegistry: runtime.registry,
      toolRegistration: { registerOwnerTools: vi.fn(), unregisterOwnerTools: vi.fn() },
    });
    await noPolicyBroker.stage(owner);
    await noPolicyBroker.activate(owner.ownerId);
    expect(mcpEntry(noPolicyBroker.snapshot().entries).status).toBe('needs-setup');
  });

  it('registers discovered tools by owner and cached closures fail after synchronous revoke', async () => {
    const packageRoot = createRoot('broker-tools-package');
    const storageRoot = createRoot('broker-tools-store');
    const listing = deferred<{ tools: Array<Record<string, unknown>> }>();
    const runtime = runtimeHarness(listing);
    let registered: Array<{
      name: string;
      execute: (input: Record<string, unknown>) => Promise<unknown>;
    }> = [];
    const unregisterOwnerTools = vi.fn(() => {
      registered = [];
    });
    const broker = new ConnectorBroker({
      store: new ConnectorStore(join(storageRoot, 'connector-broker.json')),
      runtimeRegistry: runtime.registry,
      policy: new ApprovedStdioPolicy(),
      toolRegistration: {
        registerOwnerTools: vi.fn((_ownerGeneration, tools) => {
          registered = tools;
        }),
        unregisterOwnerTools,
      },
    });
    const owner = ownerFixture(packageRoot);
    await broker.stage(owner);
    const activation = broker.activate(owner.ownerId);
    listing.resolve({ tools: [{ name: 'search', inputSchema: { type: 'object' } }] });
    await activation;
    const cached = registered[0]!;
    expect(cached.name).toMatch(/^mcp_connector_/);

    const deactivation = broker.deactivate(owner.ownerId, 'disable');
    expect(unregisterOwnerTools).toHaveBeenCalled();
    await expect(cached.execute({})).resolves.toMatchObject({ isError: true });
    await deactivation;
  });

  it('degrades and closes every owner implicated in a global tool-name collision', async () => {
    const firstRoot = createRoot('broker-global-name-first');
    const secondRoot = createRoot('broker-global-name-second');
    const storageRoot = createRoot('broker-global-name-store');
    const listings = [
      deferred<{ tools: Array<Record<string, unknown>> }>(),
      deferred<{ tools: Array<Record<string, unknown>> }>(),
    ];
    const runtimes = listings.map((listing) => runtimeHarness(listing));
    const transports = listings.map(() => ({ close: vi.fn(async () => undefined) }));
    let runtimeIndex = 0;
    const registry = new McpRuntimeRegistry({
      createClient: () => runtimes[runtimeIndex++]!.client,
      createTransport: () => transports[runtimeIndex - 1] as never,
      maxReconnectAttempts: 0,
    });
    const generations: number[] = [];
    const registered = new Map<number, unknown[]>();
    const broker = new ConnectorBroker({
      store: new ConnectorStore(join(storageRoot, 'connector-broker.json')),
      runtimeRegistry: registry,
      policy: new ApprovedStdioPolicy(),
      toolRegistration: {
        registerOwnerTools: (generation, tools) => {
          if (!generations.includes(generation)) generations.push(generation);
          if (generations.length === 2) {
            registered.delete(generations[0]!);
            const collision = new Error('Owner-scoped tool name collision.') as Error & {
              conflictingOwnerGenerations: number[];
            };
            collision.conflictingOwnerGenerations = [...generations];
            throw collision;
          }
          registered.set(generation, tools);
        },
        unregisterOwnerTools: (generation) => {
          registered.delete(generation);
        },
      },
    });
    const first = ownerFixture(firstRoot, {
      ownerId: ('owner_' + '1'.repeat(64)) as ConnectorOwner['ownerId'],
      pluginId: 'first-plugin',
    });
    const second = ownerFixture(secondRoot, {
      ownerId: ('owner_' + '2'.repeat(64)) as ConnectorOwner['ownerId'],
      pluginId: 'second-plugin',
    });
    await broker.stage(first);
    listings[0]!.resolve({ tools: [{ name: 'search' }] });
    await broker.activate(first.ownerId);
    await broker.stage(second);
    listings[1]!.resolve({ tools: [{ name: 'search' }] });
    await broker.activate(second.ownerId);

    expect(registered.size).toBe(0);
    expect(broker.snapshot().entries).toHaveLength(2);
    expect(broker.snapshot().entries.every((entry) => entry.status === 'degraded')).toBe(true);
    expect(registry.list('connector')).toHaveLength(0);
    for (const [index, runtime] of runtimes.entries()) {
      expect(runtime.client.close).toHaveBeenCalledTimes(1);
      expect(transports[index]!.close).toHaveBeenCalledTimes(1);
    }
  });
});
