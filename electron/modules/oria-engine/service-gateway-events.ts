import type { OriaCoreServerRequest } from './json-rpc-client';
import { parseBrowserAssistanceAction } from '../../shared/browser-assistance';
import { ToolStormBreaker } from '@oria/agent-core';
import { profileSecretVault, profileEnvPath } from './profile-secret-vault';
import { profileVaultMethods } from './profile-vault-methods';
import type { SecretVaultService } from '../secret-vault/service';
import { retainRpeRuntime } from '../rpe-workflow/component-activity';
import { beginDreamSensitiveTurn } from '../memory/dream-scheduler';
import { redactVaultOutput } from './vault-output';
import { VaultOutputStreams } from './vault-output-streams';
import { LegacyVaultPrompts } from './legacy-vault-prompts';
import { OriaCoreDesktopPrompts } from './desktop-prompts';
import path from 'node:path';
import { realpathSync } from 'node:fs';
import { gitPanelService } from '../git-panel/service';
import { windowRegistryService } from '../window-registry';
import { rememberToolCompleteForSession } from './session-tool-written-paths';
import type {
  OriaCoreSupervisorPort,
  OriaCoreHostEvent,
  OriaCoreProfileSessionIdentity,
  OriaCoreTurnQueueSnapshot,
} from './service-types';
import type { OriaCoreGatewayEvent } from './protocol';
import {
  object,
  approvalEventPayload,
  desktopReadMethod,
  runtimeProfile,
  turnQueueSnapshot,
} from './service-parsers';
import { assertOriaCoreTurnQueueOwner } from './service-session-targets';
import { OriaCoreSessionReplay } from './service-session-replay';

export type OriaCoreExecutionVault = Pick<
  SecretVaultService,
  'resolveAuthorizedSecretsForExecution' | 'redactVaultSecrets'
> &
  Partial<Pick<SecretVaultService, 'createStreamRedactor' | 'captureExecutionRedactors'>>;

interface GatewayToolStormTurn {
  generation?: number;
  breaker: ToolStormBreaker;
  startedCalls: Set<string>;
}

export function registerOriaCoreGatewayEvents({
  supervisor,
  profileVaultHome,
  vault,
  listeners,
  liveSessionTargets,
  sessionWorkspaceKinds,
  sessionCwds,
  owners,
  liveSessionProfileParams,
  liveToPublicSessions,
  getActiveSemanticOperation,
  publicToLiveSession,
  modelConfirmations,
  executionGenerations,
  activeTurns,
  listedManagedOwners,
  sessionProfiles,
  createdPublicToStoredSession,
  invalidateProfileHandoff,
  recoverReplayGap = () => {},
  onToolComplete,
  onMessageStart,
  onMessageComplete,
  onQueueContext,
}: {
  supervisor: OriaCoreSupervisorPort;
  profileVaultHome?: string;
  vault: OriaCoreExecutionVault | undefined;
  listeners: ReadonlyMap<(event: OriaCoreHostEvent) => void, unknown>;
  liveSessionTargets: Map<string, OriaCoreProfileSessionIdentity>;
  sessionWorkspaceKinds: Map<string, 'project' | 'projectless'>;
  sessionCwds: Map<string, string>;
  owners: Map<string, Set<number>>;
  liveSessionProfileParams: (sessionId: string) => { profile?: string };
  liveToPublicSessions: Map<string, Set<string>>;
  getActiveSemanticOperation: () => {
    ownerId: number;
    sessionId: string;
    operationId: string;
  } | null;
  publicToLiveSession: Map<string, string>;
  modelConfirmations: Map<string, { provider: string; model: string; token: string }>;
  executionGenerations: Map<string, number>;
  activeTurns: Set<string>;
  listedManagedOwners: Map<number, Map<string, Map<string, OriaCoreProfileSessionIdentity>>>;
  sessionProfiles: Map<string, string | null>;
  createdPublicToStoredSession: Map<string, string>;
  invalidateProfileHandoff: () => void;
  recoverReplayGap?: (sessionId: string) => void;
  onQueueContext?: (request: OriaCoreServerRequest) => Promise<void>;
  onMessageStart?: (sessionId: string, generation?: number) => void;
  onMessageComplete?: (
    sessionId: string,
    payload: Record<string, unknown>,
    generation?: number
  ) => void;
  onToolComplete?: (
    ownerId: number,
    sessionId: string,
    workspace: string | undefined,
    payload: Record<string, unknown>
  ) => void;
}) {
  const dreamTurns = new Map<string, { generation?: number; end: () => void }>();
  const toolStormTurns = new Map<string, GatewayToolStormTurn>();
  const clearToolStormTurn = (liveId: string, generation?: number) => {
    if (generation === undefined || toolStormTurns.get(liveId)?.generation === generation) {
      toolStormTurns.delete(liveId);
    }
  };
  const endDreamTurn = (liveId: string, generation?: number) => {
    // The service also calls this cleanup when it releases a live session.
    clearToolStormTurn(liveId, generation);
    const turn = dreamTurns.get(liveId);
    if (!turn || (generation !== undefined && turn.generation !== generation)) return;
    dreamTurns.delete(liveId);
    turn.end();
  };
  const clearDreamTurns = () => {
    for (const liveId of dreamTurns.keys()) endDreamTurn(liveId);
    toolStormTurns.clear();
  };
  const observeToolCall = (event: OriaCoreGatewayEvent, liveId: string, sessionId: string) => {
    const payload = object(event.payload);
    if (typeof payload.name !== 'string' || !payload.name) return;
    const activeGeneration = executionGenerations.get(sessionId);
    const generation = event.execution_generation ?? activeGeneration;
    let turn = toolStormTurns.get(liveId);
    const currentGeneration = turn?.generation ?? activeGeneration;
    if (
      currentGeneration !== undefined &&
      generation !== undefined &&
      generation < currentGeneration
    )
      return;
    if (!turn || turn.generation !== generation) {
      turn = { generation, breaker: new ToolStormBreaker(), startedCalls: new Set() };
      toolStormTurns.set(liveId, turn);
    }
    if (turn.breaker.tripCount) return;
    const callId = typeof payload.tool_id === 'string' ? payload.tool_id : undefined;
    if (event.type === 'tool.complete') {
      // Completion can be the only event when tool progress is disabled.
      if (!callId || turn.startedCalls.delete(callId)) return;
    } else if (callId) {
      if (turn.startedCalls.has(callId)) return;
      turn.startedCalls.add(callId);
    }
    const inspection = turn.breaker.inspect(payload.name, payload.args ?? {});
    if (!inspection.tripped) return;
    console.warn(
      `[Oria Core] Interrupting a tool storm in session ${sessionId} after ${inspection.count} matching calls.`
    );
    void supervisor
      .request<{ status?: string }>('session.interrupt', {
        session_id: liveId,
        ...(generation !== undefined ? { execution_generation: generation } : {}),
        pause_desktop_queue: true,
        ...liveSessionProfileParams(sessionId),
      })
      .then((result) => {
        if (result?.status === 'rejected') throw new Error('Tool storm interrupt rejected.');
      })
      .catch(() =>
        console.warn(`[Oria Core] Could not interrupt a tool storm in session ${sessionId}.`)
      );
  };
  const emit = (
    ownerId: number,
    event: OriaCoreGatewayEvent,
    transportFailure?: OriaCoreHostEvent['transportFailure'],
    displayOnly = false
  ) => {
    const hostEvent: OriaCoreHostEvent = {
      ownerId,
      receivedAt: Date.now(),
      type: event.type,
      payload: vault ? redactVaultOutput(event.payload, vault) : event.payload,
      ...('seq' in event ? { seq: event.seq } : {}),
      ...('replay_epoch' in event ? { replay_epoch: event.replay_epoch } : {}),
      ...(event.execution_generation !== undefined
        ? { execution_generation: event.execution_generation }
        : {}),
      ...(event.session_id ? { session_id: event.session_id } : {}),
      ...(transportFailure ? { transportFailure } : {}),
    };
    for (const [listener, flush] of [...listeners]) {
      // Only IPC subscribers have a delta buffer. Historical display data
      // must not trigger background tasks observing the live event stream.
      if (!displayOnly || flush) listener(hostEvent);
    }
  };

  const sessionSecrets = (sessionId: string) => {
    const target = liveSessionTargets.get(sessionId);
    if (!target || !vault) throw new Error('Vault execution context is unavailable.');
    return vault.resolveAuthorizedSecretsForExecution({
      profile: target.profile,
      projectPath:
        sessionWorkspaceKinds.get(sessionId) === 'project' ? sessionCwds.get(sessionId) : null,
    });
  };

  const legacyVaultPrompts = new LegacyVaultPrompts();
  const vaultOutputStreams = new VaultOutputStreams();
  const desktopPrompts = new OriaCoreDesktopPrompts(
    (sessionId, event) => {
      for (const ownerId of owners.get(sessionId) ?? []) emit(ownerId, event);
    },
    (sessionId, requestId, questionId, answer) =>
      supervisor.request('clarify.lock', {
        ...liveSessionProfileParams(sessionId),
        request_id: requestId,
        question_id: questionId,
        answer,
      }),
    vault
      ? (sessionId, envVar) => {
          if (!Object.hasOwn(sessionSecrets(sessionId), envVar))
            throw new Error('Vault access was revoked.');
        }
      : undefined
  );
  const dispatchPreviewAction = (
    sessionId: string,
    liveId: string,
    id: string,
    operation: unknown,
    reply: (text: string) => Promise<void>
  ) => {
    const target = liveSessionTargets.get(sessionId);
    const sessionOwners = owners.get(sessionId);
    const windows = [...(sessionOwners ?? [])].filter((owner) => owner > 0);
    const ownerId = windows.length === 1 ? windows[0] : undefined;
    const deadline = Date.now() + 120_000;
    const isCurrent = () => {
      const mapped = liveToPublicSessions.get(liveId);
      const current = liveSessionTargets.get(sessionId);
      return (
        ownerId !== undefined &&
        sessionOwners?.has(ownerId) === true &&
        sessionOwners === owners.get(sessionId) &&
        ![...sessionOwners].some((id) => id > 0 && id !== ownerId) &&
        mapped?.size === 1 &&
        mapped.has(sessionId) &&
        (publicToLiveSession.get(sessionId) ?? sessionId) === liveId &&
        !!target &&
        !!current &&
        target.storedSessionId === current.storedSessionId &&
        runtimeProfile(target.profile) === runtimeProfile(current.profile) &&
        Date.now() < deadline
      );
    };
    const action = parseBrowserAssistanceAction(operation);
    if (ownerId === undefined || !target || !action || !isCurrent()) {
      void reply(
        JSON.stringify({
          success: false,
          error: 'Browser assistance unavailable. Do not retry automatically.',
        })
      ).catch(() => undefined);
      return;
    }
    const expire = () =>
      emit(ownerId, {
        type: 'preview.act.expire',
        session_id: sessionId,
        payload: { request_id: id },
      });
    const identity = JSON.stringify([
      runtimeProfile(target.profile),
      target.storedSessionId,
      liveId,
    ]);
    if (
      !desktopPrompts.acceptPreview(id, {
        sessionId,
        ownerId,
        identity,
        operation: action,
        reply,
        isCurrent,
        expire,
      })
    )
      return;
    emit(ownerId, {
      type: 'preview.act.request',
      session_id: sessionId,
      payload: { request_id: id, ...action },
    });
  };
  const workerClarifications = new Map<string, { id: string; generation: number }>();
  const publishWorkerClarification = (sessionId: string, payload: Record<string, unknown>) => {
    if (
      typeof payload.prompt_id !== 'string' ||
      typeof payload.execution_generation !== 'number' ||
      !Number.isSafeInteger(payload.execution_generation) ||
      typeof payload.question !== 'string'
    )
      return;
    const id = payload.prompt_id;
    const generation = payload.execution_generation;
    workerClarifications.set(sessionId, { id, generation });
    for (const ownerId of owners.get(sessionId) ?? []) {
      emit(ownerId, {
        type: 'clarify.request',
        session_id: sessionId,
        payload: {
          request_id: `worker-clarify:${generation}:${id}`,
          question: payload.question,
          choices: payload.choices,
          multi_select: payload.multi_select === true,
        },
      });
    }
  };
  const clearWorkerClarification = (sessionId: string) => {
    const prompt = workerClarifications.get(sessionId);
    if (!prompt) return;
    workerClarifications.delete(sessionId);
    for (const ownerId of owners.get(sessionId) ?? []) {
      emit(ownerId, {
        type: 'host.prompt.withdrawn',
        session_id: sessionId,
        payload: { request_id: `worker-clarify:${prompt.generation}:${prompt.id}` },
      });
    }
  };
  supervisor.onServerRequest?.((request) => {
    if (request.method === 'oria.queue.context') {
      if (!onQueueContext) return false;
      void onQueueContext(request).catch(() => request.respond({ ok: false }));
      return true;
    }
    if (profileVaultMethods.has(request.method)) {
      if (!profileVaultHome || request.params.session_id) return false;
      const { profile = 'default', key, value, keys } = request.params;
      try {
        if (typeof profile !== 'string' || !profileSecretVault.isAvailable()) throw new Error();
        if (request.method === 'oria.vault.profile_secrets') {
          return request.respond({
            secrets: profileSecretVault.getProfileSecrets(profileVaultHome, profile),
          });
        }
        if (request.method === 'oria.vault.profile_migrate') {
          if (!Array.isArray(keys) || !keys.every((k) => typeof k === 'string')) throw new Error();
          const migrated = profileSecretVault.migrateFromEnvFile(
            profileVaultHome,
            profile,
            profileEnvPath(profileVaultHome, profile),
            keys
          );
          return request.respond({ migrated });
        }
        if (typeof key !== 'string') throw new Error();
        if (value === null)
          return request.respond({
            ok: true,
            found: profileSecretVault.deleteProfileSecret(profileVaultHome, profile, key),
          });
        if (typeof value !== 'string') throw new Error();
        profileSecretVault.setProfileSecret(profileVaultHome, profile, key, value);
        return request.respond({ ok: true });
      } catch {
        return request.respond({ error: 'Profile credential vault unavailable.' });
      }
    }
    const mapped = liveToPublicSessions.get(request.params.session_id);
    const boundSessionId = mapped?.size === 1 ? [...mapped][0] : undefined;
    const hasOwnedSession = Boolean(boundSessionId && owners.get(boundSessionId)?.size);
    if (request.method.startsWith('oria.vault.')) {
      try {
        if (!vault) return false;
        if (hasOwnedSession && boundSessionId) {
          if (
            request.params.profile !==
            (liveSessionTargets.get(boundSessionId)?.profile ?? 'default')
          )
            return false;
        }
        // When Electron restarts or reloads while a background/resumed gateway turn is
        // still running, liveToPublicSessions/owners may not be re-attached yet.
        // Redaction and stream-scrubbing never grant secrets and must remain available
        // so normal tools are not killed with `[REDACTED: vault unavailable]`.
        // For `oria.vault.execution` on an unbound session, grant ZERO secrets (`env: {}`)
        // while still capturing global execution redactors.
        const streamScopeId =
          hasOwnedSession && boundSessionId
            ? boundSessionId
            : `unbound:${request.params.session_id}`;
        switch (request.method) {
          case 'oria.vault.execution': {
            // Reattachment may have reached Python before session.resume has
            // returned to us. No grant is issued until ownership and generation
            // agree. The worker can wait for this read, never re-run the tool.
            if (request.params.resume_generation !== undefined) {
              if (!hasOwnedSession || !boundSessionId) return request.respond({ pending: true });
              const generation = executionGenerations.get(boundSessionId);
              if (generation === undefined) return request.respond({ pending: true });
              if (generation !== request.params.resume_generation) return false;
            }
            const env = hasOwnedSession && boundSessionId ? sessionSecrets(boundSessionId) : {};
            const executionId = vault.captureExecutionRedactors
              ? vaultOutputStreams.capture(streamScopeId, vault.captureExecutionRedactors())
              : undefined;
            return request.respond({ env, ...(executionId ? { executionId } : {}) });
          }
          case 'oria.vault.execution.release':
            vaultOutputStreams.release(streamScopeId, request.params.executionId);
            return request.respond({});
          case 'oria.vault.redact':
            return request.respond({ output: redactVaultOutput(request.params.output, vault) });
          case 'oria.vault.stream.open':
            if (!vault.createStreamRedactor) throw new Error('Output filtering unavailable.');
            return request.respond(
              vaultOutputStreams.open(
                streamScopeId,
                () => vault.createStreamRedactor!(),
                request.params.executionId
              )
            );
          case 'oria.vault.stream.push':
          case 'oria.vault.stream.close':
            return request.respond(
              vaultOutputStreams.read(
                streamScopeId,
                request.params,
                request.method.endsWith('.close')
              )
            );
          default:
            return false;
        }
      } catch {
        return request.respond({ error: 'Credential vault unavailable.' });
      }
    }
    if (!hasOwnedSession || !boundSessionId) return false;
    if (request.method === 'preview.act') {
      const { session_id, ...operation } = request.params;
      dispatchPreviewAction(boundSessionId, session_id, request.id, operation, async (text) => {
        if (!request.respond({ value: text }))
          throw new Error('Browser assistance connection closed.');
      });
      return true;
    }
    return desktopPrompts.accept(boundSessionId, request);
  });

  const dispatchLive = (event: OriaCoreGatewayEvent) => {
    if (event.type === 'skills.changed' && !event.session_id) {
      for (const { webContentsId } of windowRegistryService.getAll()) {
        emit(webContentsId, event);
      }
      return;
    }
    if (!event.session_id) return;
    if (event.type === 'message.complete')
      endDreamTurn(event.session_id, event.execution_generation);
    if (
      event.type === 'turn.complete' ||
      event.type === 'session.end' ||
      event.type === 'session.error'
    ) {
      clearToolStormTurn(event.session_id, event.execution_generation);
    }
    if (event.type === 'semantic_archive.progress') {
      const activeSemanticOperation = getActiveSemanticOperation();
      if (!activeSemanticOperation) return;
      const payload = object(event.payload);
      if (payload.operation_id !== activeSemanticOperation.operationId) return;
      emit(activeSemanticOperation.ownerId, {
        ...event,
        session_id: activeSemanticOperation.sessionId,
        payload: {
          operationId: payload.operation_id,
          status: payload.status,
          ...(typeof payload.error_kind === 'string' ? { errorKind: payload.error_kind } : {}),
        },
      });
      return;
    }
    const mappedPublicSessions = liveToPublicSessions.get(event.session_id);
    if (mappedPublicSessions && mappedPublicSessions.size !== 1) return;
    const publicSessionId = mappedPublicSessions ? [...mappedPublicSessions][0] : event.session_id;
    if ((publicToLiveSession.get(publicSessionId) ?? publicSessionId) !== event.session_id) return;
    // Delayed frames from a previous turn must not replace a resumed generation
    // or settle the newer turn in the renderer.
    const activeGeneration = executionGenerations.get(publicSessionId);
    if (
      activeGeneration !== undefined &&
      event.execution_generation !== undefined &&
      event.execution_generation < activeGeneration
    )
      return;
    if (event.type === 'message.complete')
      onMessageComplete?.(publicSessionId, object(event.payload), event.execution_generation);
    const toolWorkspace =
      event.type === 'tool.complete' ? sessionCwds.get(publicSessionId) : undefined;
    if (toolWorkspace && path.isAbsolute(toolWorkspace)) {
      let root = toolWorkspace;
      try {
        root = realpathSync(toolWorkspace);
      } catch {
        // Invalidate the stored key even when the completed tool removed the root.
      }
      gitPanelService['invalidateRootCaches'](root);
      if (root !== toolWorkspace) gitPanelService['invalidateRootCaches'](toolWorkspace);
    }
    const sessionOwners = owners.get(publicSessionId);
    if (!sessionOwners?.size) return;
    if (event.type === 'preview.act.request' || event.type === 'preview.act.expire') {
      const { request_id: id, ...operation } = object(event.payload);
      if (typeof id !== 'string' || !id || id.trim() !== id || id.length > 256) return;
      if (event.type === 'preview.act.expire') {
        if (!Object.keys(operation).length) desktopPrompts.cancelPreviews(publicSessionId, { id });
      } else {
        dispatchPreviewAction(publicSessionId, event.session_id, id, operation, async (text) => {
          await supervisor.request(desktopReadMethod.previewAct, { request_id: id, text });
        });
      }
      return;
    }
    if (event.type === 'tool.start' || event.type === 'tool.complete') {
      observeToolCall(event, event.session_id, publicSessionId);
    }
    const legacyVaultSupported =
      vault &&
      event.type === 'secret.request' &&
      mappedPublicSessions?.size === 1 &&
      legacyVaultPrompts.accept(
        publicSessionId,
        event.session_id,
        object(event.payload),
        sessionOwners
      );
    if (event.type === 'secret.expire')
      legacyVaultPrompts.withdraw(publicSessionId, object(event.payload).request_id);
    if (event.type === 'session.updated') {
      const payload = object(event.payload);
      if (payload.operation === 'model') {
        if (
          payload.status === 'confirmation_required' &&
          typeof payload.target_provider === 'string' &&
          payload.target_provider &&
          typeof payload.target_model === 'string' &&
          payload.target_model &&
          typeof payload.confirm === 'string' &&
          payload.confirm
        ) {
          modelConfirmations.set(publicSessionId, {
            provider: payload.target_provider,
            model: payload.target_model,
            token: payload.confirm,
          });
        } else if (payload.status !== 'deferred') modelConfirmations.delete(publicSessionId);
      }
    }
    if (event.type === 'message.start') {
      onMessageStart?.(publicSessionId, event.execution_generation);
      activeTurns.add(publicSessionId);
      if (event.execution_generation !== undefined) {
        executionGenerations.set(publicSessionId, event.execution_generation);
      }
      if (
        !dreamTurns.has(event.session_id) ||
        dreamTurns.get(event.session_id)?.generation !== event.execution_generation
      ) {
        const endIdle = beginDreamSensitiveTurn();
        const release = retainRpeRuntime();
        const end = () => {
          release();
          endIdle();
        };
        endDreamTurn(event.session_id);
        dreamTurns.set(event.session_id, { generation: event.execution_generation, end });
      }
    }
    if (event.type === 'clarify.request' && typeof object(event.payload).prompt_id === 'string') {
      publishWorkerClarification(publicSessionId, object(event.payload));
      return;
    }
    if (event.type === 'clarify.settled') {
      const payload = object(event.payload);
      const prompt = workerClarifications.get(publicSessionId);
      if (
        prompt &&
        prompt.id === payload.prompt_id &&
        prompt.generation === payload.execution_generation
      ) {
        clearWorkerClarification(publicSessionId);
      }
      return;
    }
    if (event.type === 'request.cancel') {
      const id = object(event.payload).id;
      if (typeof id === 'string') {
        desktopPrompts.cancelPreviews(publicSessionId, { id });
        desktopPrompts.withdraw(id, publicSessionId);
      }
      return;
    }
    if (
      event.type === 'turn.complete' ||
      event.type === 'session.end' ||
      event.type === 'session.error'
    ) {
      desktopPrompts.cancelPreviews(publicSessionId);
    }
    if (event.type === 'message.complete') {
      if (executionGenerations.get(publicSessionId) === event.execution_generation) {
        executionGenerations.delete(publicSessionId);
      }
      activeTurns.delete(publicSessionId);
      legacyVaultPrompts.clear(publicSessionId);
      desktopPrompts.clear(publicSessionId);
      clearWorkerClarification(publicSessionId);
    }
    if (event.type === 'tool.complete') {
      rememberToolCompleteForSession(publicSessionId, event.payload, toolWorkspace ?? null);
      for (const ownerId of sessionOwners) {
        onToolComplete?.(ownerId, publicSessionId, toolWorkspace, object(event.payload));
      }
    }
    const approvalPayload =
      event.type === 'approval.request'
        ? approvalEventPayload(event.payload, false)
        : event.type === 'approval.resolved'
          ? approvalEventPayload(event.payload, true)
          : undefined;
    if (
      (event.type === 'approval.request' || event.type === 'approval.resolved') &&
      !approvalPayload
    ) {
      if (
        event.type === 'approval.request' &&
        typeof object(event.payload).prompt_id === 'string'
      ) {
        for (const ownerId of sessionOwners) {
          emit(ownerId, {
            ...event,
            type: 'approval.snapshot.changed',
            session_id: publicSessionId,
          });
        }
      }
      return;
    }
    let queuePayload: OriaCoreTurnQueueSnapshot | undefined;
    if (event.type === 'session.queue.updated') {
      try {
        queuePayload = turnQueueSnapshot(event.payload);
      } catch {
        return;
      }
    }
    for (const ownerId of sessionOwners) {
      if (queuePayload) {
        const listed = [...(listedManagedOwners.get(ownerId)?.values() ?? [])]
          .map((scope) => scope.get(publicSessionId))
          .filter(
            (candidate): candidate is { profile: string | null; storedSessionId: string } =>
              candidate !== undefined
          );
        const [first, ...rest] = listed;
        if (
          first &&
          !rest.every(
            (candidate) =>
              runtimeProfile(candidate.profile) === runtimeProfile(first.profile) &&
              candidate.storedSessionId === first.storedSessionId
          )
        ) {
          continue;
        }
        const expectedOwner = {
          profile: first?.profile ?? sessionProfiles.get(publicSessionId) ?? null,
          storedSessionId:
            createdPublicToStoredSession.get(publicSessionId) ??
            first?.storedSessionId ??
            publicSessionId,
        };
        // Keep event ownership identical to list/mutation receipts. A public
        // null and the Gateway's 'default' refer to the same Profile.
        try {
          assertOriaCoreTurnQueueOwner(queuePayload, expectedOwner);
        } catch {
          continue;
        }
      }
      emit(ownerId, {
        ...event,
        session_id: publicSessionId,
        ...(vault && event.type === 'secret.request'
          ? { payload: { ...object(event.payload), vaultSupported: !!legacyVaultSupported } }
          : {}),
        ...(approvalPayload
          ? { payload: approvalPayload }
          : queuePayload
            ? { payload: queuePayload }
            : {}),
      });
    }
  };
  const replay = new OriaCoreSessionReplay(
    supervisor,
    (payload) => (vault ? redactVaultOutput(payload, vault) : payload),
    (id, event) => {
      const bound = liveToPublicSessions.get(publicToLiveSession.get(id) ?? id);
      if (bound?.size !== 1 || !bound.has(id)) return;
      for (const owner of owners.get(id) ?? []) emit(owner, event, undefined, true);
    },
    dispatchLive,
    recoverReplayGap
  );
  supervisor.onGatewayEvent((event) => {
    if (!event.session_id || event.type === 'semantic_archive.progress') return dispatchLive(event);
    const mapped = liveToPublicSessions.get(event.session_id);
    const boundId = mapped?.size === 1 ? mapped.values().next().value : undefined;
    if (replay.hold(event, boundId)) return;
    if (mapped && mapped.size !== 1) return;
    const id = boundId ?? event.session_id;
    if ((publicToLiveSession.get(id) ?? id) !== event.session_id) return;
    if (!owners.get(id)?.size) {
      // The workspace cache still needs invalidation after its last viewer leaves.
      if (event.type === 'tool.complete' && mapped) dispatchLive(event);
      return;
    }
    replay.dispatch(id, event);
  });
  supervisor.onStatus((status) => {
    if (status.state === 'ready') return;
    replay.disconnect(status.state === 'restarting' || status.state === 'starting');
    clearDreamTurns();
    executionGenerations.clear();
    vaultOutputStreams.clear();
    legacyVaultPrompts.clear();
    desktopPrompts.clear();
    for (const sessionId of workerClarifications.keys()) clearWorkerClarification(sessionId);
    invalidateProfileHandoff();
    if (status.state === 'crashed' || status.state === 'restarting') {
      // A viewer has lost its connection, not necessarily its running job.
      // Revoke all old capabilities below even when the job may still be live.
      const reconnecting = status.state === 'restarting';
      for (const sessionId of [...activeTurns]) {
        for (const ownerId of owners.get(sessionId) ?? []) {
          emit(
            ownerId,
            {
              type: 'host.runtime-exit',
              session_id: sessionId,
              payload: { status: reconnecting ? 'reconnecting' : 'interrupted' },
            },
            status.failure
          );
        }
      }
    }
    activeTurns.clear();
    owners.clear();
    publicToLiveSession.clear();
    liveToPublicSessions.clear();
    liveSessionTargets.clear();
  });

  return {
    replay,
    emit,
    endDreamTurn,
    clearDreamTurns,
    sessionSecrets,
    legacyVaultPrompts,
    vaultOutputStreams,
    desktopPrompts,
    workerClarifications,
    publishWorkerClarification,
    clearWorkerClarification,
  };
}
