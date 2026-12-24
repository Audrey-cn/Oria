import { createJsonReview } from './json-review';
import {
  hasExplicitRpeScope,
  isScopedRpeTurn,
  naturalIntent,
  isAttachedDocumentRead,
} from '../../shared/rpe-natural-intent';
import { isDeepStrictEqual } from 'node:util';
import { RPE_SCOPED_JSON_RECOVERY_OFFERED } from '../../shared/rpe-workflow';
import { redactVaultOutput } from './vault-output';
import { createScopedJsonRecovery } from './scoped-json-recovery';
import { callScopedRpeJsonPlan, hasExactRpePlanScope } from '../rpe-workflow/scoped-json-recovery';
import type { RpeMcpServerConfig } from '../rpe-workflow/mcp-connector';
import { recoveryPlan, type TrustedRpeJsonPlan } from '../rpe-workflow/proposal-scope';
import { randomUUID } from 'node:crypto';
import { readOriaEnv } from '../../shared/oria-env';
import { pathsReferToSameLocation } from '../../shared/path-identity';
import { app } from 'electron';
import type { SecretVaultService } from '../secret-vault/service';
import { retainRpeRuntime } from '../rpe-workflow/component-activity';
import { beginDreamSensitiveTurn } from '../memory/dream-scheduler';
import type { VaultInjectionTurn } from '../memory/vault';
import { createOriaCoreIpcDeltaBuffer } from './ipc-delta-buffer';
import { lstat, realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPromptOutbox } from './prompt-outbox';
import { getLocalAttachmentStore, isLocalAttachmentId } from '../attachments/service';
import { withOriaCorePromptAttachments } from './prompt-attachments';
import { createOriaCoreHistoryService } from './service-history';
import type { OriaCoreRpcMethod } from './protocol';
import { OriaCoreJsonRpcError } from './json-rpc-client';
import { OriaCoreOwnerReleasedError } from './owner-release';
import { OriaCoreShutdownError } from './shutdown-error';
import {
  parseOriaCoreProfilesList,
  type OriaCoreProfileCapabilities,
  type OriaCoreUpstreamProfileSummary,
} from './profile-adapter';
import type {
  OriaCoreApprovalChoice,
  OriaCoreApprovalRecord,
  OriaCoreApprovalResolution,
  OriaCoreApprovalResponseInput,
  OriaCoreDesktopReadResponse,
  OriaCoreHistoryMessage,
  OriaCoreHostEvent,
  OriaCoreProfilesChangedEvent,
  OriaCorePromptResponse,
  OriaCoreResolvedPreviewTarget,
  OriaCoreOpsRunnerPort,
  OriaCoreRestBackendPort,
  OriaCoreRuntimeService,
  OriaCoreSupervisorPort,
  OriaCoreTurnControlReceipt,
} from './service-types';
import { resolveOriaCorePreviewTarget } from './preview-target';
import { registerAuthorizedLocalBrowserPreview } from './local-preview-server';
import {
  object,
  publicProfile,
  approvalRecord,
  turnQueueSnapshot,
  historyMessage,
  desktopReadMethod,
} from './service-parsers';
import {
  clearSessionToolWrittenPaths,
  accessSessionToolWrittenPath,
  ensureSessionToolWrittenHydrated,
  registerSessionToolWrittenHistoryHydrator,
  rememberSessionToolWrittenPaths,
} from './session-tool-written-paths';
import { createOriaCoreHubRestRequest } from './service-rest';
import { createOriaCoreCapabilityHubService } from './service-capability-hubs';
import type { RoutedCliService } from '../cli-agent-bot/routed-run';
import type { RpeWorkflowService } from '../rpe-workflow/service';
import { resolveHarnessProfile } from '../agent-bridge/harness-profile';
import { rpeOperationFromToolCompletion } from '../rpe-workflow/mcp-connector';
import { createOriaCoreModelService } from './service-models';
import { createMessagingOnboarding } from './messaging-onboarding';
import { createOriaCoreProfileService } from './service-profiles';
import { createOriaCoreProfilesWatcher } from './profiles-watcher';
import { createOriaCoreGroupService } from './service-groups';
import { createOriaCoreArchiveService } from './service-archives';
import { createOriaCoreTurnControlService } from './service-turn-controls';
import {
  assertOriaCoreTurnQueueOwner as assertTurnQueueOwner,
  createOriaCoreListedSessionTargetResolver,
} from './service-session-targets';
import { createOriaCoreSessionLifecycle } from './service-session-lifecycle';
import { createOriaCoreSessionCatalog } from './service-session-catalog';
import { registerOriaCoreGatewayEvents } from './service-gateway-events';
import { createOriaCoreProfileHandoff } from './service-profile-handoff';

export const ORIA_CORE_SESSION_METADATA_LIMIT = 500;

type SessionLifecycleListener = (sessionId: string) => void | Promise<void>;

export interface OriaCoreSessionLifecycleHooks {
  onSessionInterrupt(listener: SessionLifecycleListener): () => void;
  onSessionClosed(listener: SessionLifecycleListener): () => void;
}

type RuntimeServiceWithLifecycleHooks = OriaCoreRuntimeService & {
  stopForMaintenance(): Promise<void>;
  sessionLifecycleHooks: OriaCoreSessionLifecycleHooks;
};

function createSessionLifecycleHook() {
  const listeners = new Set<SessionLifecycleListener>();
  return {
    subscribe(listener: SessionLifecycleListener): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    async emit(sessionId: string): Promise<void> {
      const results = await Promise.allSettled(
        [...listeners].map(async (listener) => listener(sessionId))
      );
      for (const result of results) {
        if (result.status === 'rejected')
          console.error('[Oria Core] Session lifecycle cleanup failed:', result.reason);
      }
    },
    clear: () => listeners.clear(),
  };
}

/** FIFO metadata cache; active session authority always wins over the cap. */
export class BoundedSessionMetadataMap<T> extends Map<string, T> {
  constructor(private readonly isProtected: (sessionId: string) => boolean) {
    super();
  }

  override set(sessionId: string, value: T): this {
    super.set(sessionId, value);
    for (const key of this.keys()) {
      if (this.size <= ORIA_CORE_SESSION_METADATA_LIMIT) break;
      if (!this.isProtected(key)) this.delete(key);
    }
    // If every entry is live, retain them all and trim on the next insertion.
    return this;
  }
}

function managedProjectlessLayout(cwd: string) {
  const override = readOriaEnv('PROJECTLESS_ROOT');
  let outputBase = override;
  if (outputBase === undefined) {
    let documents: string;
    try {
      documents = app.getPath('documents');
    } catch {
      documents = path.join(homedir(), 'Documents');
    }
    outputBase = path.join(documents, 'Oria');
  }
  const base =
    override ??
    (process.platform === 'win32'
      ? path.join(process.env.LOCALAPPDATA || app.getPath('userData'), 'Oria', 'work')
      : outputBase);
  if (!path.isAbsolute(cwd) || !path.isAbsolute(base) || !path.isAbsolute(outputBase)) return null;
  const components = path.relative(base, cwd).split(path.sep);
  if (
    components.length !== 3 ||
    !/^\d{4}-\d{2}-\d{2}$/.test(components[0]) ||
    !/^chat-[A-Za-z0-9][A-Za-z0-9._-]*$/.test(components[1]) ||
    components[2] !== 'work'
  )
    return null;
  return {
    base,
    outputBase,
    components,
    output: path.join(outputBase, components[0], components[1], 'outputs'),
  };
}

async function historicalManagedPreviewDirectory(cwd: string, storedSessionId: string) {
  // A legacy cwd alone must never grant home, temp, or another session's files.
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(storedSessionId)) return null;
  const layout = managedProjectlessLayout(cwd);
  if (!layout || layout.components[1] !== `chat-${storedSessionId}`) return null;
  try {
    const [canonicalBase, canonicalRoot] = await Promise.all([
      realpath(layout.base),
      realpath(path.dirname(cwd)),
    ]);
    if (
      !pathsReferToSameLocation(
        canonicalRoot,
        path.join(canonicalBase, ...layout.components.slice(0, 2))
      )
    )
      return null;
    return { output: layout.output, canonicalRoot };
  } catch {
    return null;
  }
}

export function createOriaCoreRuntimeService(
  supervisor: OriaCoreSupervisorPort,
  restBackend?: OriaCoreRestBackendPort,
  opsRunner?: OriaCoreOpsRunnerPort,
  attachmentHome?: string,
  vault?: Pick<SecretVaultService, 'resolveAuthorizedSecretsForExecution' | 'redactVaultSecrets'> &
    Partial<Pick<SecretVaultService, 'createStreamRedactor' | 'captureExecutionRedactors'>>,
  getWorkbenchContext?: () => Promise<
    string | { text: string; record?: (turn: VaultInjectionTurn) => Promise<void> }
  >,
  taskRouting?: RoutedCliService,
  getRpeWorkflow?: () => Pick<RpeWorkflowService, 'getMcpServerConfig' | 'adoptMcpTask'> &
    Partial<Pick<RpeWorkflowService, 'getStatus'>>
): RuntimeServiceWithLifecycleHooks {
  const hubRest = createOriaCoreHubRestRequest(restBackend);
  const channelSetup = createMessagingOnboarding(supervisor);
  const promptOutbox = createPromptOutbox(supervisor);
  const sessionInterrupted = createSessionLifecycleHook();
  const sessionClosed = createSessionLifecycleHook();
  type CapabilityEvent = 'mcp.changed' | 'config.changed';
  const capabilityListeners = new Set<(type: CapabilityEvent) => void>();
  const profilesChangedListeners = new Set<(event: OriaCoreProfilesChangedEvent) => void>();
  let shuttingDown = false;
  const emitProfilesChanged = (event: OriaCoreProfilesChangedEvent) => {
    if (shuttingDown) return;
    for (const listener of profilesChangedListeners) listener(event);
  };
  const profilesWatcher = attachmentHome
    ? createOriaCoreProfilesWatcher(attachmentHome)
    : undefined;
  profilesWatcher?.onChange(emitProfilesChanged);
  const notifyProfilesChanged = () => {
    if (profilesWatcher) profilesWatcher.notifyMutation();
    else emitProfilesChanged({ reason: 'mutation', timestamp: Date.now() });
  };
  const owners = new Map<string, Set<number>>();
  const publicToLiveSession = new Map<string, string>();
  const liveToPublicSessions = new Map<string, Set<string>>();
  const createdPublicToStoredSession = new Map<string, string>();
  const createdStoredToPublicSession = new Map<string, string>();
  const activeTurns = new Set<string>();
  const pendingMemoryInjections = new Map<string, (contextTokens?: number) => void>();
  const settledMemoryTurns = new Map<string, { injected: boolean; contextTokens?: number }>();

  const executionGenerations = new BoundedSessionMetadataMap<number>(isSessionMetadataProtected);
  const sessionCwds = new BoundedSessionMetadataMap<string>(isSessionMetadataProtected);
  const sessionWorkspaceKinds = new BoundedSessionMetadataMap<'project' | 'projectless'>(
    isSessionMetadataProtected
  );
  const sessionPreviewRoots = new BoundedSessionMetadataMap<
    Array<{ root: string; canonicalRoot: string }>
  >(isSessionMetadataProtected);
  // Reopening the same public id can replace both the durable target and the
  // owners while an old filesystem operation is still in flight.
  const capturePreviewBinding = (key: string, cwd: string) => {
    const target = liveSessionTargets.get(key);
    const viewers = owners.get(key);
    return () =>
      !shuttingDown &&
      liveSessionTargets.get(key) === target &&
      owners.get(key) === viewers &&
      sessionCwds.get(key) === cwd;
  };
  // Only the backend's managed work/outputs pair grants projectless directory
  // access. Legacy native cwd values may be home or a shared temp directory.
  const rememberPreviewRoots = async (
    sessionId: string,
    cwd: string,
    output: unknown,
    expectedRoot?: string
  ) => {
    const isCurrent = capturePreviewBinding(sessionId, cwd);
    sessionPreviewRoots.delete(sessionId);
    if (typeof output !== 'string' || !path.isAbsolute(cwd) || !path.isAbsolute(output)) return;
    const sameParent = pathsReferToSameLocation(path.dirname(cwd), path.dirname(output));
    const layout = sameParent ? null : managedProjectlessLayout(cwd);
    if (
      path.basename(cwd) !== 'work' ||
      path.basename(output) !== 'outputs' ||
      (!sameParent && (!layout || !pathsReferToSameLocation(output, layout.output)))
    )
      return;
    try {
      const [workStat, outputStat] = await Promise.all([lstat(cwd), lstat(output)]);
      if (!workStat.isDirectory() || !outputStat.isDirectory()) return;
      const [root, work, outputs, outputRoot] = await Promise.all([
        realpath(path.dirname(cwd)),
        realpath(cwd),
        realpath(output),
        realpath(path.dirname(output)),
      ]);
      if (expectedRoot && !pathsReferToSameLocation(root, expectedRoot)) return;
      if (
        !pathsReferToSameLocation(work, path.join(root, 'work')) ||
        !pathsReferToSameLocation(outputs, path.join(outputRoot, 'outputs'))
      )
        return;
      if (sameParent) {
        if (!pathsReferToSameLocation(root, outputRoot)) return;
      } else {
        // Split roots must match the configured bases, including after realpath.
        if (!layout) return;
        const [workBase, outputBase] = await Promise.all([
          realpath(layout.base),
          realpath(layout.outputBase),
        ]);
        const session = layout.components.slice(0, 2);
        if (
          !pathsReferToSameLocation(root, path.join(workBase, ...session)) ||
          !pathsReferToSameLocation(outputRoot, path.join(outputBase, ...session))
        )
          return;
      }
      if (!isCurrent()) return;
      sessionPreviewRoots.set(sessionId, [
        { root: cwd, canonicalRoot: work },
        { root: output, canonicalRoot: outputs },
        { root: work, canonicalRoot: work },
        { root: outputs, canonicalRoot: outputs },
      ]);
    } catch {
      // Missing or noncanonical managed metadata never expands file authority.
    }
  };
  const sessionProjectIds = new BoundedSessionMetadataMap<string | null>(
    isSessionMetadataProtected
  );
  const liveCloseOperations = new Map<string, Promise<unknown>>();
  const releaseSessionOperations = new Map<string, Promise<void>>();
  const sessionProfiles = new BoundedSessionMetadataMap<string | null>(isSessionMetadataProtected);
  const liveSessionTargets = new Map<string, { profile: string | null; storedSessionId: string }>();
  const modelSessionFences = new BoundedSessionMetadataMap<{
    sessionId: string;
    revision: number;
    executionGeneration: number;
  }>(isSessionMetadataProtected);
  const modelConfirmations = new BoundedSessionMetadataMap<{
    provider: string;
    model: string;
    token: string;
  }>(isSessionMetadataProtected);
  const listedManagedOwners = new Map<
    number,
    Map<string, Map<string, { profile: string | null; storedSessionId: string }>>
  >();
  const semanticPreviewProfiles = new Map<string, string | null>();
  const ownerGenerations = new Map<number, number>();
  // Transport-local hints disambiguate main/thread windows attached to the same session.
  // Every lookup still requires a currently live owner of this exact profile and workspace.
  const queueWindowIds = new Map<number, string>();

  function isSessionMetadataProtected(key: string): boolean {
    if (
      owners.get(key)?.size ||
      publicToLiveSession.has(key) ||
      liveToPublicSessions.has(key) ||
      liveSessionTargets.has(key) ||
      activeTurns.has(key)
    ) {
      return true;
    }
    // Metadata also uses stored ids and profile-scoped durable keys. Protect
    // those aliases while their public session is bound, even with no owner.
    for (const [publicId, target] of liveSessionTargets) {
      if (
        key === target.storedSessionId ||
        key === `${target.profile ?? ''}\0${target.storedSessionId}` ||
        key === publicId
      ) {
        return true;
      }
    }
    for (const [publicId, storedId] of createdPublicToStoredSession) {
      if (
        key === storedId &&
        (owners.get(publicId)?.size ||
          publicToLiveSession.has(publicId) ||
          liveToPublicSessions.has(publicId))
      )
        return true;
    }
    return false;
  }
  const profileAdapterState: { capabilities: OriaCoreProfileCapabilities | null } = {
    capabilities: null,
  };
  let activeSemanticOperation: {
    ownerId: number;
    sessionId: string;
    operationId: string;
  } | null = null;
  // IPC subscribers can buffer deltas. Drain them before invalidating session authority.
  const listeners = new Map<
    (event: OriaCoreHostEvent) => void,
    ((sessionId?: string) => void) | undefined
  >();
  const flushPendingEvents = (sessionId?: string) => {
    for (const flush of listeners.values()) flush?.(sessionId);
  };

  const parseProfileListResponse = (value: unknown): OriaCoreUpstreamProfileSummary[] => {
    const parsed = parseOriaCoreProfilesList(value);
    profileAdapterState.capabilities = parsed.capabilities;
    return parsed.profiles;
  };

  const hasOwner = (sessionId: string, ownerId: number) =>
    owners.get(sessionId)?.has(ownerId) ?? false;
  const addOwner = (sessionId: string, ownerId: number) => {
    const current = owners.get(sessionId) ?? new Set<number>();
    current.add(ownerId);
    owners.set(sessionId, current);
  };
  const bindLiveSession = (publicSessionId: string, liveSessionId: string) => {
    const current = liveToPublicSessions.get(liveSessionId) ?? new Set<string>();
    current.add(publicSessionId);
    liveToPublicSessions.set(liveSessionId, current);
  };
  const unbindLiveSession = (publicSessionId: string, liveSessionId: string) => {
    const current = liveToPublicSessions.get(liveSessionId);
    current?.delete(publicSessionId);
    if (!current?.size) liveToPublicSessions.delete(liveSessionId);
  };
  const ownerGeneration = (ownerId: number) => ownerGenerations.get(ownerId) ?? 0;
  const requireOwnerGeneration = (ownerId: number, generation: number) => {
    if (ownerGeneration(ownerId) !== generation) {
      throw new OriaCoreOwnerReleasedError(ownerId);
    }
  };

  const recoverySelection = new Map<number, { sessionId: string }>();
  const recovery = createScopedJsonRecovery<{
    plan: TrustedRpeJsonPlan;
    config: RpeMcpServerConfig;
    workspace: string;
    profile: string;
    originalPrompt: string;
    assertCurrent: () => void;
  }>((ownerId, offer) => {
    // Only signal availability. Never broadcast prompt text, the ticket or file data.
    emit(ownerId, {
      type: RPE_SCOPED_JSON_RECOVERY_OFFERED,
      session_id: offer.sessionId,
      payload: {},
    });
  });
  const jsonReview = createJsonReview();
  const selectRecovery = (ownerId: number, sessionId: string) => {
    if (recoverySelection.get(ownerId)?.sessionId !== sessionId) jsonReview.clearOwner(ownerId);
    recovery.clearOwner(ownerId, sessionId);
    const token = { sessionId };
    recoverySelection.set(ownerId, token);
    return token;
  };
  const canDisplayPreview = (source: string, text: string) =>
    !vault || isDeepStrictEqual(redactVaultOutput({ source, text }, vault), { source, text });
  // Revoke both directory and binary-preview grants before the gateway drops
  // the live bindings. A later resume can only restore verified metadata.
  supervisor.onStatus((status) => {
    if (status.state === 'ready') return;
    jsonReview.reset();
    recovery.reset();
    recoverySelection.clear();
    for (const key of owners.keys()) clearSessionToolWrittenPaths(key);
    sessionPreviewRoots.clear();
  });

  const profileHandoff = createOriaCoreProfileHandoff({
    supervisor,
    ownerGeneration,
    requireOwnerGeneration,
    ownedDurableSessionTarget: (ownerId, sessionId) =>
      ownedDurableSessionTarget(ownerId, sessionId),
    parseProfileListResponse,
    liveSessionTargets,
    sessionWorkspaceKinds,
    sessionProjectIds,
    publicToLiveSession,
    unbindLiveSession,
    bindLiveSession,
    createdPublicToStoredSession,
    sessionProfiles,
    sessionCwds,
    rememberPreviewRoots,
    addOwner,
  });
  const {
    emit,
    replay,
    endDreamTurn,
    clearDreamTurns,
    sessionSecrets,
    legacyVaultPrompts,
    vaultOutputStreams,
    desktopPrompts,
    workerClarifications,
    publishWorkerClarification,
    clearWorkerClarification,
  } = registerOriaCoreGatewayEvents({
    supervisor,
    profileVaultHome: attachmentHome,
    vault,
    listeners,
    liveSessionTargets,
    sessionWorkspaceKinds,
    sessionCwds,
    owners,
    liveSessionProfileParams: (sessionId) => liveSessionProfileParams(sessionId),
    liveToPublicSessions,
    getActiveSemanticOperation: () => activeSemanticOperation,
    publicToLiveSession,
    modelConfirmations,
    executionGenerations,
    activeTurns,
    listedManagedOwners,
    sessionProfiles,
    createdPublicToStoredSession,
    invalidateProfileHandoff: profileHandoff.invalidateRuntime,
    recoverReplayGap: (id) => sessionLifecycle.recoverReplayGap(id),
    async onQueueContext(request) {
      const { session_id: liveId, profile, admission_id: admission, context, cwd } = request.params;
      const matches = liveToPublicSessions.get(liveId);
      const windowId = request.params.window_id;
      const sessionId = matches?.size === 1 ? [...matches][0] : undefined;
      const target = sessionId && liveSessionTargets.get(sessionId);
      const sessionOwners = sessionId && owners.get(sessionId);
      const workspace = sessionId && sessionCwds.get(sessionId);
      if (
        !sessionId ||
        !target ||
        !sessionOwners ||
        (target.profile ?? 'default') !== profile ||
        liveSessionId(sessionId) !== liveId ||
        !workspace ||
        typeof cwd !== 'string' ||
        !pathsReferToSameLocation(workspace, cwd) ||
        typeof admission !== 'string' ||
        !admission ||
        (context !== 'workbench' && context !== 'engineering')
      ) {
        request.respond({ ok: false });
        return;
      }
      const windowOwners = [...sessionOwners].filter((id) => id > 0);
      const ownerId =
        windowId === undefined
          ? windowOwners.length === 1
            ? windowOwners[0]
            : sessionOwners.size === 1
              ? [...sessionOwners][0]
              : undefined
          : [...sessionOwners].find(
              (id) => typeof windowId === 'string' && queueWindowIds.get(id) === windowId
            );
      if (ownerId === undefined) {
        request.respond({ ok: false });
        return;
      }
      const { surface, stdio, recordTurn } = await prepareDesktopContext(ownerId, {
        sessionId,
        ...(context === 'engineering'
          ? { engineeringStrictMode: true }
          : { workbenchContext: true }),
      });
      const currentWindowOwners = [...(owners.get(sessionId) ?? [])].filter((id) => id > 0);
      if (
        owners.get(sessionId) !== sessionOwners ||
        (windowId === undefined
          ? ownerId > 0
            ? currentWindowOwners.length !== 1 || currentWindowOwners[0] !== ownerId
            : sessionOwners.size !== 1
          : queueWindowIds.get(ownerId) !== windowId) ||
        liveToPublicSessions.get(liveId)?.size !== 1 ||
        !hasOwner(sessionId, ownerId)
      ) {
        request.respond({ ok: false });
        return;
      }
      if (request.respond({ ok: true, ...surface, ...(stdio ? { oria_rpe_stdio: stdio } : {}) }))
        recordTurn(admission);
    },
    onMessageStart(sessionId, generation) {
      jsonReview.start(sessionId, generation);
      recovery.start(sessionId, generation);
    },
    onMessageComplete(sessionId, payload, generation) {
      jsonReview.complete(sessionId, payload, generation);
      recovery.complete(sessionId, payload, generation);

      const admission = payload.admission_id;
      if (typeof admission !== 'string') return;
      promptOutbox.completed(
        liveSessionTargets.get(sessionId),
        object(payload.persisted_turn).submission_id,
        admission
      );
      const id = JSON.stringify([sessionId, admission]);
      const usage = object(payload.usage);
      const size = usage.context_used;
      const contextTokens =
        typeof size === 'number' && Number.isSafeInteger(size) && size > 0 ? size : undefined;
      const injected = payload.status === 'complete' || payload.outcome === 'completed';
      const persist = pendingMemoryInjections.get(id);
      if (persist) {
        pendingMemoryInjections.delete(id);
        if (injected) persist(contextTokens);
      } else {
        settledMemoryTurns.set(id, { injected, contextTokens });
        if (settledMemoryTurns.size > 256) {
          const oldest = settledMemoryTurns.keys().next().value;
          if (oldest) settledMemoryTurns.delete(oldest);
        }
      }
    },

    onToolComplete(ownerId, sessionId, workspace, payload) {
      const operationId = rpeOperationFromToolCompletion(payload);
      if (!operationId || !workspace || !getRpeWorkflow) return;
      void Promise.resolve()
        .then(() =>
          getRpeWorkflow().adoptMcpTask(ownerId, {
            operationId,
            sessionId,
            workspace,
            profile: liveSessionTargets.get(sessionId)?.profile ?? 'default',
          })
        )
        .catch((error: unknown) =>
          console.warn('[rpe-workflow] Could not attach MCP proposal', { error })
        );
    },
  });

  const requireOwner = (ownerId: number, sessionId: string) => {
    if (!hasOwner(sessionId, ownerId)) {
      throw new Error(`Renderer ${ownerId} does not own Oria session ${sessionId}`);
    }
  };

  const liveSessionId = (sessionId: string) => publicToLiveSession.get(sessionId) ?? sessionId;
  const liveSessionProfileParams = (sessionId: string) => {
    const profile = publicProfile(liveSessionTargets.get(sessionId)?.profile ?? null);
    return profile ? { profile } : {};
  };

  const capturePromptSession = (ownerId: number, publicSessionId: string) => {
    const generation = ownerGeneration(ownerId);
    const sessionOwners = owners.get(publicSessionId);
    const sessionId = liveSessionId(publicSessionId);
    const target = liveSessionTargets.get(publicSessionId);
    const workspace = sessionCwds.get(publicSessionId);
    const assertCurrent = () => {
      requireOwnerGeneration(ownerId, generation);
      requireOwner(ownerId, publicSessionId);
      const current = liveSessionTargets.get(publicSessionId);
      // A resume can refresh metadata for the same live, durable session.
      // The owner set changes when the session is torn down and recreated.
      if (
        shuttingDown ||
        sessionOwners !== owners.get(publicSessionId) ||
        sessionId !== liveSessionId(publicSessionId) ||
        target?.storedSessionId !== current?.storedSessionId ||
        publicProfile(target?.profile ?? null) !== publicProfile(current?.profile ?? null) ||
        workspace !== sessionCwds.get(publicSessionId)
      ) {
        throw new Error('Oria session changed while preparing the prompt.');
      }
    };
    return { sessionId, target, workspace, assertCurrent };
  };

  const prepareDesktopContext = async (
    ownerId: number,
    input: {
      attachmentIds?: readonly string[];
      sessionId: string;
      text?: string;
      workbenchContext?: true;
      engineeringStrictMode?: true;
    },
    session = capturePromptSession(ownerId, input.sessionId)
  ) => {
    const { target, workspace } = session;
    const preparedContext =
      input.workbenchContext && getWorkbenchContext
        ? await getWorkbenchContext().catch(() => undefined)
        : undefined;
    const workbenchContext =
      typeof preparedContext === 'string' ? preparedContext : preparedContext?.text;
    const request = input.text ?? '';
    const ids = input.attachmentIds ?? [];
    const rawIntent = ownerId > 0 ? naturalIntent(request) : null;
    const attached =
      rawIntent?.kind === 'clarify' &&
      ids.length === 1 &&
      isLocalAttachmentId(ids[0]) &&
      isAttachedDocumentRead(request, [
        (await getLocalAttachmentStore().get(ids[0]))?.filename ?? '',
      ]);
    const intent = attached ? null : rawIntent;
    const needsScope = ownerId > 0 && (intent !== null || hasExplicitRpeScope(request));
    if (intent?.kind === 'clarify')
      throw new Error(
        '请明确文件名和操作，例如「预览 input.json」或「把 input.json 格式化另存为 output.json」。'
      );
    if (needsScope && ids.length) throw new Error('请单独提交项目文件操作，不要同时附加文件。');
    const rpeServer =
      !attached && getRpeWorkflow && workspace
        ? await Promise.resolve()
            .then(() =>
              getRpeWorkflow().getMcpServerConfig(ownerId, input.sessionId, workspace, {
                profile: target?.profile ?? 'default',
                text: input.text,
              })
            )
            .catch((error: unknown) => {
              console.warn('[rpe-workflow] MCP composition unavailable', { error });
              return null;
            })
        : null;
    if (needsScope && !rpeServer?.args.includes('--proposal-scope'))
      throw new Error(
        workspace
          ? '没有提交任务。请启用支持受限 JSON 的 RPE 组件；如果当前组件不支持，请先升级。'
          : '请先选择项目文件夹。没有提交受限 JSON 任务。'
      );
    session.assertCurrent();
    const surface = {
      ...(input.engineeringStrictMode
        ? { oria_strict_log_limit: resolveHarnessProfile('bot', input).postToolMaxChars }
        : {}),
      ...(workbenchContext ? { oria_workbench_context: workbenchContext } : {}),
    };
    const stdio = rpeServer
      ? {
          command: rpeServer.command,
          args: rpeServer.args,
          env: rpeServer.env,
          ...(intent
            ? {
                recovery:
                  intent.kind === 'read'
                    ? { input_path: intent.source }
                    : {
                        task: (input.text ?? '').trim(),
                        input_path: intent.source,
                        output_path: intent.target,
                        style: intent.style,
                      },
              }
            : {}),
          ...(rpeServer.clarify ? { clarify: rpeServer.clarify } : {}),
          ...(rpeServer.workflowHints?.length ? { suggestions: rpeServer.workflowHints } : {}),
          ...(rpeServer.workflowRules?.length ? { rules: rpeServer.workflowRules } : {}),
        }
      : null;
    const recordTurn = (admission: unknown) => {
      const record = typeof preparedContext === 'object' ? preparedContext?.record : undefined;
      if (record && typeof admission === 'string') {
        const id = JSON.stringify([input.sessionId, admission]);
        const persist = (contextTokens?: number) => {
          const conversation = target
            ? JSON.stringify([target.profile, target.storedSessionId])
            : input.sessionId;
          void record({ sessionId: conversation, turnId: admission, contextTokens }).catch(
            () => undefined
          );
        };
        const settlement = settledMemoryTurns.get(id);
        if (settlement) {
          settledMemoryTurns.delete(id);
          if (settlement.injected) persist(settlement.contextTokens);
        } else if (!pendingMemoryInjections.has(id)) {
          pendingMemoryInjections.set(id, persist);
          if (pendingMemoryInjections.size > 256) {
            const oldest = pendingMemoryInjections.keys().next().value;
            if (oldest) pendingMemoryInjections.delete(oldest);
          }
        }
      }
    };
    return { surface, stdio, recordTurn, rpeServer };
  };

  // Old-session UX-4: hydrate tool-written allowlist from main-process Oria Core
  // history (lazy+cached). Never trust a renderer-supplied path list.
  registerSessionToolWrittenHistoryHydrator(async (ownerId, sessionId) => {
    requireOwner(ownerId, sessionId);
    const response = object(
      await supervisor.request('session.history', {
        session_id: liveSessionId(sessionId),
        ...liveSessionProfileParams(sessionId),
      })
    );
    return (Array.isArray(response.messages) ? response.messages : [])
      .map(historyMessage)
      .filter((message): message is OriaCoreHistoryMessage => message !== null);
  });

  const cleanupSession = (
    sessionId: string,
    options: { liveId?: string; keepCreatedMapping?: boolean } = {}
  ) => {
    const liveId = options.liveId ?? liveSessionId(sessionId);
    const wasOwned = owners.has(sessionId);
    replay.forget(sessionId);
    flushPendingEvents(sessionId);
    vaultOutputStreams.clear(sessionId);
    legacyVaultPrompts.clear(sessionId);
    desktopPrompts.clear(sessionId);
    clearWorkerClarification(sessionId);
    owners.delete(sessionId);
    publicToLiveSession.delete(sessionId);
    unbindLiveSession(sessionId, liveId);
    liveSessionTargets.delete(sessionId);
    modelSessionFences.delete(sessionId);
    modelConfirmations.delete(sessionId);
    jsonReview.clearSession(sessionId);
    recovery.clear(sessionId);
    activeTurns.delete(sessionId);
    endDreamTurn(liveId);
    executionGenerations.delete(sessionId);
    sessionCwds.delete(sessionId);
    clearSessionToolWrittenPaths(sessionId);
    sessionProjectIds.delete(sessionId);
    sessionPreviewRoots.delete(sessionId);
    if (!options.keepCreatedMapping) {
      const storedId = createdPublicToStoredSession.get(sessionId);
      if (storedId) createdStoredToPublicSession.delete(storedId);
      createdPublicToStoredSession.delete(sessionId);
    }
    // Archive and delete can close a session through this shared cleanup path.
    if (wasOwned) void sessionClosed.emit(sessionId);
  };

  const requestVoid = async (method: OriaCoreRpcMethod, params: Record<string, unknown>) => {
    await supervisor.request(method, params);
  };

  const closeLiveSession = (
    liveId: string,
    sessionId = liveId,
    profileOverride?: string | null
  ): Promise<unknown> => {
    flushPendingEvents(sessionId);
    const current = liveCloseOperations.get(liveId);
    if (current) return current;
    const operation = supervisor.request('session.close', {
      session_id: liveId,
      ...(profileOverride === undefined
        ? liveSessionProfileParams(sessionId)
        : profileOverride
          ? { profile: profileOverride }
          : {}),
    });
    liveCloseOperations.set(liveId, operation);
    void operation
      .finally(() => {
        if (liveCloseOperations.get(liveId) === operation) liveCloseOperations.delete(liveId);
      })
      .catch(() => undefined);
    return operation;
  };

  const withSemanticOperation = async <T>(
    ownerId: number,
    sessionId: string,
    operationId: string,
    operation: () => Promise<T>
  ): Promise<T> => {
    if (activeSemanticOperation) {
      throw new Error(
        `A semantic archive operation is already running for ${activeSemanticOperation.sessionId}`
      );
    }
    activeSemanticOperation = { ownerId, sessionId, operationId };
    try {
      return await operation();
    } finally {
      activeSemanticOperation = null;
    }
  };

  const profileParamsForSession = (sessionId: string): Record<string, string> => {
    const profile = sessionProfiles.get(sessionId);
    return profile ? { profile } : {};
  };

  const listedSessionTarget = createOriaCoreListedSessionTargetResolver(listedManagedOwners);

  const durableSessionTarget = (ownerId: number, sessionId: string) => {
    const createdPublicSessionId = createdStoredToPublicSession.get(sessionId);
    const ownershipSessionId = owners.has(sessionId)
      ? sessionId
      : (createdPublicSessionId ?? sessionId);
    const currentOwners = owners.get(ownershipSessionId);
    if (currentOwners?.size && !currentOwners.has(ownerId)) {
      throw new Error(`Renderer ${ownerId} does not own Oria session ${sessionId}`);
    }
    const authoritativeTarget =
      (currentOwners?.has(ownerId) ? liveSessionTargets.get(ownershipSessionId) : undefined) ??
      listedSessionTarget(ownerId, ownershipSessionId);
    return {
      ownershipSessionId,
      storedSessionId:
        authoritativeTarget?.storedSessionId ??
        createdPublicToStoredSession.get(ownershipSessionId) ??
        sessionId,
      profile: authoritativeTarget?.profile ?? null,
    };
  };

  const ownedDurableSessionTarget = (ownerId: number, sessionId: string) => {
    const target = durableSessionTarget(ownerId, sessionId);
    if (
      !hasOwner(target.ownershipSessionId, ownerId) &&
      !listedSessionTarget(ownerId, target.ownershipSessionId)
    ) {
      throw new Error(`Renderer ${ownerId} does not own Oria session ${sessionId}`);
    }
    return target;
  };

  const sessionLifecycle = createOriaCoreSessionLifecycle({
    supervisor,
    replay,
    attachmentHome,
    requestVoid,
    closeLiveSession,
    liveSessionTargets,
    listedSessionTarget,
    sessionProfiles,
    sessionWorkspaceKinds,
    sessionProjectIds,
    liveSessionId,
    flushPendingEvents,
    vaultOutputStreams,
    activeTurns,
    owners,
    emit,
    endDreamTurn,
    executionGenerations,
    legacyVaultPrompts,
    desktopPrompts,
    clearWorkerClarification,
    ownerGeneration,
    unbindLiveSession,
    publicToLiveSession,
    bindLiveSession,
    addOwner,
    modelSessionFences,
    sessionCwds,
    rememberPreviewRoots,
    publishWorkerClarification,
    requireOwnerGeneration,
    ownedDurableSessionTarget,
    getService: () => service,
    createdPublicToStoredSession,
    createdStoredToPublicSession,
    hasOwner,
    requireOwner,
    sessionPreviewRoots,
    releaseSessionOperations,
  });

  const { activateSession, ...sessionMutationMethods } = sessionLifecycle.methods;
  const { listSessions, ...durableSessionMethods } = createOriaCoreSessionCatalog({
    supervisor,
    ownerGeneration,
    requireOwnerGeneration,
    parseProfileListResponse,
    profileHandoffTargetPublicSessions: profileHandoff.profileHandoffTargetPublicSessions,
    createdStoredToPublicSession,
    hasOwner,
    listedManagedOwners,
    sessionProfiles,
    sessionWorkspaceKinds,
    sessionProjectIds,
    requestVoid,
    liveSessionTargets,
    createdPublicToStoredSession,
  });

  // Instance maintenance drains calls and stops children before rewriting their home.
  // The same service, subscriptions and profile watcher are reused after restart.
  const stopForMaintenance = async () => {
    channelSetup.dispose();
    flushPendingEvents();
    clearDreamTurns();
    pendingMemoryInjections.clear();
    settledMemoryTurns.clear();
    await supervisor.stop();
    if (restBackend) await restBackend.stop();
    if (opsRunner) await opsRunner.stop();
  };
  const service: RuntimeServiceWithLifecycleHooks = {
    stopForMaintenance,
    // The initialization gate wraps top-level methods. Subscriptions must work
    // before initialization, so expose them through a passive property.
    sessionLifecycleHooks: {
      onSessionInterrupt: sessionInterrupted.subscribe,
      onSessionClosed: sessionClosed.subscribe,
    },
    async initialize() {
      const status = await supervisor.start();
      if (status.state === 'ready') {
        void supervisor
          .request('session.semantic_archive.purge_due', { batch_size: 20 })
          .catch(() => undefined);
      }
      return status;
    },
    getStatus: () => supervisor.getStatus(),
    async revalidateConnection() {
      // Official Hermes re-probes a cached backend connection and may rebuild
      // a dead remote one. New CC's local backend self-heals in the supervisor
      // (exit/restart ladder), so this is a truthful liveness read: ready when
      // the managed process is up, no remote rebuild concept.
      return { ok: supervisor.getStatus().state === 'ready', rebuilt: false };
    },
    async getCrashForensics(input) {
      // Bounded tail only; forensics are evidence, not a streaming log.
      const limit =
        input.limit === undefined ? 20 : Math.min(100, Math.max(1, Math.floor(input.limit)));
      if (!supervisor.readCrashForensics) return [];
      return supervisor.readCrashForensics(limit);
    },
    ...createOriaCoreModelService({
      supervisor,
      taskRouting,
      hubRest,
      requestVoid,
      liveSessionTargets,
      listedManagedOwners,
      createdPublicToStoredSession,
      sessionProfiles,
      liveSessionId,
      modelSessionFences,
      modelConfirmations,
      async resolveModelSession(sessionId, staleLiveSessionId) {
        const ownerId =
          owners.get(sessionId)?.values().next().value ??
          [...listedManagedOwners].find(([, scopes]) =>
            [...scopes.values()].some((scope) => scope.has(sessionId))
          )?.[0];
        if (ownerId === undefined) {
          throw new Error(`Oria public session ${sessionId} has no model activation owner`);
        }
        const generation = ownerGeneration(ownerId);
        if (
          sessionLifecycle.hasPendingSessionResume(sessionId) ||
          (staleLiveSessionId !== undefined && liveSessionId(sessionId) === staleLiveSessionId)
        )
          await sessionLifecycle.resumeSession(ownerId, sessionId, generation);
        else if (!liveSessionTargets.has(sessionId))
          await service.activateSession(ownerId, sessionId);
        requireOwnerGeneration(ownerId, generation);
        requireOwner(ownerId, sessionId);
        return liveSessionId(sessionId);
      },
    }),
    listSessions,
    messagingOnboarding: channelSetup.run,
    ...createOriaCoreProfileService({
      supervisor,
      requestVoid,
      parseProfileListResponse,
      notifyProfilesChanged,
      selectMessagingProfile: channelSetup.cancel,
      hubRest: restBackend ? hubRest : undefined,
    }),
    ...createOriaCoreGroupService({ supervisor }),
    ...sessionMutationMethods,
    ...durableSessionMethods,
    activateSession(ownerId, sessionId, options) {
      if (recoverySelection.get(ownerId)?.sessionId !== sessionId)
        selectRecovery(ownerId, sessionId);
      return activateSession(ownerId, sessionId, options);
    },
    getOwnedSessionCwd(ownerId, sessionId) {
      // git-panel 等边界可能持 stored session id；先归一到运行时 key
      // （create/branch/resume 均以传入 id 入表，stored→public 只做同代宽化）。
      const key = createdStoredToPublicSession.get(sessionId) ?? sessionId;
      requireOwner(ownerId, key);
      const cwd = sessionCwds.get(key);
      if (!cwd) throw new Error(`Oria session ${sessionId} has no native cwd`);
      return cwd;
    },
    getOwnedProjectSessionCwd(ownerId, sessionId) {
      requireOwner(ownerId, sessionId);
      if (sessionWorkspaceKinds.get(sessionId) !== 'project') {
        throw new Error(`Oria session ${sessionId} is not a project workspace`);
      }
      return service.getOwnedSessionCwd(ownerId, sessionId);
    },
    async resolvePreviewTarget(ownerId, input) {
      if (!input.target.trim()) throw new Error('Preview target is required.');
      const source = input.target.trim();
      // Expand before containment checks; the home directory grants no additional authority.
      const expanded = /^~[\\/]/.test(source) ? path.join(homedir(), source.slice(2)) : source;
      let parsed: URL | null = null;
      try {
        parsed = path.isAbsolute(expanded) ? null : new URL(expanded);
      } catch {
        /* A relative or native absolute file path. */
      }
      // Preserve the existing public URL behavior; files always require an owner.
      if (parsed && parsed.protocol !== 'file:')
        return resolveOriaCorePreviewTarget('', input.target);
      const key = createdStoredToPublicSession.get(input.sessionId) ?? input.sessionId;
      const cwd = service.getOwnedSessionCwd(ownerId, key);
      const isCurrent = capturePreviewBinding(key, cwd);
      const generation = ownerGeneration(ownerId);
      const assertCurrent = () => {
        requireOwnerGeneration(ownerId, generation);
        requireOwner(ownerId, key);
        if (!isCurrent()) throw new Error('Oria session changed while resolving the preview.');
      };
      const target = parsed ? fileURLToPath(parsed) : path.resolve(cwd, expanded);
      const isProject = sessionWorkspaceKinds.get(key) === 'project';
      if (!isProject && !sessionPreviewRoots.has(key)) {
        const storedSessionId = liveSessionTargets.get(key)?.storedSessionId ?? key;
        const managed = await historicalManagedPreviewDirectory(cwd, storedSessionId);
        assertCurrent();
        if (managed) {
          await rememberPreviewRoots(key, cwd, managed.output, managed.canonicalRoot);
          assertCurrent();
        }
      }
      const roots: Array<{ root: string; canonicalRoot?: string }> = isProject
        ? [{ root: cwd }]
        : (sessionPreviewRoots.get(key) ?? []);
      // The renderer promotes the canonical path returned by the file preview.
      // It may differ from the path used to bind a symlinked workspace.
      if (isProject && input.preferBrowser === true) {
        roots[0].canonicalRoot = await realpath(cwd).catch(() => undefined);
      }
      const boundary = roots
        .flatMap(({ root, canonicalRoot }) => [
          { root, canonicalRoot },
          ...(input.preferBrowser === true && canonicalRoot && canonicalRoot !== root
            ? [{ root: canonicalRoot, canonicalRoot }]
            : []),
        ])
        .find(({ root }) => {
          const relative = path.relative(root, target);
          return (
            relative === '' ||
            (relative !== '..' &&
              !relative.startsWith(`..${path.sep}`) &&
              !path.isAbsolute(relative))
          );
        });
      const finish = async (
        resolved: OriaCoreResolvedPreviewTarget,
        allowedRoot: string | null
      ): Promise<OriaCoreResolvedPreviewTarget> => {
        assertCurrent();
        if (input.preferBrowser === true && resolved.kind === 'file') {
          const url = await registerAuthorizedLocalBrowserPreview({
            filePath: resolved.path,
            allowedRoot,
          });
          assertCurrent();
          return { kind: 'url', url, label: resolved.label, source };
        }
        return { ...resolved, source };
      };
      if (boundary) {
        const resolved = await resolveOriaCorePreviewTarget(boundary.root, target, undefined, {
          expectedRoot: boundary.canonicalRoot,
        });
        assertCurrent();
        if (resolved.kind === 'file' && !isProject) {
          // The binary transport uses the same exact-file session product list.
          // Register only the successfully verified target, never its directory.
          rememberSessionToolWrittenPaths(key, [resolved.path], undefined, { realpath: false });
        }
        return finish(resolved, boundary.canonicalRoot ?? boundary.root);
      }
      await ensureSessionToolWrittenHydrated(ownerId, key, cwd);
      assertCurrent();
      const access = accessSessionToolWrittenPath(key, target, cwd);
      if (access.status === 'missing') throw new Error('Preview file was not found or was moved.');
      if (access.status !== 'allowed')
        throw new Error('Preview file is outside the session workspace or authorized products.');
      const resolved = await resolveOriaCorePreviewTarget(
        path.dirname(access.path),
        access.path,
        undefined,
        { expectedRoot: path.dirname(access.path), expectedTarget: access.path }
      );
      return finish(resolved, null);
    },
    ...createOriaCoreHistoryService({
      vault,
      supervisor,
      hubRest,
      ownedDurableSessionTarget,
      ownerGeneration,
      requireOwnerGeneration,
      requireOwner,
      hasLiveSession: (sessionId) => publicToLiveSession.has(sessionId),
      liveSessionId,
      liveSessionProfileParams,
    }),
    async resolveUnknownPrompt(ownerId, input) {
      requireOwner(ownerId, input.sessionId);
      const session = capturePromptSession(ownerId, input.sessionId);
      if (!session.target) throw new Error('ORIA_CORE_ADMISSION_UNKNOWN');
      return promptOutbox.resolveUnknown(session.target, input, session.assertCurrent);
    },
    async getPromptReceipt(ownerId, input) {
      requireOwner(ownerId, input.sessionId);
      const session = capturePromptSession(ownerId, input.sessionId);
      if (!session.target) return null;
      const result = await promptOutbox.lookup(session.target, input.submissionId);
      session.assertCurrent();
      return result;
    },
    async reviewJsonDraft(ownerId, input) {
      const { sessionId } = input;
      requireOwner(ownerId, sessionId);
      const session = capturePromptSession(ownerId, sessionId);
      const selection = recoverySelection.get(ownerId);
      const inactive = () =>
        ownerId <= 0 ||
        !session.workspace ||
        activeTurns.has(sessionId) ||
        (selection && selection.sessionId !== sessionId) ||
        recoverySelection.get(ownerId) !== selection;
      if (inactive())
        return { kind: 'clarify', reason: session.workspace ? 'unavailable' : 'workspace' };
      const status = await getRpeWorkflow?.().getStatus?.(ownerId, true);
      session.assertCurrent();
      if (
        inactive() ||
        !status?.enabled ||
        !status.available ||
        status.capabilities?.scopedJson !== true ||
        status.capabilities.mcpStdio === false
      )
        return {
          kind: 'clarify',
          reason: !status?.enabled ? 'disabled' : !status.available ? 'unavailable' : 'unsupported',
        };
      return jsonReview.review(
        { ownerId, sessionId, workspace: session.workspace!, assertCurrent: session.assertCurrent },
        input
      );
    },
    async getScopedJsonRecovery(ownerId, sessionId) {
      return hasOwner(sessionId, ownerId) && !activeTurns.has(sessionId)
        ? recovery.offer(ownerId, sessionId)
        : null;
    },
    async continueScopedJsonRecovery(ownerId, input) {
      if (!hasOwner(input.sessionId, ownerId)) return { kind: 'unavailable' };
      const ticket = recovery.consume(ownerId, input);
      if (!ticket || !getRpeWorkflow) return { kind: 'unavailable' };
      const original = ticket.context;
      const release = retainRpeRuntime();
      let dispatched = false;
      const assertCurrent = () => {
        original.assertCurrent();
        if (
          !ticket.isCurrent() ||
          activeTurns.has(input.sessionId) ||
          !supervisor.getStatus().wire?.scopedRpeDeterministicRecovery
        )
          throw new Error('Scoped JSON recovery is no longer current.');
      };
      try {
        const rpe = getRpeWorkflow();
        const revalidate = async () => {
          assertCurrent();
          const fresh = await rpe.getMcpServerConfig(ownerId, input.sessionId, original.workspace, {
            profile: original.profile,
            text: original.originalPrompt,
          });
          assertCurrent();
          if (!fresh || !isDeepStrictEqual(fresh, original.config))
            throw new Error('Scoped JSON context changed.');
        };
        const result = await callScopedRpeJsonPlan(
          original.config,
          original.plan,
          revalidate,
          () => {
            assertCurrent();
            dispatched = true;
          }
        );
        assertCurrent();
        if (result?.kind === 'preview' && original.plan.kind === 'read') {
          return canDisplayPreview(original.plan.parameters.input_path, result.text)
            ? result
            : { kind: 'unconfirmed' };
        }
        if (result?.kind === 'proposal') {
          const view = await rpe.adoptMcpTask(ownerId, {
            operationId: result.operationId,
            sessionId: input.sessionId,
            workspace: original.workspace,
            profile: original.profile,
          });
          assertCurrent();
          if (view?.status === 'awaiting_confirmation') return { kind: 'pending-review' };
        }
      } catch {
        // Do not retry: after a transport failure a proposal may already exist.
      } finally {
        ticket.finish();
        release();
      }
      return { kind: dispatched ? 'unconfirmed' : 'unavailable' };
    },
    async discardScopedJsonRecovery(ownerId, input) {
      if (!hasOwner(input.sessionId, ownerId)) return false;

      // Scope exit can precede evidence (so there may be no opaque offer yet).
      if (!input.recoveryId && recoverySelection.get(ownerId)?.sessionId === input.sessionId)
        recoverySelection.delete(ownerId);
      return recovery.discard(ownerId, input);
    },
    async submitPrompt(ownerId, input) {
      requireOwner(ownerId, input.sessionId);
      recovery.clear(input.sessionId);
      const selection = selectRecovery(ownerId, input.sessionId);
      let acceptSource: ((id: string) => void) | undefined;
      let tracked: ReturnType<typeof recovery.begin> | undefined;
      let acknowledged = false;
      const endSubmission = beginDreamSensitiveTurn();
      const endRuntimeUse = retainRpeRuntime();
      try {
        const session = capturePromptSession(ownerId, input.sessionId);
        const { sessionId } = session;
        const bindSource = jsonReview.begin({
          ownerId,
          sessionId: input.sessionId,
          workspace: session.workspace ?? '',
          assertCurrent: session.assertCurrent,
        });
        let text = input.text;
        const ponytail = /^\/ponytail(?:\s+([\s\S]*))?$/i.exec(text.trim());
        if (ponytail) {
          const argument = ponytail[1] ?? '';
          const arg = /^(?:lite|full|ultra|off)(?:\s|$)/i.test(argument)
            ? argument
            : ['lite', argument].filter(Boolean).join(' ');
          const skill = object(
            await supervisor.request('command.dispatch', {
              session_id: sessionId,
              name: 'ponytail',
              arg,
            })
          );
          if (
            skill.type !== 'skill' ||
            skill.name !== 'ponytail' ||
            typeof skill.message !== 'string'
          ) {
            throw new Error('Oria did not load the Ponytail skill');
          }
          text = skill.message;
        }
        const { surface, stdio, recordTurn, rpeServer } = await prepareDesktopContext(
          ownerId,
          input,
          session
        );
        const response = object(
          await withOriaCorePromptAttachments(
            input.attachmentIds ?? [],
            attachmentHome,
            session.target?.profile ?? null,
            async (textParts, images) => {
              session.assertCurrent();
              return promptOutbox.submit(
                session.target,
                input,
                session.assertCurrent,
                async (identity) => {
                  const params = {
                    session_id: sessionId,
                    ...(input.submissionId ? { submission_id: input.submissionId } : {}),
                    ...identity,
                    ...liveSessionProfileParams(input.sessionId),
                    text: textParts.length
                      ? `${text}\n\nUser-provided attachment contents:\n${textParts.join('\n\n')}`
                      : text,
                    ...(images.length ? { attachments: images } : {}),
                    ...surface,
                  };
                  if (!stdio) return supervisor.request('prompt.submit', params);
                  if (
                    ownerId > 0 &&
                    stdio.recovery &&
                    text === input.text &&
                    !input.attachmentIds?.length
                  ) {
                    const intent = naturalIntent(text);
                    if (intent?.kind === 'read' || intent?.kind === 'copy') {
                      acceptSource = await bindSource(
                        text,
                        intent.kind === 'read'
                          ? { action: 'preview', source: intent.source }
                          : {
                              action: 'copy',
                              source: intent.source,
                              target: intent.target,
                              style: intent.style,
                            }
                      );
                    }
                  }
                  const plan = ownerId > 0 && stdio.recovery && recoveryPlan(input.text);
                  if (
                    plan &&
                    session.workspace &&
                    input.submissionId &&
                    !input.attachmentIds?.length &&
                    text === input.text &&
                    rpeServer &&
                    supervisor.getStatus().wire?.scopedRpeDeterministicRecovery
                  ) {
                    if (
                      recoverySelection.get(ownerId) !== selection ||
                      !hasExactRpePlanScope(rpeServer, plan) ||
                      !isDeepStrictEqual(plan.parameters, stdio.recovery)
                    )
                      throw new Error('Scoped JSON request changed.');
                    tracked = recovery.begin({
                      sessionId: input.sessionId,
                      submissionId: input.submissionId,
                      ownerId,
                      originalPrompt: text,
                      plan:
                        plan.kind === 'read'
                          ? { kind: 'read', source: plan.parameters.input_path }
                          : {
                              kind: 'copy',
                              source: plan.parameters.input_path,
                              target: plan.parameters.output_path,
                              style: plan.parameters.style,
                            },
                      context: {
                        plan,
                        config: structuredClone(rpeServer),
                        workspace: session.workspace,
                        profile: session.target?.profile ?? 'default',
                        originalPrompt: text,
                        assertCurrent: () => {
                          session.assertCurrent();
                          if (recoverySelection.get(ownerId) !== selection)
                            throw new Error('Conversation changed.');
                        },
                      },
                    });
                  }
                  try {
                    return await supervisor.request('prompt.submit', {
                      ...params,
                      oria_rpe_stdio: tracked ? { ...stdio, deterministic_recovery: true } : stdio,
                    });
                  } catch (error) {
                    const fields =
                      error instanceof OriaCoreJsonRpcError && error.code === 4001
                        ? object(error.data).fields
                        : undefined;
                    // A detached older owner refuses unknown fields before admitting the prompt.
                    if (
                      stdio.args.includes('--proposal-scope') ||
                      !Array.isArray(fields) ||
                      fields.length !== 1 ||
                      fields[0] !== 'oria_rpe_stdio'
                    ) {
                      throw error;
                    }
                    session.assertCurrent();
                    return supervisor.request('prompt.submit', params);
                  }
                }
              );
            }
          )
        );
        const admission = response.admissionId ?? response.admission_id;
        if (input.workbenchContext || response.status === 'terminal') {
          // Canonical submit returns an AdmissionReceipt directly. On an exact
          // retry it can already be terminal, or paused after an owner restart.
          const receipt = object(response.receipt);
          const status = response.status ?? receipt.status;
          const outcome = response.outcome ?? receipt.outcome;
          if (response.accepted === false) throw new Error('Oria Core did not accept the prompt.');
          if (status === 'terminal') {
            if (typeof admission !== 'string' || !admission)
              throw new Error('ORIA_CORE_ADMISSION_UNKNOWN');
            if (outcome !== 'completed') throw new Error('ORIA_CORE_ADMISSION_ENDED');
            if (input.submissionId) acceptSource?.(admission);
            tracked?.acknowledge(admission);
            acknowledged = true;
            return { accepted: true, admissionId: admission, receipt: { status, outcome } };
          }
          if (
            (status === undefined && response.accepted !== true && typeof admission !== 'string') ||
            (status !== undefined &&
              status !== 'queued' &&
              status !== 'started' &&
              status !== 'streaming')
          ) {
            throw new Error('ORIA_CORE_ADMISSION_UNKNOWN');
          }
        }
        // The server can publish completion before the first ACK or our disk flush.
        if (
          typeof admission !== 'string' ||
          !settledMemoryTurns.has(JSON.stringify([input.sessionId, admission]))
        )
          activeTurns.add(input.sessionId);
        if (response.accepted !== false && typeof admission === 'string' && admission) {
          if (input.submissionId) acceptSource?.(admission);
          tracked?.acknowledge(admission);
          acknowledged = true;
        }
        recordTurn(admission);
        return {
          accepted: true,
          ...('admissionId' in response
            ? { admissionId: response.admissionId }
            : 'admission_id' in response
              ? { admissionId: response.admission_id }
              : {}),
          ...('receipt' in response ? { receipt: response.receipt } : {}),
        };
      } finally {
        if (!acknowledged) tracked?.abandon();
        endRuntimeUse();
        endSubmission();
      }
    },
    ...createOriaCoreTurnControlService({
      supervisor,
      desktopQueueContext: Boolean(getWorkbenchContext || getRpeWorkflow),
      queueWindowId(ownerId) {
        const id = queueWindowIds.get(ownerId) ?? randomUUID();
        queueWindowIds.set(ownerId, id);
        return id;
      },
      ownedDurableSessionTarget,
      hasOwner,
      liveSessionId,
      requireOwner,
      liveSessionProfileParams,
    }),
    async interrupt(ownerId, sessionId) {
      if (hasOwner(sessionId, ownerId)) {
        jsonReview.clearSession(sessionId);
        recovery.clear(sessionId);
      }
      requireOwner(ownerId, sessionId);
      const target = ownedDurableSessionTarget(ownerId, sessionId);
      const liveId = liveSessionId(sessionId);
      const generation = executionGenerations.get(sessionId);
      desktopPrompts.cancelPreviews(sessionId);
      void sessionInterrupted.emit(sessionId);
      const response = object(
        await supervisor.request('session.interrupt', {
          session_id: liveId,
          ...(generation !== undefined
            ? {
                execution_generation: generation,
                pause_desktop_queue: true,
                ...liveSessionProfileParams(sessionId),
              }
            : {}),
        })
      );
      if (response.status === 'rejected') {
        return {
          accepted: false,
          status: 'rejected',
          reason:
            typeof response.reason === 'string' && response.reason.trim()
              ? response.reason
              : 'Oria rejected the interrupt request',
        } satisfies OriaCoreTurnControlReceipt;
      }
      const generationFencedReceipt =
        generation !== undefined &&
        response.execution_generation === generation &&
        object(response.ref).session_id === liveId;
      if (response.status !== 'interrupted' && !generationFencedReceipt) {
        throw new Error('Oria returned an invalid interrupt receipt');
      }
      const queue =
        response.queue === undefined
          ? undefined
          : assertTurnQueueOwner(turnQueueSnapshot(response.queue), target);
      return {
        accepted: true,
        status: 'interrupted',
        ...(queue ? { queue } : {}),
      } satisfies OriaCoreTurnControlReceipt;
    },
    async steer(ownerId, input) {
      if (hasOwner(input.sessionId, ownerId)) {
        jsonReview.clearSession(input.sessionId);
        recovery.clear(input.sessionId);
      }
      requireOwner(ownerId, input.sessionId);
      if (ownerId > 0 && isScopedRpeTurn(input.text))
        throw new Error('Send a scoped JSON request as a separate turn.');
      const response = object(
        await supervisor.request('session.steer', {
          session_id: liveSessionId(input.sessionId),
          text: input.text,
        })
      );
      if (response.status === 'queued') {
        return { accepted: true, status: 'queued' } satisfies OriaCoreTurnControlReceipt;
      }
      if (response.status === 'rejected') {
        return {
          accepted: false,
          status: 'rejected',
          reason:
            typeof response.reason === 'string' && response.reason.trim()
              ? response.reason
              : 'Oria rejected the steer request',
        } satisfies OriaCoreTurnControlReceipt;
      }
      throw new Error('Oria returned an invalid steer receipt');
    },
    async respond(ownerId, input: OriaCorePromptResponse) {
      requireOwner(ownerId, input.sessionId);
      const kind = (input as { kind: string }).kind;
      if (kind !== 'clarify' && kind !== 'sudo' && kind !== 'secret') {
        throw new Error('Oria approval responses require an approval id');
      }
      if (vault && input.kind === 'secret' && 'value' in input && input.value) {
        throw new Error('Use the credential vault to answer this secret request.');
      }
      if (/^srq-[a-f0-9]{12}(?::|$)/.test(input.requestId)) {
        const mapped = liveToPublicSessions.get(liveSessionId(input.sessionId));
        if (mapped?.size !== 1 || !mapped.has(input.sessionId)) {
          throw new Error('Oria prompt session is no longer uniquely attached');
        }
        await desktopPrompts.respond(input);
        return;
      }
      if ('vaultEnvVar' in input) {
        const liveId = liveSessionId(input.sessionId);
        const mapped = liveToPublicSessions.get(liveId);
        if (mapped?.size !== 1 || !mapped.has(input.sessionId)) {
          throw new Error('Oria vault prompt session is no longer uniquely attached');
        }
        await legacyVaultPrompts.acknowledge(
          input.sessionId,
          liveId,
          input.requestId,
          input.vaultEnvVar,
          ownerId,
          () => {
            if (!Object.hasOwn(sessionSecrets(input.sessionId), input.vaultEnvVar)) {
              throw new Error('Vault access was revoked.');
            }
            return supervisor.request('secret.respond', {
              session_id: liveId,
              request_id: input.requestId,
              value: { vaultEnvVar: input.vaultEnvVar },
            });
          }
        );
        return;
      }
      if (vault && input.kind === 'secret') {
        legacyVaultPrompts.withdraw(input.sessionId, input.requestId);
      }
      if (input.requestId.startsWith('worker-clarify:')) {
        const prompt = workerClarifications.get(input.sessionId);
        const mapped = liveToPublicSessions.get(liveSessionId(input.sessionId));
        if (
          !prompt ||
          input.kind !== 'clarify' ||
          input.requestId !== `worker-clarify:${prompt.generation}:${prompt.id}` ||
          mapped?.size !== 1 ||
          !mapped.has(input.sessionId)
        )
          throw new Error('Oria clarification is no longer available in this session');
        const result = object(
          await supervisor.request('clarify.respond', {
            session_id: liveSessionId(input.sessionId),
            ...liveSessionProfileParams(input.sessionId),
            execution_generation: prompt.generation,
            prompt_id: prompt.id,
            answer: input.answer,
          })
        );
        if (result.status !== 'resolved' && result.status !== 'already_resolved') {
          throw new Error('Oria returned an invalid clarification receipt');
        }
        if (workerClarifications.get(input.sessionId) === prompt)
          clearWorkerClarification(input.sessionId);
        return;
      }
      const method = `${kind}.respond` as OriaCoreRpcMethod;
      const { kind: _kind, sessionId: _sessionId, requestId, ...response } = input;
      await requestVoid(method, {
        session_id: liveSessionId(input.sessionId),
        request_id: requestId,
        ...response,
      });
    },
    async listApprovals(ownerId, sessionId) {
      requireOwner(ownerId, sessionId);
      const response = object(
        await supervisor.request('approval.list', {
          session_id: liveSessionId(sessionId),
          ...liveSessionProfileParams(sessionId),
        })
      );
      return (Array.isArray(response.approvals) ? response.approvals : [])
        .map(approvalRecord)
        .filter((item): item is OriaCoreApprovalRecord => item !== null);
    },
    async respondApproval(ownerId, input: OriaCoreApprovalResponseInput) {
      requireOwner(ownerId, input.sessionId);
      const response = object(
        await supervisor.request('approval.respond', {
          session_id: liveSessionId(input.sessionId),
          approval_id: input.approvalId,
          ...liveSessionProfileParams(input.sessionId),
          choice: input.choice,
        })
      );
      if (
        (response.resolved !== 0 && response.resolved !== 1) ||
        response.approval_id !== input.approvalId ||
        response.choice !== input.choice
      ) {
        throw new Error('Oria returned an invalid approval resolution');
      }
      const result: OriaCoreApprovalResolution = {
        resolved: response.resolved,
        approvalId: response.approval_id,
        choice: response.choice as OriaCoreApprovalChoice,
      };
      return result;
    },
    async resolveBrowserAssistance(ownerId, request) {
      return desktopPrompts.resolvePreview(ownerId, request);
    },
    async respondDesktopRead(ownerId, input: OriaCoreDesktopReadResponse) {
      requireOwner(ownerId, input.sessionId);
      if (input.kind === 'previewAct') {
        return desktopPrompts.respondPreview(ownerId, input.sessionId, input.requestId, input.text);
      }
      await requestVoid(desktopReadMethod[input.kind], {
        request_id: input.requestId,
        text: input.text,
      });
    },
    async closeSession(ownerId, sessionId) {
      if (hasOwner(sessionId, ownerId)) {
        jsonReview.clearSession(sessionId);
        recovery.clear(sessionId);
      }
      requireOwner(ownerId, sessionId);
      flushPendingEvents(sessionId);
      const liveId = liveSessionId(sessionId);
      const sessionOwners = owners.get(sessionId)!;
      desktopPrompts.cancelPreviews(sessionId, { ownerId });
      legacyVaultPrompts.release(sessionId, ownerId);
      sessionOwners.delete(ownerId);
      if (sessionOwners.size) return;
      vaultOutputStreams.clear(sessionId);
      owners.delete(sessionId);
      const cleanup = sessionClosed.emit(sessionId);
      const operation = (async () => {
        try {
          await closeLiveSession(liveId, sessionId);
        } finally {
          cleanupSession(sessionId, { liveId });
          await cleanup;
        }
      })();
      releaseSessionOperations.set(sessionId, operation);
      try {
        await operation;
      } finally {
        if (releaseSessionOperations.get(sessionId) === operation) {
          releaseSessionOperations.delete(sessionId);
        }
      }
    },
    ...createOriaCoreArchiveService({
      supervisor,
      requestVoid,
      getService: () => service,
      owners,
      createdStoredToPublicSession,
      createdPublicToStoredSession,
      hasOwner,
      listedSessionTarget,
      liveSessionId,
      closeLiveSession,
      cleanupSession,
      profileParamsForSession,
      durableSessionTarget,
      semanticPreviewProfiles,
      sessionProfiles,
      withSemanticOperation,
      sessionWorkspaceKinds,
      sessionProjectIds,
      addOwner,
      bindLiveSession,
      liveSessionTargets,
      sessionCwds,
    }),
    ...profileHandoff.methods,
    ...createOriaCoreCapabilityHubService({
      onCapabilityChanged(type) {
        if (!shuttingDown) for (const notify of capabilityListeners) notify(type);
      },
      supervisor,
      hubRest,
      opsRunner,
      requireOwner,
      sessionCwds,
    }),
    async releaseOwner(ownerId) {
      jsonReview.clearOwner(ownerId);
      recovery.clearOwner(ownerId);
      recoverySelection.delete(ownerId);
      flushPendingEvents();
      ownerGenerations.set(ownerId, ownerGeneration(ownerId) + 1);
      queueWindowIds.delete(ownerId);
      listedManagedOwners.delete(ownerId);
      channelSetup.cancel(ownerId);
      profileHandoff.releaseOwner(ownerId);
      const owned = [...owners.entries()]
        .filter(([, candidates]) => candidates.has(ownerId))
        .map(([sessionId]) => ({ sessionId, liveId: liveSessionId(sessionId) }));
      const releases = owned.map(({ sessionId, liveId }) => {
        const sessionOwners = owners.get(sessionId);
        desktopPrompts.cancelPreviews(sessionId, { ownerId });
        legacyVaultPrompts.release(sessionId, ownerId);
        sessionOwners?.delete(ownerId);
        if (sessionOwners?.size) return Promise.resolve();
        vaultOutputStreams.clear(sessionId);
        owners.delete(sessionId);
        const current = releaseSessionOperations.get(sessionId);
        if (current) return current;
        const cleanup = sessionClosed.emit(sessionId);
        const release = (async () => {
          try {
            await closeLiveSession(liveId, sessionId);
          } catch (cause) {
            if (cause instanceof OriaCoreShutdownError) {
              console.info(
                `[OriaEngineService] session ${sessionId} native close unconfirmed during shutdown`
              );
            } else {
              console.error(
                `[OriaEngineService] session ${sessionId} native close failed during owner release: ${cause instanceof Error ? cause.message : String(cause)}`
              );
            }
          } finally {
            if (!owners.has(sessionId) && liveSessionId(sessionId) === liveId) {
              cleanupSession(sessionId, { liveId });
            }
            await cleanup;
          }
        })();
        releaseSessionOperations.set(sessionId, release);
        void release.finally(() => {
          if (releaseSessionOperations.get(sessionId) === release) {
            releaseSessionOperations.delete(sessionId);
          }
        });
        return release;
      });
      await Promise.all(releases);
    },
    shutdown: async () => {
      shuttingDown = true;
      promptOutbox.dispose();
      profilesWatcher?.dispose();
      profilesChangedListeners.clear();
      capabilityListeners.clear();
      sessionInterrupted.clear();
      sessionClosed.clear();
      await stopForMaintenance();
    },
    onEvent(listener) {
      listeners.set(listener, undefined);
      return () => listeners.delete(listener);
    },
    subscribeIpcEvents(ownerId, send) {
      const buffer = createOriaCoreIpcDeltaBuffer(send);
      const receive = (event: OriaCoreHostEvent) => {
        if (event.ownerId !== ownerId) return;
        if (shuttingDown) send(event);
        else buffer.push(event);
      };
      const invalidateCapabilities = (type: CapabilityEvent) => {
        try {
          receive({ ownerId, type, payload: null, receivedAt: Date.now() });
        } catch {
          // A closed renderer must never reject a committed configuration change.
        }
      };
      capabilityListeners.add(invalidateCapabilities);
      listeners.set(receive, buffer.flush);
      return {
        flush: buffer.flush,
        dispose() {
          capabilityListeners.delete(invalidateCapabilities);
          listeners.delete(receive);
          buffer.flush();
        },
      };
    },
    onProfilesChanged(listener) {
      if (shuttingDown) return () => undefined;
      profilesChangedListeners.add(listener);
      return () => profilesChangedListeners.delete(listener);
    },
    onStatus: (listener) => supervisor.onStatus(listener),
  };
  return service;
}

export { createInvalidOriaCoreRuntimeService } from './service-unavailable';

export { createOriaCoreRuntimeService as createOriaEngineService };
export type { OriaCoreRuntimeService as OriaEngineService } from './service-types';
