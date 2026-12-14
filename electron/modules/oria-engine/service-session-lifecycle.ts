import { OriaCoreTransportClosedError } from './shutdown-error';
import { stat } from 'node:fs/promises';
import path from 'node:path';
import { oriaCoreSessionPreloadedSkills, publishOriaDesktopSkills } from './workbench-style';
import { durableSessionScopeKey } from './service-session-targets';
import type {
  OriaCoreSupervisorPort,
  OriaCoreProfileSessionIdentity,
  OriaCoreHostEvent,
  OriaCoreRuntimeService,
} from './service-types';
import type { OriaCoreRpcMethod, OriaCoreGatewayEvent } from './protocol';
import type { VaultOutputStreams } from './vault-output-streams';
import type { LegacyVaultPrompts } from './legacy-vault-prompts';
import type { OriaCoreDesktopPrompts } from './desktop-prompts';
import type { OriaCoreDurableSessionTarget } from './service-session-targets';
import type { OriaCorePublicSessionScope } from './service-parsers';
import type { OriaCoreSessionReplay } from './service-session-replay';
import {
  object,
  nullableString,
  workspaceKind,
  runtimeProfile,
  requiredString,
  publicSessionScope,
  createdSessionProfile,
} from './service-parsers';

export function createOriaCoreSessionLifecycle({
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
  getService,
  createdPublicToStoredSession,
  createdStoredToPublicSession,
  hasOwner,
  requireOwner,
  sessionPreviewRoots,
  releaseSessionOperations,
}: {
  supervisor: OriaCoreSupervisorPort;
  replay: OriaCoreSessionReplay;
  attachmentHome: string | undefined;
  requestVoid: (method: OriaCoreRpcMethod, params: Record<string, unknown>) => Promise<void>;
  closeLiveSession: (
    liveId: string,
    sessionId?: string,
    fallbackProfile?: string | null
  ) => Promise<unknown>;
  liveSessionTargets: Map<string, OriaCoreProfileSessionIdentity>;
  listedSessionTarget: (
    ownerId: number,
    sessionId: string
  ) => OriaCoreProfileSessionIdentity | null;
  sessionProfiles: Map<string, string | null>;
  sessionWorkspaceKinds: Map<string, 'project' | 'projectless'>;
  sessionProjectIds: Map<string, string | null>;
  liveSessionId: (sessionId: string) => string;
  flushPendingEvents: (sessionId?: string) => void;
  vaultOutputStreams: VaultOutputStreams;
  activeTurns: Set<string>;
  owners: ReadonlyMap<string, Set<number>>;
  emit: (
    ownerId: number,
    event: OriaCoreGatewayEvent,
    transportFailure?: OriaCoreHostEvent['transportFailure']
  ) => void;
  endDreamTurn: (liveId: string, generation?: number) => void;
  executionGenerations: Map<string, number>;
  legacyVaultPrompts: LegacyVaultPrompts;
  desktopPrompts: OriaCoreDesktopPrompts;
  clearWorkerClarification: (sessionId: string) => void;
  ownerGeneration: (ownerId: number) => number;
  unbindLiveSession: (publicSessionId: string, liveSessionId: string) => void;
  publicToLiveSession: Map<string, string>;
  bindLiveSession: (publicSessionId: string, liveSessionId: string) => void;
  addOwner: (sessionId: string, ownerId: number) => void;
  modelSessionFences: Map<
    string,
    { sessionId: string; revision: number; executionGeneration: number }
  >;
  sessionCwds: Map<string, string>;
  rememberPreviewRoots: (sessionId: string, cwd: string, output: unknown) => Promise<void>;
  publishWorkerClarification: (sessionId: string, payload: Record<string, unknown>) => void;
  requireOwnerGeneration: (ownerId: number, generation: number) => void;
  ownedDurableSessionTarget: (ownerId: number, sessionId: string) => OriaCoreDurableSessionTarget;
  getService: () => Pick<
    OriaCoreRuntimeService,
    'resolveProject' | 'activateSession' | 'closeSession'
  >;
  createdPublicToStoredSession: Map<string, string>;
  createdStoredToPublicSession: Map<string, string>;
  hasOwner: (sessionId: string, ownerId: number) => boolean;
  requireOwner: (ownerId: number, sessionId: string) => void;
  sessionPreviewRoots: Map<string, Array<{ root: string; canonicalRoot: string }>>;
  releaseSessionOperations: ReadonlyMap<string, Promise<void>>;
}) {
  const rejectMalformedCreateResponse = async (
    liveSessionId: string,
    message: string
  ): Promise<never> => {
    try {
      await closeLiveSession(liveSessionId);
    } catch (cause) {
      throw new Error(`${message}; Oria session cleanup failed`, { cause });
    }
    throw new Error(message);
  };

  const rejectMalformedBranchResponse = async (
    rollbackTarget: { session_id: string } | { stored_session_id: string; profile: string | null },
    message: string
  ): Promise<never> => {
    try {
      await requestVoid('session.branch.discard', rollbackTarget);
    } catch (cause) {
      throw new Error(`${message}; Oria branch cleanup failed`, { cause });
    }
    throw new Error(message);
  };

  const sessionResumeOperations = new Map<
    string,
    { promise: ReturnType<OriaCoreRuntimeService['activateSession']>; waiters: Map<number, number> }
  >();
  // A replacement connection must never join a request from the old one,
  // even if it lists the very same public and live session IDs.
  let connectionGeneration = 0;
  supervisor.onStatus((status) => {
    if (status.state === 'ready') return;
    connectionGeneration += 1;
    sessionResumeOperations.clear();
  });
  const performSessionResume = async (
    ownerId: number,
    sessionId: string,
    waiters: ReadonlyMap<number, number>,
    repairingGap: boolean,
    expectedProfile?: string | null
  ) => {
    const replacesLiveSession = liveSessionTargets.has(sessionId);
    const listedTarget =
      liveSessionTargets.get(sessionId) ?? listedSessionTarget(ownerId, sessionId);
    const profile =
      listedTarget?.profile ??
      sessionProfiles.get(sessionId) ??
      (expectedProfile !== undefined ? expectedProfile : null);
    if (
      expectedProfile !== undefined &&
      runtimeProfile(profile) !== runtimeProfile(expectedProfile)
    ) {
      throw new Error('Oria session profile does not match expected owner profile');
    }
    const storedSessionId =
      listedTarget?.storedSessionId ?? createdPublicToStoredSession.get(sessionId) ?? sessionId;
    const resumedTarget = { profile, storedSessionId };
    const pending = replay.begin(sessionId, resumedTarget);
    const assertCurrentTarget = () => {
      if (
        repairingGap &&
        (liveSessionTargets.get(sessionId) !== listedTarget || !owners.get(sessionId)?.size)
      ) {
        throw new Error('Oria session was released during event recovery');
      }
      for (const [id, generation] of waiters) {
        if (ownerGeneration(id) !== generation) continue;
        const target = listedSessionTarget(id, sessionId);
        if (
          target &&
          (runtimeProfile(target.profile) !== runtimeProfile(profile) ||
            target.storedSessionId !== storedSessionId)
        ) {
          throw new Error('Oria session owner changed while reading replay');
        }
      }
    };
    if (pending) {
      await replay.read(pending);
      if (sessionResumeOperations.get(sessionId)?.waiters !== waiters)
        throw new OriaCoreTransportClosedError('Oria connection changed while reading replay');
      if (
        ![...waiters].some(([id, generation]) => ownerGeneration(id) === generation) &&
        !owners.get(sessionId)?.size
      )
        throw new Error('Oria session replay owner was released');
      assertCurrentTarget();
    }
    await publishOriaDesktopSkills(profile, attachmentHome).catch(() => undefined);
    const response = object(
      await supervisor.request('session.resume', {
        session_id: storedSessionId,
        omit_messages: true,
        source: 'desktop',
        ...(profile ? { profile } : {}),
      })
    );
    if (sessionResumeOperations.get(sessionId)?.waiters !== waiters) {
      throw new OriaCoreTransportClosedError('Oria connection changed while resuming');
    }
    if (typeof response.session_id !== 'string') {
      throw new Error('Oria returned no live session_id while resuming');
    }
    const rejectMalformedResumeResponse = async (
      cause: unknown,
      releasedOwner = false
    ): Promise<never> => {
      const error = cause instanceof Error ? cause : new Error(String(cause));
      try {
        await (releasedOwner
          ? closeLiveSession(response.session_id as string, sessionId, profile)
          : closeLiveSession(response.session_id as string));
      } catch (cleanupCause) {
        throw new Error(`${error.message}; Oria session cleanup failed`, {
          cause: cleanupCause,
        });
      }
      throw error;
    };
    if (pending) {
      assertCurrentTarget();
      const returnedProfile = createdSessionProfile(response, profile ?? undefined);
      if (
        runtimeProfile(returnedProfile) !== runtimeProfile(profile) ||
        (response.stored_session_id !== undefined && response.stored_session_id !== storedSessionId)
      ) {
        throw new Error('Oria returned a different durable owner while resuming');
      }
    }
    const durableScopeKey = durableSessionScopeKey(profile, storedSessionId);
    let resumedScope: OriaCorePublicSessionScope;
    try {
      resumedScope = publicSessionScope(response, 'session resume response');
    } catch (cause) {
      return rejectMalformedResumeResponse(cause);
    }
    const expectedKind =
      sessionWorkspaceKinds.get(sessionId) ??
      sessionWorkspaceKinds.get(durableScopeKey) ??
      sessionWorkspaceKinds.get(storedSessionId);
    const expectedProjectId =
      sessionProjectIds.get(sessionId) ??
      sessionProjectIds.get(durableScopeKey) ??
      sessionProjectIds.get(storedSessionId);
    if (expectedKind && resumedScope.workspaceKind !== expectedKind) {
      return rejectMalformedResumeResponse(
        new Error('Oria returned a mismatched workspace_kind while resuming')
      );
    }
    if (
      expectedKind === 'project' &&
      expectedProjectId !== undefined &&
      resumedScope.projectId !== expectedProjectId
    ) {
      return rejectMalformedResumeResponse(
        new Error('Oria returned a mismatched project identity while resuming')
      );
    }
    const previousLiveId = liveSessionId(sessionId);
    if (replacesLiveSession) {
      flushPendingEvents(sessionId);
      if (!repairingGap) vaultOutputStreams.clear(sessionId);
      if (activeTurns.has(sessionId) && !repairingGap) {
        for (const currentOwnerId of owners.get(sessionId) ?? []) {
          emit(currentOwnerId, {
            type: 'host.runtime-exit',
            session_id: sessionId,
            payload: { status: 'interrupted' },
          });
        }
      }
      activeTurns.delete(sessionId);
      endDreamTurn(previousLiveId);
      executionGenerations.delete(sessionId);
      legacyVaultPrompts.clear(sessionId);
      desktopPrompts.clear(sessionId);
      clearWorkerClarification(sessionId);
    }
    const validWaiters = [...waiters].filter(
      ([waiterId, generation]) =>
        ownerGeneration(waiterId) === generation &&
        (!repairingGap || waiterId !== ownerId || hasOwner(sessionId, waiterId))
    );
    if (!validWaiters.length && !owners.get(sessionId)?.size) {
      return rejectMalformedResumeResponse(
        new Error('Oria session resume authority was invalidated after owner release'),
        true
      );
    }
    if (previousLiveId !== response.session_id) unbindLiveSession(sessionId, previousLiveId);
    publicToLiveSession.set(sessionId, response.session_id);
    bindLiveSession(sessionId, response.session_id);
    for (const [waiterId] of validWaiters) addOwner(sessionId, waiterId);
    liveSessionTargets.set(sessionId, resumedTarget);
    // A resumed turn may never send another start. Restore Stop's generation
    // before any await so a later completion can clear it permanently.
    const hasRunSnapshot = typeof response.running === 'boolean';
    if (hasRunSnapshot) {
      if (response.running) activeTurns.add(sessionId);
      else activeTurns.delete(sessionId);
      if (
        response.running &&
        Number.isSafeInteger(response.execution_generation) &&
        Number(response.execution_generation) > 0
      ) {
        executionGenerations.set(sessionId, Number(response.execution_generation));
      } else {
        executionGenerations.delete(sessionId);
      }
    }
    modelSessionFences.delete(sessionId);
    if (
      Number.isSafeInteger(response.revision) &&
      Number(response.revision) >= 0 &&
      Number.isSafeInteger(response.execution_generation) &&
      Number(response.execution_generation) >= 0
    ) {
      modelSessionFences.set(sessionId, {
        sessionId: response.session_id,
        revision: Number(response.revision),
        executionGeneration: Number(response.execution_generation),
      });
    }
    sessionProfiles.set(sessionId, profile);
    const info = object(response.info);
    const resumedCwd = nullableString(info.cwd) ?? resumedScope.cwd;
    if (resumedCwd) sessionCwds.set(sessionId, resumedCwd);
    else {
      sessionCwds.delete(sessionId);
      sessionPreviewRoots.delete(sessionId);
    }
    if (resumedScope.workspaceKind === 'projectless' && resumedCwd) {
      await rememberPreviewRoots(sessionId, resumedCwd, info.projectless_output_directory);
    }
    if (liveSessionTargets.get(sessionId) !== resumedTarget) {
      throw new Error('Oria session changed while resuming');
    }
    sessionWorkspaceKinds.set(sessionId, resumedScope.workspaceKind);
    sessionWorkspaceKinds.set(durableScopeKey, resumedScope.workspaceKind);
    sessionProjectIds.set(sessionId, resumedScope.projectId);
    sessionProjectIds.set(durableScopeKey, resumedScope.projectId);
    if (Array.isArray(response.prompts)) {
      for (const entry of response.prompts) {
        const prompt = object(entry);
        if (
          pending &&
          (!response.running || prompt.execution_generation !== response.execution_generation)
        )
          continue;
        if (prompt.kind === 'clarify') publishWorkerClarification(sessionId, prompt);
      }
    }
    supervisor.replayServerRequests?.(response.session_id, response.open_requests);
    if (repairingGap) {
      for (const id of owners.get(sessionId) ?? []) {
        emit(id, {
          type: 'session.replay_gap',
          session_id: sessionId,
          payload: { running: activeTurns.has(sessionId) },
        });
      }
    }
    if (pending) replay.attach(sessionId, resumedTarget, response, pending);
    if (hasRunSnapshot) return { running: activeTurns.has(sessionId) };
  };
  const resumeSession = async (
    ownerId: number,
    sessionId: string,
    generation = ownerGeneration(ownerId),
    repairingGap = false,
    expectedProfile?: string | null
  ) => {
    requireOwnerGeneration(ownerId, generation);
    const connection = connectionGeneration;
    let operation = sessionResumeOperations.get(sessionId);
    if (operation) {
      operation.waiters.set(ownerId, generation);
    } else {
      const waiters = new Map([[ownerId, generation]]);
      operation = {
        promise: performSessionResume(ownerId, sessionId, waiters, repairingGap, expectedProfile),
        waiters,
      };
      sessionResumeOperations.set(sessionId, operation);
    }
    try {
      const snapshot = await operation.promise;
      if (connection !== connectionGeneration) {
        throw new OriaCoreTransportClosedError('Oria connection changed while resuming');
      }
      // Gap recovery belongs to the bound session. A surviving viewer may
      // already have received the verified snapshot after the initiator left.
      // Never re-add that initiator or report a second, spurious gap.
      if (repairingGap) return snapshot;
      requireOwnerGeneration(ownerId, generation);
      addOwner(sessionId, ownerId);
      return snapshot;
    } finally {
      if (sessionResumeOperations.get(sessionId) === operation) {
        sessionResumeOperations.delete(sessionId);
        replay.cancel(sessionId);
      }
    }
  };

  const methods: Pick<
    OriaCoreRuntimeService,
    | 'reassignSessionWorkspace'
    | 'createSession'
    | 'branchSession'
    | 'createManagedSession'
    | 'activateSession'
  > = {
    async reassignSessionWorkspace(ownerId, input) {
      const target = ownedDurableSessionTarget(ownerId, input.sessionId);
      const durableScopeKey = durableSessionScopeKey(target.profile, target.storedSessionId);
      if (activeTurns.has(input.sessionId) || activeTurns.has(target.ownershipSessionId)) {
        throw new Error(`Oria session ${input.sessionId} is busy`);
      }

      const projectTarget = input.target.workspaceKind === 'project' ? input.target : null;
      const resolved = projectTarget
        ? await getService().resolveProject(ownerId, projectTarget.project)
        : null;
      if (resolved && projectTarget) {
        if (resolved.profile !== target.profile) {
          throw new Error('Oria project and session belong to different Profiles');
        }
        if (
          resolved.projectId !== projectTarget.project.id ||
          resolved.isAuto !== projectTarget.project.isAuto
        ) {
          throw new Error('Oria returned a mismatched project identity');
        }
      }

      const response = object(
        await supervisor.request('session.workspace.move', {
          session_key: target.storedSessionId,
          workspace_kind: input.target.workspaceKind,
          ...(resolved
            ? {
                project_id: resolved.projectId,
                project_is_auto: resolved.isAuto,
                cwd: resolved.root,
              }
            : {}),
          ...(target.profile ? { profile: target.profile } : {}),
        })
      );
      const returnedWorkspaceKind = workspaceKind(response.workspace_kind);
      const returnedProjectId = nullableString(response.project_id);
      const returnedCwd = requiredString(response.cwd, 'session.workspace.move.cwd');
      if (
        returnedWorkspaceKind !== input.target.workspaceKind ||
        returnedProjectId !== (resolved?.projectId ?? null) ||
        !path.isAbsolute(returnedCwd) ||
        !(await stat(returnedCwd)).isDirectory() ||
        (resolved !== null && returnedCwd !== resolved.root)
      ) {
        throw new Error('Oria returned a mismatched workspace move acknowledgement');
      }

      sessionWorkspaceKinds.set(input.sessionId, returnedWorkspaceKind);
      sessionWorkspaceKinds.set(target.ownershipSessionId, returnedWorkspaceKind);
      sessionWorkspaceKinds.set(durableScopeKey, returnedWorkspaceKind);
      sessionProjectIds.set(input.sessionId, returnedProjectId);
      sessionProjectIds.set(target.ownershipSessionId, returnedProjectId);
      sessionProjectIds.set(durableScopeKey, returnedProjectId);
      sessionCwds.set(input.sessionId, returnedCwd);
      sessionCwds.set(target.ownershipSessionId, returnedCwd);
      // Capture both aliases before the first await so a late validation
      // cannot start a second grant against a replacement binding.
      await Promise.all(
        [...new Set([input.sessionId, target.ownershipSessionId])].map((id) =>
          rememberPreviewRoots(id, returnedCwd, response.projectless_output_directory)
        )
      );

      const resultBase = {
        sessionId: input.sessionId,
        storedSessionId: target.storedSessionId,
        cwd: returnedCwd,
        profile: target.profile,
      };
      return returnedWorkspaceKind === 'project'
        ? { ...resultBase, workspaceKind: 'project', projectId: returnedProjectId! }
        : { ...resultBase, workspaceKind: 'projectless', projectId: null };
    },
    async createSession(ownerId, input) {
      if (
        input.workspaceKind === 'project' &&
        (!path.isAbsolute(input.cwd) || !(await stat(input.cwd)).isDirectory())
      ) {
        throw new Error('Oria session cwd must be an existing absolute directory');
      }
      if (input.title === 'Bot Chat') {
        // Mark this profile as Bot Mode managed so Oria Core enables message_agent.
        await supervisor
          .request('profiles.configure', {
            name: 'default',
            ui_meta: { 'oria-core-bots': { managed: true } },
          })
          .catch(() => undefined);
      }
      const skills = await oriaCoreSessionPreloadedSkills(input, attachmentHome);
      const response = object(
        await supervisor.request('session.create', {
          source: 'desktop',
          workspace_kind: input.workspaceKind,
          ...(input.workspaceKind === 'project'
            ? { cwd: input.cwd, project_id: input.projectId }
            : {}),
          ...(input.title ? { title: input.title } : {}),
          ...(input.profile ? { profile: input.profile } : {}),
          ...(input.model ? { model: input.model } : {}),
          ...(input.provider ? { provider: input.provider } : {}),
          ...(input.reasoningEffort ? { reasoning_effort: input.reasoningEffort } : {}),
          ...(input.fast !== undefined ? { fast: input.fast } : {}),
          ...(skills.length ? { skills } : {}),
        })
      );
      const sessionId = nullableString(response.session_id);
      if (!sessionId) throw new Error('Oria returned no session_id');
      const storedSessionId = nullableString(response.stored_session_id);
      if (!storedSessionId) {
        return rejectMalformedCreateResponse(sessionId, 'Oria returned no stored_session_id');
      }
      const returnedKind = workspaceKind(response.workspace_kind);
      if (!returnedKind) {
        return rejectMalformedCreateResponse(
          sessionId,
          'Oria desktop session scope is missing; the backend is out of date and requires repair'
        );
      }
      if (returnedKind !== input.workspaceKind) {
        return rejectMalformedCreateResponse(
          sessionId,
          'Oria returned a mismatched workspace_kind'
        );
      }
      const returnedProjectId = nullableString(response.project_id);
      const publicCwd = nullableString(response.cwd);
      if (input.workspaceKind === 'project' && returnedProjectId !== input.projectId) {
        return rejectMalformedCreateResponse(
          sessionId,
          'Oria returned a mismatched project identity'
        );
      }
      if (input.workspaceKind === 'project' && publicCwd !== input.cwd) {
        return rejectMalformedCreateResponse(
          sessionId,
          'Oria returned an invalid public project cwd'
        );
      }
      if (input.workspaceKind === 'projectless' && returnedProjectId !== null) {
        return rejectMalformedCreateResponse(
          sessionId,
          'Oria exposed a project identity for a projectless workspace'
        );
      }
      if (input.workspaceKind === 'projectless' && publicCwd !== null) {
        return rejectMalformedCreateResponse(sessionId, 'Oria exposed a projectless public cwd');
      }
      const effectiveCwd =
        input.workspaceKind === 'project' ? input.cwd : nullableString(object(response.info).cwd);
      if (!effectiveCwd) {
        return rejectMalformedCreateResponse(sessionId, 'Oria returned no effective session cwd');
      }
      const profile = createdSessionProfile(response, input.profile);
      addOwner(sessionId, ownerId);
      bindLiveSession(sessionId, sessionId);
      sessionCwds.set(sessionId, effectiveCwd);
      const createdTarget = { profile, storedSessionId };
      liveSessionTargets.set(sessionId, createdTarget);
      if (input.workspaceKind === 'projectless') {
        await rememberPreviewRoots(
          sessionId,
          effectiveCwd,
          object(response.info).projectless_output_directory
        );
        if (liveSessionTargets.get(sessionId) !== createdTarget || !hasOwner(sessionId, ownerId)) {
          throw new Error('Oria session changed while creating');
        }
      }
      sessionWorkspaceKinds.set(sessionId, input.workspaceKind);
      sessionProjectIds.set(sessionId, input.workspaceKind === 'project' ? input.projectId : null);
      createdPublicToStoredSession.set(sessionId, storedSessionId);
      createdStoredToPublicSession.set(storedSessionId, sessionId);
      replay.attach(sessionId, createdTarget, response);
      sessionWorkspaceKinds.set(storedSessionId, input.workspaceKind);
      sessionProjectIds.set(
        storedSessionId,
        input.workspaceKind === 'project' ? input.projectId : null
      );
      sessionProfiles.set(sessionId, profile);
      return {
        sessionId,
        storedSessionId,
        ...(input.workspaceKind === 'project'
          ? {
              workspaceKind: 'project' as const,
              projectId: input.projectId,
              cwd: input.cwd,
            }
          : { workspaceKind: 'projectless' as const, projectId: null, cwd: null }),
        profile,
      };
    },
    async branchSession(ownerId, parentSessionId, anchorRowId) {
      if (!hasOwner(parentSessionId, ownerId)) {
        if (!listedSessionTarget(ownerId, parentSessionId)) requireOwner(ownerId, parentSessionId);
        await getService().activateSession(ownerId, parentSessionId);
      }
      requireOwner(ownerId, parentSessionId);
      const parentKind = sessionWorkspaceKinds.get(parentSessionId);
      const parentProjectId = sessionProjectIds.get(parentSessionId);
      const parentProfile = sessionProfiles.get(parentSessionId) ?? null;
      const parentEffectiveCwd = sessionCwds.get(parentSessionId);
      if (!parentKind || parentProjectId === undefined) {
        throw new Error(`Oria session ${parentSessionId} has no authoritative workspace scope`);
      }
      if (!parentEffectiveCwd) {
        throw new Error(`Oria session ${parentSessionId} has no authoritative effective cwd`);
      }
      const response = object(
        await supervisor.request('session.branch', {
          session_id: liveSessionId(parentSessionId),
          ...(anchorRowId === undefined ? {} : { anchor_row_id: anchorRowId }),
        })
      );
      const sessionId = nullableString(response.session_id);
      const storedSessionId = nullableString(response.stored_session_id);
      if (!sessionId) {
        if (storedSessionId) {
          return rejectMalformedBranchResponse(
            { stored_session_id: storedSessionId, profile: parentProfile },
            'Oria returned no session_id'
          );
        }
        throw new Error('Oria returned no session_id');
      }
      const rollbackTarget = { session_id: sessionId };
      if (!storedSessionId) {
        return rejectMalformedBranchResponse(rollbackTarget, 'Oria returned no stored_session_id');
      }
      let returnedScope: OriaCorePublicSessionScope;
      try {
        returnedScope = publicSessionScope(response, 'branch response');
      } catch (cause) {
        return rejectMalformedBranchResponse(
          rollbackTarget,
          cause instanceof Error ? cause.message : String(cause)
        );
      }
      if (returnedScope.workspaceKind !== parentKind) {
        return rejectMalformedBranchResponse(
          rollbackTarget,
          'Oria returned a mismatched workspace_kind for the branch'
        );
      }
      if (returnedScope.projectId !== parentProjectId) {
        return rejectMalformedBranchResponse(
          rollbackTarget,
          'Oria returned a mismatched project identity for the branch'
        );
      }
      const profile = parentProfile;
      if (runtimeProfile(createdSessionProfile(response)) !== runtimeProfile(profile)) {
        return rejectMalformedBranchResponse(
          rollbackTarget,
          'Oria returned a mismatched Profile identity for the branch'
        );
      }
      const effectiveCwd =
        returnedScope.workspaceKind === 'project'
          ? returnedScope.cwd
          : nullableString(object(response.info).cwd);
      if (!effectiveCwd) {
        return rejectMalformedBranchResponse(
          rollbackTarget,
          'Oria returned no effective session cwd'
        );
      }
      if (effectiveCwd !== parentEffectiveCwd) {
        return rejectMalformedBranchResponse(
          rollbackTarget,
          'Oria returned a mismatched effective cwd for the branch'
        );
      }
      addOwner(sessionId, ownerId);
      bindLiveSession(sessionId, sessionId);
      sessionCwds.set(sessionId, effectiveCwd);
      if (returnedScope.workspaceKind === 'projectless') {
        sessionPreviewRoots.set(sessionId, [...(sessionPreviewRoots.get(parentSessionId) ?? [])]);
      }
      sessionWorkspaceKinds.set(sessionId, returnedScope.workspaceKind);
      sessionProjectIds.set(sessionId, returnedScope.projectId);
      createdPublicToStoredSession.set(sessionId, storedSessionId);
      createdStoredToPublicSession.set(storedSessionId, sessionId);
      liveSessionTargets.set(sessionId, { profile, storedSessionId });
      replay.attach(sessionId, { profile, storedSessionId }, response);
      sessionWorkspaceKinds.set(storedSessionId, returnedScope.workspaceKind);
      sessionProjectIds.set(storedSessionId, returnedScope.projectId);
      sessionProfiles.set(sessionId, profile);
      return { sessionId, storedSessionId, ...returnedScope, profile };
    },
    async createManagedSession(ownerId, input) {
      if (!path.isAbsolute(input.cwd) || !(await stat(input.cwd)).isDirectory()) {
        throw new Error('Oria session cwd must be an existing absolute directory');
      }
      const authorization = await supervisor.authorizeManagedWorktree({
        cwd: input.cwd,
        gitCommonDir: input.gitCommonDir,
        profile: input.profile ?? null,
        projectId: input.projectId,
      });
      if (input.title === 'Bot Chat') {
        // Mark this profile as Bot Mode managed so Oria Core enables message_agent.
        await supervisor
          .request('profiles.configure', {
            name: 'default',
            ui_meta: { 'oria-core-bots': { managed: true } },
          })
          .catch(() => undefined);
      }
      const skills = await oriaCoreSessionPreloadedSkills(input, attachmentHome);
      const response = object(
        await supervisor.request('session.create', {
          cwd: input.cwd,
          source: 'desktop',
          workspace_kind: 'project',
          project_id: input.projectId,
          managed_worktree_authorization: authorization,
          ...(input.title ? { title: input.title } : {}),
          ...(input.profile ? { profile: input.profile } : {}),
          ...(input.model ? { model: input.model } : {}),
          ...(input.provider ? { provider: input.provider } : {}),
          ...(input.reasoningEffort ? { reasoning_effort: input.reasoningEffort } : {}),
          ...(input.fast !== undefined ? { fast: input.fast } : {}),
          ...(skills.length ? { skills } : {}),
        })
      );
      const sessionId = nullableString(response.session_id);
      if (!sessionId) throw new Error('Oria returned no session_id');
      const storedSessionId = nullableString(response.stored_session_id);
      if (!storedSessionId) {
        return rejectMalformedCreateResponse(sessionId, 'Oria returned no stored_session_id');
      }
      const returnedKind = workspaceKind(response.workspace_kind);
      if (!returnedKind) {
        return rejectMalformedCreateResponse(
          sessionId,
          'Oria desktop session scope is missing; the backend is out of date and requires repair'
        );
      }
      if (returnedKind !== 'project') {
        return rejectMalformedCreateResponse(
          sessionId,
          'Oria returned a mismatched workspace_kind'
        );
      }
      if (nullableString(response.project_id) !== input.projectId) {
        return rejectMalformedCreateResponse(
          sessionId,
          'Oria returned a mismatched project identity'
        );
      }
      const publicCwd = nullableString(response.cwd);
      if (publicCwd !== input.cwd) {
        return rejectMalformedCreateResponse(
          sessionId,
          'Oria returned an invalid public project cwd'
        );
      }
      const profile = createdSessionProfile(response, input.profile);
      addOwner(sessionId, ownerId);
      bindLiveSession(sessionId, sessionId);
      sessionCwds.set(sessionId, input.cwd);
      sessionWorkspaceKinds.set(sessionId, 'project');
      sessionProjectIds.set(sessionId, input.projectId);
      createdPublicToStoredSession.set(sessionId, storedSessionId);
      createdStoredToPublicSession.set(storedSessionId, sessionId);
      liveSessionTargets.set(sessionId, {
        profile,
        storedSessionId,
      });
      replay.attach(sessionId, { profile, storedSessionId }, response);
      sessionWorkspaceKinds.set(storedSessionId, 'project');
      sessionProjectIds.set(storedSessionId, input.projectId);
      sessionProfiles.set(sessionId, profile);
      return {
        publicSessionId: sessionId,
        storedSessionId,
      };
    },

    async activateSession(ownerId, sessionId, options) {
      const expectedProfile = options?.expectedProfile;
      const expectedCwd = options?.expectedCwd?.trim() || null;
      const assertExpectedCwd = (publicId: string): boolean => {
        if (!expectedCwd) return true;
        const boundCwd = sessionCwds.get(publicId);
        return !boundCwd || boundCwd === expectedCwd;
      };
      const generation = ownerGeneration(ownerId);
      const ownedPublicSessionId = createdStoredToPublicSession.get(sessionId) ?? sessionId;
      const release = releaseSessionOperations.get(ownedPublicSessionId);
      if (!owners.get(ownedPublicSessionId)?.size && release) await release;
      requireOwnerGeneration(ownerId, generation);
      if (sessionResumeOperations.has(ownedPublicSessionId)) {
        const result = await resumeSession(
          ownerId,
          ownedPublicSessionId,
          generation,
          false,
          expectedProfile
        );
        if (!assertExpectedCwd(ownedPublicSessionId)) {
          await getService()
            .closeSession(ownerId, ownedPublicSessionId)
            .catch(() => undefined);
          throw new Error('Oria session workspace does not match expected task cwd');
        }
        return result;
      }
      if (owners.get(ownedPublicSessionId)?.size) {
        const connection = connectionGeneration;
        const liveTarget = liveSessionTargets.get(ownedPublicSessionId);
        const selected = listedSessionTarget(ownerId, sessionId);
        if (
          liveTarget &&
          expectedProfile !== undefined &&
          runtimeProfile(liveTarget.profile) !== runtimeProfile(expectedProfile)
        ) {
          throw new Error('Oria session profile does not match expected owner profile');
        }
        if (!assertExpectedCwd(ownedPublicSessionId)) {
          throw new Error('Oria session workspace does not match expected task cwd');
        }
        if (
          liveTarget &&
          selected &&
          (runtimeProfile(liveTarget.profile) !== runtimeProfile(selected.profile) ||
            liveTarget.storedSessionId !== selected.storedSessionId)
        ) {
          throw new Error('Oria session does not match the listed owner');
        }
        await requestVoid('session.activate', {
          session_id: liveSessionId(ownedPublicSessionId),
          ...(liveTarget?.profile ? { profile: liveTarget.profile } : {}),
        });
        requireOwnerGeneration(ownerId, generation);
        if (
          connection !== connectionGeneration ||
          liveSessionTargets.get(ownedPublicSessionId) !== liveTarget ||
          !owners.get(ownedPublicSessionId)?.size
        ) {
          throw new Error('Oria session changed while activating');
        }
        if (!assertExpectedCwd(ownedPublicSessionId)) {
          throw new Error('Oria session workspace does not match expected task cwd');
        }
        addOwner(ownedPublicSessionId, ownerId);
        return;
      }
      const resumed = await resumeSession(ownerId, sessionId, generation, false, expectedProfile);
      const resolvedId = createdStoredToPublicSession.get(sessionId) ?? sessionId;
      if (!assertExpectedCwd(resolvedId)) {
        await getService()
          .closeSession(ownerId, resolvedId)
          .catch(() => undefined);
        throw new Error('Oria session workspace does not match expected task cwd');
      }
      return resumed;
    },
  };
  return {
    methods,
    resumeSession,
    recoverReplayGap(sessionId: string) {
      const ownerId = owners.get(sessionId)?.values().next().value;
      if (ownerId === undefined) return;
      const connection = connectionGeneration;
      const generation = ownerGeneration(ownerId);
      const current = sessionResumeOperations.get(sessionId);
      const repair = () => {
        if (
          connection !== connectionGeneration ||
          generation !== ownerGeneration(ownerId) ||
          !hasOwner(sessionId, ownerId)
        )
          return;
        void resumeSession(ownerId, sessionId, generation, true).catch(() => {
          if (connection !== connectionGeneration) return;
          for (const id of owners.get(sessionId) ?? []) {
            emit(id, { type: 'session.replay_gap', session_id: sessionId, payload: {} });
          }
        });
      };
      if (current) void current.promise.then(repair, () => undefined);
      else repair();
    },
    hasPendingSessionResume: (sessionId: string) => sessionResumeOperations.has(sessionId),
  };
}
