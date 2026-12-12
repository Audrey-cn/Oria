import { serializeOriaCoreProfileHandoffAttachments as serializeProfileHandoffAttachments } from './service-handoff-attachments';
import type {
  OriaCoreSupervisorPort,
  OriaCoreProfileSessionIdentity,
  OriaCoreProfileHandoffReconcileResult,
  OriaCoreRuntimeService,
} from './service-types';
import {
  durableSessionScopeKey,
  type OriaCoreDurableSessionTarget,
} from './service-session-targets';
import type { OriaCoreUpstreamProfileSummary } from './profile-adapter';
import type { OriaCoreRpcMethod } from './protocol';
import type { OriaCorePublicSessionScope } from './service-parsers';
import {
  object,
  nullableString,
  profileName,
  publicProfile,
  publicSessionScope,
  profileHandoffTombstone,
  profileHandoffCatalog,
  profileHandoffReconcileResult,
  profileHandoffPreview,
} from './service-parsers';

export function createOriaCoreProfileHandoff({
  supervisor,
  ownerGeneration,
  requireOwnerGeneration,
  ownedDurableSessionTarget,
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
}: {
  supervisor: OriaCoreSupervisorPort;
  ownerGeneration: (ownerId: number) => number;
  requireOwnerGeneration: (ownerId: number, generation: number) => void;
  ownedDurableSessionTarget: (ownerId: number, sessionId: string) => OriaCoreDurableSessionTarget;
  parseProfileListResponse: (value: unknown) => OriaCoreUpstreamProfileSummary[];
  liveSessionTargets: Map<string, OriaCoreProfileSessionIdentity>;
  sessionWorkspaceKinds: Map<string, 'project' | 'projectless'>;
  sessionProjectIds: Map<string, string | null>;
  publicToLiveSession: Map<string, string>;
  unbindLiveSession: (publicSessionId: string, liveSessionId: string) => void;
  bindLiveSession: (publicSessionId: string, liveSessionId: string) => void;
  createdPublicToStoredSession: Map<string, string>;
  sessionProfiles: Map<string, string | null>;
  sessionCwds: Map<string, string>;
  rememberPreviewRoots: (sessionId: string, cwd: string, output: unknown) => Promise<void>;
  addOwner: (sessionId: string, ownerId: number) => void;
}) {
  const profileHandoffPreviewOwners = new Map<string, number>();

  const profileHandoffTargetPublicSessions = new Map<string, string>();
  const profileHandoffPublicTargets = new Map<string, string>();

  let profileHandoffAuthorityOwnerId: number | null = null;
  let profileHandoffReconciled = false;
  let profileHandoffReconciliation: Promise<OriaCoreProfileHandoffReconcileResult> | null = null;
  let profileHandoffRuntimeGeneration = 0;

  const claimProfileHandoffAuthority = (ownerId: number) => {
    if (profileHandoffAuthorityOwnerId !== null && profileHandoffAuthorityOwnerId !== ownerId) {
      throw new Error(
        `Renderer ${ownerId} cannot access Profile handoff authority owned by renderer ${profileHandoffAuthorityOwnerId}`
      );
    }
    profileHandoffAuthorityOwnerId = ownerId;
  };
  const requireProfileHandoffPreviewOwner = (ownerId: number, previewToken: string) => {
    if (profileHandoffPreviewOwners.get(previewToken) !== ownerId) {
      throw new Error(`Renderer ${ownerId} does not own Profile handoff preview ${previewToken}`);
    }
  };

  type ProfileHandoffRpcMethod =
    | 'session.handoff.prepare'
    | 'session.handoff.cancel'
    | 'session.handoff.commit'
    | 'session.handoff.rollback'
    | 'session.handoff.list'
    | 'session.handoff.reconcile'
    | 'session.handoff.workflow.rename'
    | 'session.handoff.workflow.archive'
    | 'session.handoff.tombstone';
  const requestProfileHandoff = <T>(
    method: ProfileHandoffRpcMethod,
    params: Record<string, unknown>
  ) => supervisor.request<T>(method as OriaCoreRpcMethod, params);

  const rejectMalformedProfileHandoffResponse = async (
    previewToken: string,
    message: string
  ): Promise<never> => {
    try {
      await requestProfileHandoff('session.handoff.rollback', {
        preview_token: previewToken,
      });
    } catch (cause) {
      throw new Error(`${message}; Oria Profile handoff rollback failed`, { cause });
    }
    throw new Error(message);
  };

  const publicProfileHandoffSessionId = (
    profile: string | null,
    storedSessionId: string,
    liveId: string
  ) => {
    const targetKey = durableSessionScopeKey(profile, storedSessionId);
    const existing = profileHandoffTargetPublicSessions.get(targetKey);
    if (existing) return existing;
    const prefix = `oria-core-profile:${encodeURIComponent(profile ?? 'launch')}:`;
    let candidate = profile ? `${prefix}${encodeURIComponent(liveId)}` : liveId;
    const candidateTarget = () =>
      profileHandoffPublicTargets.get(candidate) ??
      (liveSessionTargets.has(candidate)
        ? durableSessionScopeKey(
            liveSessionTargets.get(candidate)!.profile,
            liveSessionTargets.get(candidate)!.storedSessionId
          )
        : undefined);
    if (candidateTarget() && candidateTarget() !== targetKey) {
      candidate = `${prefix}${encodeURIComponent(storedSessionId)}`;
    }
    let suffix = 2;
    while (candidateTarget() && candidateTarget() !== targetKey) {
      candidate = `${prefix}${encodeURIComponent(storedSessionId)}:${suffix}`;
      suffix += 1;
    }
    profileHandoffTargetPublicSessions.set(targetKey, candidate);
    profileHandoffPublicTargets.set(candidate, targetKey);
    return candidate;
  };

  const runProfileHandoffReconciliation = async (
    ownerId: number
  ): Promise<OriaCoreProfileHandoffReconcileResult> => {
    const generation = ownerGeneration(ownerId);
    const runtimeGeneration = profileHandoffRuntimeGeneration;
    if (supervisor.getStatus().state !== 'ready') {
      throw new Error('Oria Engine is not ready for Profile handoff reconciliation');
    }
    claimProfileHandoffAuthority(ownerId);
    if (profileHandoffReconciliation) return profileHandoffReconciliation;
    const operation = (async () => {
      const result = profileHandoffReconcileResult(
        await requestProfileHandoff<unknown>('session.handoff.reconcile', {})
      );
      requireOwnerGeneration(ownerId, generation);
      if (profileHandoffRuntimeGeneration !== runtimeGeneration) {
        throw new Error('Oria Engine changed during Profile handoff reconciliation');
      }
      profileHandoffReconciled = true;
      return result;
    })();
    profileHandoffReconciliation = operation;
    try {
      return await operation;
    } finally {
      if (profileHandoffReconciliation === operation) profileHandoffReconciliation = null;
    }
  };

  const methods: Pick<
    OriaCoreRuntimeService,
    | 'prepareProfileHandoff'
    | 'cancelProfileHandoff'
    | 'commitProfileHandoff'
    | 'listProfileHandoffWorkflows'
    | 'reconcileProfileHandoffs'
    | 'renameProfileHandoffWorkflow'
    | 'setProfileHandoffWorkflowArchived'
    | 'recordProfileHandoffTombstone'
  > = {
    async prepareProfileHandoff(ownerId, input) {
      const generation = ownerGeneration(ownerId);
      const source = ownedDurableSessionTarget(ownerId, input.sourceSessionId);
      const attachments = await serializeProfileHandoffAttachments(input.attachmentIds);
      requireOwnerGeneration(ownerId, generation);
      if (input.targetProfile !== null) {
        const profiles = parseProfileListResponse(await supervisor.request('profiles.list', {}));
        requireOwnerGeneration(ownerId, generation);
        if (!profiles.some((profile) => profile.id === input.targetProfile)) {
          throw new Error(`Oria target Profile ${input.targetProfile} is unavailable`);
        }
      }
      claimProfileHandoffAuthority(ownerId);
      const response = await requestProfileHandoff('session.handoff.prepare', {
        ...(source.profile ? { profile: source.profile } : {}),
        source_session_id: source.storedSessionId,
        target_profile: input.targetProfile,
        ...(input.goal === undefined ? {} : { goal: input.goal }),
        attachments,
      });
      requireOwnerGeneration(ownerId, generation);
      const preview = profileHandoffPreview(response);
      if (
        preview.source.profile !== publicProfile(source.profile) ||
        preview.source.storedSessionId !== source.storedSessionId ||
        preview.targetProfile !== input.targetProfile
      ) {
        throw new Error('Oria returned a mismatched profile handoff preview identity');
      }
      profileHandoffPreviewOwners.set(preview.previewToken, ownerId);
      return preview;
    },
    async cancelProfileHandoff(ownerId, previewToken) {
      requireProfileHandoffPreviewOwner(ownerId, previewToken);
      await requestProfileHandoff('session.handoff.cancel', { preview_token: previewToken });
      profileHandoffPreviewOwners.delete(previewToken);
    },
    async commitProfileHandoff(ownerId, previewToken) {
      const generation = ownerGeneration(ownerId);
      requireProfileHandoffPreviewOwner(ownerId, previewToken);
      const response = object(
        await requestProfileHandoff('session.handoff.commit', { preview_token: previewToken })
      );
      requireOwnerGeneration(ownerId, generation);
      const liveId = nullableString(response.session_id);
      if (!liveId) {
        return rejectMalformedProfileHandoffResponse(
          previewToken,
          'Oria returned an invalid profile handoff live session id'
        );
      }
      const storedSessionId = nullableString(response.stored_session_id);
      if (!storedSessionId) {
        return rejectMalformedProfileHandoffResponse(
          previewToken,
          'Oria returned an invalid profile handoff stored session id'
        );
      }
      let returnedScope: OriaCorePublicSessionScope;
      try {
        returnedScope = publicSessionScope(response, 'profile handoff commit response');
      } catch (cause) {
        return rejectMalformedProfileHandoffResponse(
          previewToken,
          cause instanceof Error ? cause.message : String(cause)
        );
      }
      let profile: string | null;
      try {
        profile = profileName(response.profile, 'profile handoff target profile');
      } catch (cause) {
        return rejectMalformedProfileHandoffResponse(
          previewToken,
          cause instanceof Error ? cause.message : String(cause)
        );
      }
      const durableScopeKey = durableSessionScopeKey(profile, storedSessionId);
      const expectedKind = sessionWorkspaceKinds.get(durableScopeKey);
      const expectedProjectId = sessionProjectIds.get(durableScopeKey);
      if (expectedKind && returnedScope.workspaceKind !== expectedKind) {
        return rejectMalformedProfileHandoffResponse(
          previewToken,
          'Oria returned a mismatched workspace_kind for the committed profile handoff'
        );
      }
      if (
        expectedKind === 'project' &&
        expectedProjectId !== undefined &&
        returnedScope.projectId !== expectedProjectId
      ) {
        return rejectMalformedProfileHandoffResponse(
          previewToken,
          'Oria returned a mismatched project identity for the committed profile handoff'
        );
      }
      const workflow = object(response.workflow);
      const handoff = object(response.handoff);
      const workflowId = nullableString(workflow.workflow_id);
      const handoffId = nullableString(handoff.handoff_id);
      if (!workflowId || !handoffId) {
        return rejectMalformedProfileHandoffResponse(
          previewToken,
          'Oria returned an invalid committed profile handoff identity'
        );
      }
      if (handoffId !== previewToken || handoff.workflow_id !== workflowId) {
        return rejectMalformedProfileHandoffResponse(
          previewToken,
          'Oria returned a mismatched committed profile handoff identity'
        );
      }
      const sessionId = publicProfileHandoffSessionId(profile, storedSessionId, liveId);
      const previousLiveId = publicToLiveSession.get(sessionId);
      if (previousLiveId && previousLiveId !== liveId) {
        unbindLiveSession(sessionId, previousLiveId);
      }
      publicToLiveSession.set(sessionId, liveId);
      bindLiveSession(sessionId, liveId);
      createdPublicToStoredSession.set(sessionId, storedSessionId);
      const committedTarget = { profile, storedSessionId };
      liveSessionTargets.set(sessionId, committedTarget);
      sessionProfiles.set(sessionId, profile);
      const effectiveCwd =
        returnedScope.workspaceKind === 'project'
          ? returnedScope.cwd
          : nullableString(object(response.info).cwd);
      const outputDirectory = nullableString(object(response.info).projectless_output_directory);
      if (!effectiveCwd) {
        return rejectMalformedProfileHandoffResponse(
          previewToken,
          'Oria returned no effective cwd for the committed profile handoff'
        );
      }
      if (returnedScope.workspaceKind === 'projectless' && !outputDirectory) {
        return rejectMalformedProfileHandoffResponse(
          previewToken,
          'Oria returned no projectless output directory for the committed profile handoff'
        );
      }
      sessionWorkspaceKinds.set(sessionId, returnedScope.workspaceKind);
      sessionWorkspaceKinds.set(durableScopeKey, returnedScope.workspaceKind);
      sessionProjectIds.set(sessionId, returnedScope.projectId);
      sessionProjectIds.set(durableScopeKey, returnedScope.projectId);
      if (effectiveCwd) sessionCwds.set(sessionId, effectiveCwd);
      if (returnedScope.workspaceKind === 'projectless') {
        await rememberPreviewRoots(sessionId, effectiveCwd, outputDirectory);
        requireOwnerGeneration(ownerId, generation);
        if (liveSessionTargets.get(sessionId) !== committedTarget) {
          throw new Error('Oria session changed during Profile handoff');
        }
      }
      addOwner(sessionId, ownerId);
      return { sessionId, storedSessionId, profile, workflowId, handoffId };
    },
    async listProfileHandoffWorkflows(ownerId) {
      const generation = ownerGeneration(ownerId);
      const runtimeGeneration = profileHandoffRuntimeGeneration;
      if (!profileHandoffReconciled) await runProfileHandoffReconciliation(ownerId);
      else claimProfileHandoffAuthority(ownerId);
      requireOwnerGeneration(ownerId, generation);
      const response = await requestProfileHandoff('session.handoff.list', {});
      requireOwnerGeneration(ownerId, generation);
      if (profileHandoffRuntimeGeneration !== runtimeGeneration) {
        throw new Error('Oria Engine changed during Profile handoff catalog listing');
      }
      return profileHandoffCatalog(response);
    },
    async reconcileProfileHandoffs(ownerId) {
      return runProfileHandoffReconciliation(ownerId);
    },
    async renameProfileHandoffWorkflow(ownerId, workflowId, title) {
      claimProfileHandoffAuthority(ownerId);
      await requestProfileHandoff('session.handoff.workflow.rename', {
        workflow_id: workflowId,
        title,
      });
    },
    async setProfileHandoffWorkflowArchived(ownerId, workflowId, archived) {
      claimProfileHandoffAuthority(ownerId);
      await requestProfileHandoff('session.handoff.workflow.archive', {
        workflow_id: workflowId,
        archived,
      });
    },
    async recordProfileHandoffTombstone(ownerId, sessionId) {
      const generation = ownerGeneration(ownerId);
      const target = ownedDurableSessionTarget(ownerId, sessionId);
      claimProfileHandoffAuthority(ownerId);
      const response = object(
        await requestProfileHandoff('session.handoff.tombstone', {
          profile: target.profile,
          stored_session_id: target.storedSessionId,
        })
      );
      requireOwnerGeneration(ownerId, generation);
      const tombstone = profileHandoffTombstone(response.tombstone);
      if (
        tombstone.profile !== target.profile ||
        tombstone.storedSessionId !== target.storedSessionId
      ) {
        throw new Error('Oria returned a mismatched Profile handoff tombstone identity');
      }
      return tombstone;
    },
  };
  return {
    methods,
    profileHandoffTargetPublicSessions,
    invalidateRuntime() {
      profileHandoffRuntimeGeneration += 1;
      profileHandoffReconciled = false;
      profileHandoffReconciliation = null;
    },
    releaseOwner(ownerId: number) {
      for (const [previewToken, previewOwnerId] of profileHandoffPreviewOwners) {
        if (previewOwnerId === ownerId) profileHandoffPreviewOwners.delete(previewToken);
      }
      if (profileHandoffAuthorityOwnerId === ownerId) {
        profileHandoffAuthorityOwnerId = null;
        profileHandoffReconciliation = null;
      }
    },
  };
}
