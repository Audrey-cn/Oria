import { randomUUID } from 'node:crypto';
import { type OriaCoreRpcMethod } from './protocol';
import { OriaCoreJsonRpcError } from './json-rpc-client';
import type {
  OriaCoreRuntimeService,
  OriaCoreSemanticArchiveContinueResult,
  OriaCoreSemanticArchiveCreateResult,
  OriaCoreSemanticArchiveGetResult,
  OriaCoreSemanticArchiveSearchFailure,
  OriaCoreSessionMetadataPatch,
  OriaCoreSupervisorPort,
} from './service-types';
import {
  object,
  nullableString,
  semanticPreview,
  semanticRecord,
  publicSessionScope,
  sessionExportPayload,
} from './service-parsers';
import type { OriaCorePublicSessionScope } from './service-parsers';
import type { OriaCoreProfileSessionIdentity } from './service-types';
import type { OriaCoreDurableSessionTarget } from './service-session-targets';
type OriaCoreArchiveService = Pick<
  OriaCoreRuntimeService,
  | 'setSessionArchived'
  | 'updateSessionMetadata'
  | 'exportSessionPayload'
  | 'searchSemanticArchives'
  | 'exportArchivedConversationPayload'
  | 'deleteSession'
  | 'createSemanticArchive'
  | 'getSemanticArchive'
  | 'commitSemanticArchive'
  | 'cancelSemanticArchive'
  | 'retainSemanticArchiveSource'
  | 'purgeSemanticArchiveSource'
  | 'purgeDueSemanticArchives'
  | 'exportSemanticArchiveSource'
  | 'continueFromSemanticArchive'
>;

export function createOriaCoreArchiveService({
  supervisor,
  requestVoid,
  getService,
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
}: {
  supervisor: OriaCoreSupervisorPort;
  requestVoid: (method: OriaCoreRpcMethod, params: Record<string, unknown>) => Promise<void>;
  getService: () => Pick<
    OriaCoreRuntimeService,
    'getSemanticArchive' | 'exportSessionPayload' | 'exportSemanticArchiveSource'
  >;
  owners: Map<string, Set<number>>;
  createdStoredToPublicSession: Map<string, string>;
  createdPublicToStoredSession: Map<string, string>;
  hasOwner: (sessionId: string, ownerId: number) => boolean;
  listedSessionTarget: (
    ownerId: number,
    sessionId: string
  ) => OriaCoreProfileSessionIdentity | null;
  liveSessionId: (sessionId: string) => string;
  closeLiveSession: (liveId: string, sessionId?: string) => Promise<unknown>;
  cleanupSession: (
    sessionId: string,
    options?: { liveId?: string; keepCreatedMapping?: boolean }
  ) => void;
  profileParamsForSession: (sessionId: string) => Record<string, string>;
  durableSessionTarget: (ownerId: number, sessionId: string) => OriaCoreDurableSessionTarget;
  semanticPreviewProfiles: Map<string, string | null>;
  sessionProfiles: Map<string, string | null>;
  withSemanticOperation: <T>(
    ownerId: number,
    sessionId: string,
    operationId: string,
    operation: () => Promise<T>
  ) => Promise<T>;
  sessionWorkspaceKinds: Map<string, 'project' | 'projectless'>;
  sessionProjectIds: Map<string, string | null>;
  addOwner: (sessionId: string, ownerId: number) => void;
  bindLiveSession: (publicSessionId: string, liveSessionId: string) => void;
  liveSessionTargets: Map<string, OriaCoreProfileSessionIdentity>;
  sessionCwds: Map<string, string>;
}): OriaCoreArchiveService {
  const rejectMalformedArchiveContinuationResponse = async (
    rollbackTarget:
      | { session_id: string; profile?: string }
      | { stored_session_id: string; profile: string | null },
    message: string
  ): Promise<never> => {
    try {
      await requestVoid('session.semantic_archive.continuation.discard', rollbackTarget);
    } catch (cause) {
      throw new Error(`${message}; Oria Core archive continuation cleanup failed`, { cause });
    }
    throw new Error(message);
  };

  const profileParamsForPreview = (previewToken: string): Record<string, string> => {
    const profile = semanticPreviewProfiles.get(previewToken);
    return profile ? { profile } : {};
  };

  const parseSemanticGet = (value: unknown): OriaCoreSemanticArchiveGetResult => {
    const response = object(value);
    if (response.state === 'preview') {
      return { state: 'preview', preview: semanticPreview(response.preview) };
    }
    if (
      response.state !== 'committed' &&
      response.state !== 'semantic_only' &&
      response.state !== 'stale'
    ) {
      throw new Error('Oria Core returned an invalid semantic archive state');
    }
    return {
      state: response.state,
      archive: semanticRecord(response.archive, response.state),
    };
  };

  const resolveArchiveMutationTarget = (ownerId: number, sessionId: string) => {
    const createdPublicSessionId = createdStoredToPublicSession.get(sessionId);
    const ownershipSessionId = owners.has(sessionId)
      ? sessionId
      : (createdPublicSessionId ?? sessionId);
    const currentOwners = owners.get(ownershipSessionId);
    const isOwned = currentOwners?.has(ownerId) === true;
    if (currentOwners?.size && !isOwned) {
      throw new Error(`Renderer ${ownerId} does not own Oria Core session ${sessionId}`);
    }
    if (currentOwners && currentOwners.size > 1) {
      throw new Error(`Oria Core session ${sessionId} is attached to another renderer`);
    }
    const liveTarget = isOwned ? liveSessionTargets.get(ownershipSessionId) : undefined;
    const listedTarget =
      listedSessionTarget(ownerId, ownershipSessionId) ??
      (ownershipSessionId !== sessionId ? listedSessionTarget(ownerId, sessionId) : null);
    const target = liveTarget ?? listedTarget;
    const profile = target ? target.profile : profileParamsForSession(ownershipSessionId).profile;
    const profileParams = profile ? { profile } : {};
    const storedSessionId =
      createdPublicToStoredSession.get(ownershipSessionId) ??
      listedTarget?.storedSessionId ??
      (createdPublicSessionId ? sessionId : undefined);
    return { ownershipSessionId, storedSessionId, isOwned, profileParams };
  };

  return {
    async setSessionArchived(ownerId, sessionId, archived) {
      const { ownershipSessionId, storedSessionId, isOwned, profileParams } =
        resolveArchiveMutationTarget(ownerId, sessionId);
      if (isOwned) {
        const liveId = liveSessionId(ownershipSessionId);
        await closeLiveSession(liveId, ownershipSessionId);
        cleanupSession(ownershipSessionId, { liveId, keepCreatedMapping: true });
      }
      await requestVoid('session.archive', {
        session_id: storedSessionId ?? sessionId,
        archived,
        ...profileParams,
      });
      cleanupSession(ownershipSessionId);
    },
    async updateSessionMetadata(ownerId, sessionId, patch: OriaCoreSessionMetadataPatch) {
      const { profile, storedSessionId } = durableSessionTarget(ownerId, sessionId);
      await requestVoid('session.metadata.update', {
        session_id: storedSessionId,
        ...patch,
        ...(profile ? { profile } : {}),
      });
    },
    async exportSessionPayload(ownerId, sessionId) {
      const { storedSessionId, profile } = durableSessionTarget(ownerId, sessionId);
      return sessionExportPayload(
        await supervisor.request('session.export', {
          session_id: storedSessionId,
          ...(profile ? { profile } : {}),
        })
      );
    },
    async searchSemanticArchives(ownerId, input) {
      const targets = input.sessionIds.map((sessionId) => {
        const target = durableSessionTarget(ownerId, sessionId);
        if (
          !hasOwner(target.ownershipSessionId, ownerId) &&
          !listedSessionTarget(ownerId, target.ownershipSessionId)
        ) {
          throw new Error(`Renderer ${ownerId} does not own Oria Core session ${sessionId}`);
        }
        return {
          publicSessionId: sessionId,
          ...target,
        };
      });
      const byProfile = new Map<string | null, Array<(typeof targets)[number]>>();
      for (const target of targets) {
        const group = byProfile.get(target.profile) ?? [];
        group.push(target);
        byProfile.set(target.profile, group);
      }
      const matchedPublicIds = new Set<string>();
      const failed: OriaCoreSemanticArchiveSearchFailure[] = [];
      for (const [profile, group] of byProfile) {
        let response: Record<string, unknown>;
        try {
          response = object(
            await supervisor.request('session.semantic_archive.search', {
              query: input.query,
              limit: group.length,
              ...(profile ? { profile } : {}),
              session_ids: group.map((target) => target.storedSessionId),
            })
          );
        } catch (cause) {
          failed.push({
            profile,
            sessionIds: group.map((target) => target.publicSessionId),
            error: cause instanceof Error ? cause.message : String(cause),
          });
          continue;
        }
        const requestedStoredIds = new Set(group.map((target) => target.storedSessionId));
        const matchedStoredIds = new Set<string>();
        for (const match of Array.isArray(response.matches) ? response.matches : []) {
          const logicalSessionId = object(match).logical_session_id;
          if (typeof logicalSessionId === 'string' && requestedStoredIds.has(logicalSessionId)) {
            matchedStoredIds.add(logicalSessionId);
          }
        }
        for (const target of group) {
          if (matchedStoredIds.has(target.storedSessionId)) {
            matchedPublicIds.add(target.publicSessionId);
          }
        }
      }
      return {
        matchedSessionIds: targets
          .filter((target) => matchedPublicIds.has(target.publicSessionId))
          .map((target) => target.publicSessionId),
        failed,
      };
    },
    async exportArchivedConversationPayload(ownerId, sessionId) {
      const target = durableSessionTarget(ownerId, sessionId);
      if (
        !hasOwner(target.ownershipSessionId, ownerId) &&
        !listedSessionTarget(ownerId, target.ownershipSessionId)
      ) {
        throw new Error(`Renderer ${ownerId} does not own Oria Core session ${sessionId}`);
      }
      let archive: OriaCoreSemanticArchiveGetResult;
      try {
        archive = await getService().getSemanticArchive(ownerId, { sessionId });
      } catch (cause) {
        if (!(cause instanceof OriaCoreJsonRpcError && cause.code === 4007)) throw cause;
        return {
          kind: 'full_source',
          payload: await getService().exportSessionPayload(ownerId, sessionId),
        };
      }
      if (archive.state === 'semantic_only') {
        return { kind: 'semantic_only', payload: archive.archive! };
      }
      return {
        kind: 'semantic_source',
        payload: await getService().exportSemanticArchiveSource(ownerId, sessionId),
      };
    },
    async deleteSession(ownerId, sessionId) {
      const { ownershipSessionId, storedSessionId, isOwned, profileParams } =
        resolveArchiveMutationTarget(ownerId, sessionId);
      if (isOwned) {
        const liveId = liveSessionId(ownershipSessionId);
        const receipt = object(await closeLiveSession(liveId, ownershipSessionId));
        // Closing a session with durable queued work can park it instead of
        // tearing it down. Keep the owner binding so it can still be stopped.
        if (receipt.parked === true) {
          const refusal = new OriaCoreJsonRpcError(4023, 'cannot delete an active queued session');
          // A parked close detaches the gateway event transport. Restore it
          // before refusing so ongoing work remains visible in this window.
          try {
            await requestVoid('session.activate', {
              session_id: liveId,
              omit_messages: true,
              ...profileParams,
            });
          } catch (cause) {
            refusal.cause = cause;
          }
          throw refusal;
        }
        cleanupSession(ownershipSessionId, { liveId, keepCreatedMapping: true });
      }
      try {
        await requestVoid('session.delete', {
          session_id: storedSessionId ?? sessionId,
          ...profileParams,
        });
      } catch (cause) {
        if (!(storedSessionId && cause instanceof OriaCoreJsonRpcError && cause.code === 4007)) {
          throw cause;
        }
      }
      cleanupSession(ownershipSessionId);
      sessionWorkspaceKinds.delete(ownershipSessionId);
      sessionProjectIds.delete(ownershipSessionId);
      if (storedSessionId) sessionWorkspaceKinds.delete(storedSessionId);
      if (storedSessionId) sessionProjectIds.delete(storedSessionId);
      return ownershipSessionId;
    },
    async createSemanticArchive(ownerId, sessionId) {
      const operationId = randomUUID();
      return withSemanticOperation(ownerId, sessionId, operationId, async () => {
        const { profile, storedSessionId } = durableSessionTarget(ownerId, sessionId);
        const response = object(
          await supervisor.request('session.semantic_archive.create', {
            session_id: storedSessionId,
            operation_id: operationId,
            ...(profile ? { profile } : {}),
          })
        );
        if (
          response.state !== 'preview' ||
          typeof response.operation_id !== 'string' ||
          !Array.isArray(response.warnings)
        ) {
          throw new Error('Oria Core returned an invalid semantic archive create response');
        }
        if (response.operation_id !== operationId) {
          throw new Error('Oria Core returned a mismatched semantic archive operation id');
        }
        const result = {
          operationId: response.operation_id,
          state: 'preview',
          preview: semanticPreview(response.preview),
          warnings: response.warnings
            .map((warning) => object(warning))
            .filter(
              (warning) => typeof warning.kind === 'string' && typeof warning.message === 'string'
            )
            .map((warning) => ({
              kind: warning.kind as string,
              message: warning.message as string,
            })),
        } satisfies OriaCoreSemanticArchiveCreateResult;
        semanticPreviewProfiles.set(result.preview.previewToken, profile);
        return result;
      });
    },
    async getSemanticArchive(_ownerId, input) {
      if (!input.sessionId && !input.previewToken) {
        throw new Error('A semantic archive sessionId or previewToken is required');
      }
      const sessionTarget = input.sessionId
        ? durableSessionTarget(_ownerId, input.sessionId)
        : null;
      const parsed = parseSemanticGet(
        await supervisor.request('session.semantic_archive.get', {
          ...(sessionTarget ? { session_id: sessionTarget.storedSessionId } : {}),
          ...(input.previewToken ? { preview_token: input.previewToken } : {}),
          ...(sessionTarget
            ? sessionTarget.profile
              ? { profile: sessionTarget.profile }
              : {}
            : profileParamsForPreview(input.previewToken as string)),
        })
      );
      if (parsed.state === 'preview') {
        const profile = input.sessionId
          ? (sessionTarget?.profile ?? null)
          : (semanticPreviewProfiles.get(input.previewToken as string) ?? null);
        semanticPreviewProfiles.set(parsed.preview!.previewToken, profile);
      }
      return parsed;
    },
    async commitSemanticArchive(_ownerId, previewToken) {
      const result = parseSemanticGet(
        await supervisor.request('session.semantic_archive.commit', {
          preview_token: previewToken,
          ...profileParamsForPreview(previewToken),
        })
      );
      semanticPreviewProfiles.delete(previewToken);
      return result;
    },
    async cancelSemanticArchive(ownerId, input) {
      const sessionTarget = input.sessionId ? durableSessionTarget(ownerId, input.sessionId) : null;
      const response = object(
        await supervisor.request('session.semantic_archive.cancel', {
          ...(sessionTarget ? { session_id: sessionTarget.storedSessionId } : {}),
          ...(input.previewToken ? { preview_token: input.previewToken } : {}),
          ...(sessionTarget
            ? sessionTarget.profile
              ? { profile: sessionTarget.profile }
              : {}
            : profileParamsForPreview(input.previewToken as string)),
        })
      );
      if (response.cancelled !== true)
        throw new Error('Oria Core did not confirm archive cancellation');
      if (input.previewToken) semanticPreviewProfiles.delete(input.previewToken);
    },
    async retainSemanticArchiveSource(ownerId, sessionId, retain) {
      const { storedSessionId, profile } = durableSessionTarget(ownerId, sessionId);
      const response = parseSemanticGet(
        await supervisor.request('session.semantic_archive.retain_source', {
          session_id: storedSessionId,
          retain,
          ...(profile ? { profile } : {}),
        })
      );
      if (!response.archive) throw new Error('Oria Core returned no committed archive');
      return response.archive;
    },
    async purgeSemanticArchiveSource(ownerId, sessionId) {
      const { storedSessionId, profile } = durableSessionTarget(ownerId, sessionId);
      const response = object(
        await supervisor.request('session.semantic_archive.purge_source', {
          session_id: storedSessionId,
          confirmed: true,
          ...(profile ? { profile } : {}),
        })
      );
      return object(response.result);
    },
    async purgeDueSemanticArchives(_ownerId, batchSize = 20) {
      const response = object(
        await supervisor.request('session.semantic_archive.purge_due', {
          batch_size: Math.max(1, Math.min(batchSize, 100)),
        })
      );
      return object(response.result);
    },
    async exportSemanticArchiveSource(ownerId, sessionId) {
      const { storedSessionId, profile } = durableSessionTarget(ownerId, sessionId);
      const response = object(
        await supervisor.request('session.semantic_archive.export_source', {
          session_id: storedSessionId,
          ...(profile ? { profile } : {}),
        })
      );
      const exported = object(response.export);
      if (typeof exported.schema_version !== 'number') {
        throw new Error('Oria Core returned an invalid source export');
      }
      return exported;
    },
    async continueFromSemanticArchive(ownerId, sessionId) {
      const sourceTarget = durableSessionTarget(ownerId, sessionId);
      const response = object(
        await supervisor.request('session.semantic_archive.continue', {
          session_id: sourceTarget.storedSessionId,
          source: 'desktop',
          ...(sourceTarget.profile ? { profile: sourceTarget.profile } : {}),
        })
      );
      const liveId = nullableString(response.session_id);
      const storedSessionId = nullableString(response.stored_session_id);
      const rollbackProfile = sourceTarget.profile ? { profile: sourceTarget.profile } : {};
      if (
        !liveId ||
        !storedSessionId ||
        typeof response.archive_id !== 'string' ||
        typeof response.continued_from_logical_session_id !== 'string' ||
        typeof response.title !== 'string' ||
        response.lossy !== true ||
        response.restored !== false
      ) {
        if (liveId) {
          return rejectMalformedArchiveContinuationResponse(
            { session_id: liveId, ...rollbackProfile },
            'Oria Core returned an invalid archive continuation response'
          );
        }
        if (storedSessionId) {
          return rejectMalformedArchiveContinuationResponse(
            { stored_session_id: storedSessionId, profile: sourceTarget.profile },
            'Oria Core returned an invalid archive continuation response'
          );
        }
        throw new Error('Oria Core returned an invalid archive continuation response');
      }
      let returnedScope: OriaCorePublicSessionScope;
      try {
        returnedScope = publicSessionScope(response, 'archive continuation response');
      } catch (cause) {
        return rejectMalformedArchiveContinuationResponse(
          { session_id: liveId, ...rollbackProfile },
          cause instanceof Error ? cause.message : String(cause)
        );
      }
      const privateInfo = object(response.info);
      const effectiveCwd =
        returnedScope.workspaceKind === 'project'
          ? returnedScope.cwd
          : nullableString(privateInfo.cwd);
      const outputDirectory = nullableString(privateInfo.projectless_output_directory);
      if (!effectiveCwd) {
        return rejectMalformedArchiveContinuationResponse(
          { session_id: liveId, ...rollbackProfile },
          'Oria Core returned no effective cwd for the archive continuation'
        );
      }
      if (returnedScope.workspaceKind === 'projectless' && !outputDirectory) {
        return rejectMalformedArchiveContinuationResponse(
          { session_id: liveId, ...rollbackProfile },
          'Oria Core returned no projectless output directory for the archive continuation'
        );
      }
      addOwner(liveId, ownerId);
      bindLiveSession(liveId, liveId);
      sessionProfiles.set(liveId, sourceTarget.profile);
      liveSessionTargets.set(liveId, {
        profile: sourceTarget.profile,
        storedSessionId,
      });
      sessionCwds.set(liveId, effectiveCwd);
      sessionWorkspaceKinds.set(liveId, returnedScope.workspaceKind);
      sessionProjectIds.set(liveId, returnedScope.projectId);
      createdPublicToStoredSession.set(liveId, storedSessionId);
      createdStoredToPublicSession.set(storedSessionId, liveId);
      sessionWorkspaceKinds.set(storedSessionId, returnedScope.workspaceKind);
      sessionProjectIds.set(storedSessionId, returnedScope.projectId);
      return {
        sessionId: liveId,
        storedSessionId,
        archiveId: response.archive_id,
        continuedFromLogicalSessionId: response.continued_from_logical_session_id,
        title: response.title,
        ...returnedScope,
        lossy: true,
        restored: false,
      } satisfies OriaCoreSemanticArchiveContinueResult;
    },
  };
}
