import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import type { McpRuntimeRegistry } from '../mcp';
import type { ToolRegistryService } from '../tool-registry';
import {
  BOOTSTRAP_CONNECTOR_SNAPSHOT,
  type ConnectorRuntimeSnapshot,
  type ConnectorSnapshotEnvelope,
} from '../../shared/connector-snapshot';
import { ApprovedStdioPolicy } from './approved-stdio-policy';
import { ConnectorAccountStore } from './account-store';
import { ConnectorAppAdapterService } from './app-adapter';
import { ConnectorHookAdapter } from './hook-adapter';
import { HookAuditStore } from './hook-audit-store';
import { HookConsentStore } from './hook-consent-store';
import { ConnectorBroker, type ConnectorBrokerOptions } from './connector-broker';
import {
  ConnectorToolPruningStore,
  configureDefaultConnectorToolPruningStore,
} from './connector-permission-policy';
import {
  CONNECTOR_TRANSACTION_ARTIFACTS_DIRECTORY,
  ConnectorStore,
  ConnectorTransactionJournal,
  hashConnectorOwner,
} from './connector-store';

export { ApprovedStdioPolicy, ApprovedStdioPolicyError } from './approved-stdio-policy';
export { ConnectorBroker, ConnectorDeactivationRollbackError } from './connector-broker';
export {
  ConnectorAccountReferencedError,
  ConnectorAccountStore,
  ConnectorAccountStoreConflictError,
  ConnectorAccountStoreReadError,
  readConnectorAccountStoreVersion,
} from './account-store';
export { ConnectorAppAdapterService, createTrustedAppAdapter } from './app-adapter';
export { createFixedProviderAdapter } from './provider-adapter';
export { ConnectorHookAdapter } from './hook-adapter';
export { HookAuditStore, HookAuditStoreReadError } from './hook-audit-store';
export { HookConsentStore, hashHookDeclaration } from './hook-consent-store';
export {
  CONNECTOR_TRANSACTION_ARTIFACTS_DIRECTORY,
  CONNECTOR_TRANSACTION_STATES,
  ConnectorStore,
  ConnectorStoreReadError,
  ConnectorTransactionJournal,
  ConnectorTransactionReadError,
  hashConnectorOwner,
} from './connector-store';
export {
  CONNECTOR_TOOL_RISK_HINTS,
  CONNECTOR_TRANSPORTS,
  ConnectorToolPruningStore,
  buildConnectorInstallPreview,
  configureDefaultConnectorToolPruningStore,
  getConnectorDisabledTools,
  getDefaultConnectorToolPruningStore,
  isConnectorToolEnabled,
  setConnectorDisabledTools,
} from './connector-permission-policy';
export type * from './connector-permission-policy';
export {
  assertSafeConnectorRegistryUrl,
  loadConnectorRegistrySources,
  parseCuratedConnectorRegistry,
} from './connector-registry-sources';
export type * from './connector-registry-sources';
export type * from './types';

let configuredStore: ConnectorStore | undefined;
let configuredJournal: ConnectorTransactionJournal | undefined;
let configuredAccountStore: ConnectorAccountStore | undefined;
let configuredAppAdapter: ConnectorAppAdapterService | undefined;
let configuredHookConsentStore: HookConsentStore | undefined;
let configuredHookAuditStore: HookAuditStore | undefined;
let configuredBroker: ConnectorBroker | undefined;
let disposeConfiguredBrokerSnapshots: (() => void) | undefined;
const configuredSnapshotListeners = new Set<(snapshot: ConnectorSnapshotEnvelope) => void>();
const configuredPublisherEpoch = randomUUID();
let configuredPublisherRevision = 0;
let configuredPublicSnapshot: ConnectorSnapshotEnvelope = BOOTSTRAP_CONNECTOR_SNAPSHOT;
const pendingRecoveredOwnerGenerations = new Set<number>();
export type ConnectorTransactionFaultBoundary =
  import('./connector-store').ConnectorTransactionState | 'broker-mutation-applied';
let transactionFaultInjector: ((state: ConnectorTransactionFaultBoundary) => void) | undefined;

export class ConnectorProcessStopError extends Error {
  constructor(readonly state: ConnectorTransactionFaultBoundary) {
    super(`Simulated process stop after connector transaction state: ${state}`);
    this.name = 'ConnectorProcessStopError';
  }
}

export function configureConnectorTransactionFaultInjector(
  injector: ((state: ConnectorTransactionFaultBoundary) => void) | undefined
): void {
  transactionFaultInjector = injector;
}

export function notifyConnectorTransactionBoundary(state: ConnectorTransactionFaultBoundary): void {
  transactionFaultInjector?.(state);
}

/** Configure paths only; this does not read storage or touch Electron app paths on import. */
export function configureConnectorPersistence(userDataDir: string): {
  store: ConnectorStore;
  journal: ConnectorTransactionJournal;
  accountStore: ConnectorAccountStore;
  hookConsentStore: HookConsentStore;
  hookAuditStore: HookAuditStore;
} {
  const publisherWasStarted = configuredPublicSnapshot.epoch !== 'bootstrap';
  pendingRecoveredOwnerGenerations.clear();
  disposeConfiguredBrokerSnapshots?.();
  disposeConfiguredBrokerSnapshots = undefined;
  configuredBroker = undefined;
  configuredStore = new ConnectorStore(join(userDataDir, 'connector-broker.json'));
  configuredAccountStore = new ConnectorAccountStore(join(userDataDir, 'connector-accounts.json'), {
    trustedRoot: userDataDir,
  });
  configuredAppAdapter = new ConnectorAppAdapterService(configuredAccountStore);
  configuredHookConsentStore = new HookConsentStore(
    join(userDataDir, 'connector-hook-consent-v1.json')
  );
  configuredHookAuditStore = new HookAuditStore(join(userDataDir, 'connector-hook-audit-v1.jsonl'));
  configureDefaultConnectorToolPruningStore(
    new ConnectorToolPruningStore(join(userDataDir, 'connector-tool-pruning-v1.json'))
  );
  configuredJournal = new ConnectorTransactionJournal(
    join(userDataDir, 'connector-transaction-v1.json'),
    {
      userDataDir,
      pluginsRoot: join(userDataDir, 'plugins'),
      registryTarget: join(userDataDir, 'plugins.json'),
      brokerTarget: join(userDataDir, 'connector-broker.json'),
      bindingsTarget: join(userDataDir, 'connector-accounts.json'),
      transactionArtifactsRoot: join(
        userDataDir,
        'plugins',
        CONNECTOR_TRANSACTION_ARTIFACTS_DIRECTORY
      ),
    }
  );
  if (publisherWasStarted) publishConfiguredConnectorEntries([]);
  return {
    store: configuredStore,
    journal: configuredJournal,
    accountStore: configuredAccountStore,
    hookConsentStore: configuredHookConsentStore,
    hookAuditStore: configuredHookAuditStore,
  };
}

export function recoverConfiguredConnectorTransaction(
  runtimeRegistry: Pick<McpRuntimeRegistry, 'revokeOwner'>
): 'none' | 'rolled-back' | 'committed' {
  if (!configuredJournal) throw new Error('Connector persistence is not configured.');
  return configuredJournal.recover({
    revokeOwner: (generation) => {
      pendingRecoveredOwnerGenerations.add(generation);
      if (configuredBroker) configuredBroker.revokeRecoveredOwnerGeneration(generation);
      else runtimeRegistry.revokeOwner(generation);
    },
    reloadBrokerStore: () => configuredStore?.reload(),
    reloadBindingStore: () => configuredAccountStore?.reload(),
  });
}

export function configureConnectorBroker(
  options: Omit<ConnectorBrokerOptions, 'store' | 'policy'> & {
    policy?: ApprovedStdioPolicy | null;
    showHookStatusNotice?: (code: 'connector-ready' | 'connector-degraded') => void | Promise<void>;
  }
): ConnectorBroker {
  if (!configuredStore) throw new Error('Connector persistence is not configured.');
  const { showHookStatusNotice, ...brokerOptions } = options;
  const hookAdapter =
    options.hookAdapter ??
    (configuredHookConsentStore && configuredHookAuditStore
      ? new ConnectorHookAdapter({
          consent: configuredHookConsentStore,
          audit: configuredHookAuditStore,
          showStatusNotice:
            showHookStatusNotice ??
            (() => {
              throw new Error('Connector Hook notice is unavailable.');
            }),
          verifyOwner: async (cachedOwner) => {
            if (!options.resolveOwner && !options.verifyOwner) {
              throw new Error('Connector Hook owner verifier is unavailable.');
            }
            const currentOwner = options.resolveOwner
              ? await options.resolveOwner(cachedOwner.ownerId)
              : cachedOwner;
            if (
              !currentOwner ||
              !currentOwner.enabled ||
              currentOwner.ownerId !== cachedOwner.ownerId ||
              hashConnectorOwner(currentOwner) !== hashConnectorOwner(cachedOwner)
            ) {
              throw new Error('Connector Hook owner integrity could not be verified.');
            }
            await options.verifyOwner?.(currentOwner);
          },
        })
      : undefined);
  const broker = new ConnectorBroker({
    ...brokerOptions,
    store: configuredStore,
    policy: options.policy === null ? undefined : (options.policy ?? new ApprovedStdioPolicy()),
    appAdapter: options.appAdapter ?? configuredAppAdapter,
    hookAdapter,
    recoveredOwnerGenerations: pendingRecoveredOwnerGenerations,
  });
  configuredBroker = broker;
  disposeConfiguredBrokerSnapshots?.();
  disposeConfiguredBrokerSnapshots = broker.onSnapshotChanged((snapshot) => {
    if (configuredBroker !== broker) return;
    publishConfiguredConnectorEntries(snapshot.entries);
  });
  publishConfiguredConnectorEntries(broker.snapshot().entries);
  pendingRecoveredOwnerGenerations.clear();
  return broker;
}

export function getConfiguredConnectorBroker(): ConnectorBroker | undefined {
  return configuredBroker;
}

export function getConfiguredConnectorSnapshot(): ConnectorSnapshotEnvelope {
  return configuredPublicSnapshot;
}

export function subscribeConfiguredConnectorSnapshots(
  listener: (snapshot: ConnectorSnapshotEnvelope) => void
): () => void {
  configuredSnapshotListeners.add(listener);
  return () => configuredSnapshotListeners.delete(listener);
}

function publishConfiguredConnectorEntries(entries: readonly ConnectorRuntimeSnapshot[]): void {
  configuredPublisherRevision += 1;
  configuredPublicSnapshot = {
    epoch: configuredPublisherEpoch,
    revision: configuredPublisherRevision,
    entries: entries.map((entry) => ({
      ...entry,
      requiredComponents: [...entry.requiredComponents],
    })),
  };
  for (const listener of configuredSnapshotListeners) {
    try {
      listener(configuredPublicSnapshot);
    } catch {
      // A renderer-facing observer cannot break broker composition.
    }
  }
}

export function getConfiguredConnectorStore(): ConnectorStore | undefined {
  return configuredStore;
}

export function getConfiguredConnectorJournal(): ConnectorTransactionJournal | undefined {
  return configuredJournal;
}

export function getConfiguredConnectorAccountStore(): ConnectorAccountStore | undefined {
  return configuredAccountStore;
}

export function connectorToolRegistration(
  registry: Pick<ToolRegistryService, 'registerOwnerTools' | 'unregisterOwnerTools'>
): ConnectorBrokerOptions['toolRegistration'] {
  return {
    registerOwnerTools: (ownerGeneration, tools) =>
      registry.registerOwnerTools(ownerGeneration, tools),
    unregisterOwnerTools: (ownerGeneration) => registry.unregisterOwnerTools(ownerGeneration),
  };
}

export async function shutdownConfiguredConnectorBroker(): Promise<void> {
  await configuredBroker?.shutdown();
}
