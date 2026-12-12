import { mkdirSync, mkdtempSync, rmSync, writeFileSync, chmodSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  configureConnectorBroker,
  configureConnectorPersistence,
  getConfiguredConnectorSnapshot,
  subscribeConfiguredConnectorSnapshots,
} from '@electron/modules/connectors';
import { McpRuntimeRegistry } from '@electron/modules/mcp/runtime-registry';
import type { ConnectorOwner } from '@electron/modules/connectors/types';
import type { ConnectorSnapshotEnvelope } from '@electron/shared/connector-snapshot';
import { acceptConnectorSnapshot } from '../../src/features/plugin-management/model/useConnectorSnapshots';

const roots: string[] = [];

function createRoot(label: string): string {
  const root = mkdtempSync(join(tmpdir(), `newcc-${label}-`));
  roots.push(root);
  return root;
}

function ownerFixture(root: string, pluginId: string): ConnectorOwner {
  const executable = join(root, 'bin', 'connector');
  mkdirSync(join(root, 'bin'), { recursive: true });
  const bytes = Buffer.from('#!/bin/sh\nexit 0\n');
  writeFileSync(executable, bytes, { mode: 0o700 });
  chmodSync(executable, 0o700);
  const ownerId =
    `owner_${createHash('sha256').update(pluginId).digest('hex')}` as ConnectorOwner['ownerId'];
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
    enabled: true,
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
          byteLength: bytes.length,
          byteDigest: createHash('sha256').update(bytes).digest('hex'),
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

function runtimeRegistry(): McpRuntimeRegistry {
  return new McpRuntimeRegistry({
    createClient: () => ({
      close: vi.fn(async () => undefined),
      connect: vi.fn(async () => undefined),
      request: vi.fn(async () => ({ tools: [] })),
    }),
    createTransport: () => ({ close: vi.fn(async () => undefined) }) as never,
    maxReconnectAttempts: 0,
  });
}

afterEach(() => {
  while (roots.length > 0) rmSync(roots.pop()!, { recursive: true, force: true });
});

describe('connector process publisher composition', () => {
  it('keeps one epoch and increasing revisions across same-process broker reconfiguration', async () => {
    const events: ConnectorSnapshotEnvelope[] = [];
    const dispose = subscribeConfiguredConnectorSnapshots((snapshot) => events.push(snapshot));
    const registration = { registerOwnerTools: vi.fn(), unregisterOwnerTools: vi.fn() };
    const firstStorage = createRoot('connector-composition-first-store');
    configureConnectorPersistence(firstStorage);
    const firstBroker = configureConnectorBroker({
      runtimeRegistry: runtimeRegistry(),
      toolRegistration: registration,
      policy: null,
    });
    const first = getConfiguredConnectorSnapshot();
    let rendererState = acceptConnectorSnapshot(undefined, first);
    expect(rendererState).toBe(first);

    const secondStorage = createRoot('connector-composition-second-store');
    configureConnectorPersistence(secondStorage);
    const secondBroker = configureConnectorBroker({
      runtimeRegistry: runtimeRegistry(),
      toolRegistration: registration,
      policy: null,
    });
    const second = getConfiguredConnectorSnapshot();

    expect(second.epoch).toBe(first.epoch);
    expect(second.revision).toBeGreaterThan(first.revision);
    rendererState = acceptConnectorSnapshot(rendererState, second);
    expect(rendererState).toBe(second);

    const eventCountBeforeStaleBroker = events.length;
    await firstBroker.stage(
      ownerFixture(createRoot('connector-composition-old-owner'), 'old-plugin')
    );
    expect(events).toHaveLength(eventCountBeforeStaleBroker);

    await secondBroker.stage(
      ownerFixture(createRoot('connector-composition-current-owner'), 'current-plugin')
    );
    expect(events).toHaveLength(eventCountBeforeStaleBroker + 1);
    expect(events.at(-1)).toEqual(getConfiguredConnectorSnapshot());
    expect(events.at(-1)?.epoch).toBe(first.epoch);
    expect(events.at(-1)?.revision).toBeGreaterThan(second.revision);

    dispose();
    await firstBroker.shutdown();
    await secondBroker.shutdown();
  });
});
