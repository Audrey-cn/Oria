import { OriaCoreJsonRpcError } from './json-rpc-client';
import { durableSessionScopeKey } from './service-session-targets';
import type {
  OriaCoreSupervisorPort,
  OriaCoreProfileSessionIdentity,
  OriaCoreRuntimeService,
  OriaCoreSessionSummary,
} from './service-types';
import type { OriaCoreUpstreamProfileSummary } from './profile-adapter';
import type { OriaCoreRpcMethod } from './protocol';
import { object, publicProfile, sessionSummary } from './service-parsers';

export function createOriaCoreSessionCatalog({
  supervisor,
  ownerGeneration,
  requireOwnerGeneration,
  parseProfileListResponse,
  profileHandoffTargetPublicSessions,
  createdStoredToPublicSession,
  hasOwner,
  listedManagedOwners,
  sessionProfiles,
  sessionWorkspaceKinds,
  sessionProjectIds,
  requestVoid,
  liveSessionTargets,
  createdPublicToStoredSession,
}: {
  supervisor: OriaCoreSupervisorPort;
  ownerGeneration: (ownerId: number) => number;
  requireOwnerGeneration: (ownerId: number, generation: number) => void;
  parseProfileListResponse: (value: unknown) => OriaCoreUpstreamProfileSummary[];
  profileHandoffTargetPublicSessions: ReadonlyMap<string, string>;
  createdStoredToPublicSession: Map<string, string>;
  hasOwner: (sessionId: string, ownerId: number) => boolean;
  listedManagedOwners: Map<number, Map<string, Map<string, OriaCoreProfileSessionIdentity>>>;
  sessionProfiles: Map<string, string | null>;
  sessionWorkspaceKinds: Map<string, 'project' | 'projectless'>;
  sessionProjectIds: Map<string, string | null>;
  requestVoid: (method: OriaCoreRpcMethod, params: Record<string, unknown>) => Promise<void>;
  liveSessionTargets: Map<string, OriaCoreProfileSessionIdentity>;
  createdPublicToStoredSession: Map<string, string>;
}): Pick<
  OriaCoreRuntimeService,
  | 'listSessions'
  | 'deleteDurableSession'
  | 'resolveManagedSessionOwner'
  | 'durableSessionExists'
  | 'hasActiveSessionTree'
> {
  const sessionListScope = (options: {
    archived?: 'exclude' | 'only' | 'include';
    profile?: string | null;
  }) =>
    `${options.archived ?? 'exclude'}\0${options.profile === null ? 'default' : (options.profile ?? '')}`;

  const listedSessionId = (session: OriaCoreSessionSummary): string => {
    if (!session.profile) return session.sessionId;
    if (session.sessionId.startsWith('oria-core-profile:')) return session.sessionId;
    if (session.sessionId.startsWith('hermes-profile:')) {
      return 'oria-core-profile:' + session.sessionId.slice('hermes-profile:'.length);
    }
    return `oria-core-profile:${encodeURIComponent(session.profile)}:${encodeURIComponent(session.sessionId)}`;
  };

  return {
    async listSessions(ownerId, options = {}) {
      const generation = ownerGeneration(ownerId);
      // null is the desktop's explicit default profile, not an instruction
      // to fan out. Keep the gateway's existing default wire format.
      const { profile, ...filters } = options;
      const query = profile === null ? filters : options;
      const [sessionListResponse, profiles] = await Promise.all([
        supervisor.request('session.list', { ...query }),
        supervisor
          .request('profiles.list', {})
          .then(parseProfileListResponse)
          .catch(() => []),
      ]);
      requireOwnerGeneration(ownerId, generation);
      const response = object(sessionListResponse);
      const canonicalSessions = new Map(
        profiles.map((profile) => [publicProfile(profile.id), profile])
      );
      const sessions = Array.isArray(response.sessions) ? response.sessions : [];
      const parsedSessions = sessions
        .map(sessionSummary)
        .filter((value): value is OriaCoreSessionSummary => value !== null);
      if (options.profile === undefined) {
        const nonDefaultProfileIds = profiles
          .map((profile) => publicProfile(profile.id))
          .filter((id): id is string => id !== null);
        if (nonDefaultProfileIds.length > 0) {
          const perProfileResponses = await Promise.all(
            nonDefaultProfileIds.map((profileId) =>
              supervisor
                .request('session.list', { ...options, profile: profileId })
                .then((res) => ({ profileId, res: object(res) }))
                .catch(() => null)
            )
          );
          requireOwnerGeneration(ownerId, generation);
          for (const entry of perProfileResponses) {
            if (!entry) continue;
            const list = Array.isArray(entry.res.sessions) ? entry.res.sessions : [];
            for (const value of list) {
              let parsedItem: OriaCoreSessionSummary | null;
              try {
                parsedItem = sessionSummary(value);
              } catch {
                continue;
              }
              if (!parsedItem) continue;
              // Guard against mocks/backends that ignore `profile` and return the default session again.
              if (
                parsedItem.profile === null &&
                parsedSessions.some(
                  (existing) =>
                    existing.sessionId === parsedItem.sessionId &&
                    existing.storedSessionId === parsedItem.storedSessionId
                )
              ) {
                continue;
              }
              const normalized: OriaCoreSessionSummary =
                parsedItem.profile === null
                  ? { ...parsedItem, profile: entry.profileId }
                  : parsedItem;
              const duplicate = parsedSessions.some(
                (existing) =>
                  existing.profile === normalized.profile &&
                  [existing.sessionId, existing.storedSessionId].some(
                    (id) => id === normalized.sessionId || id === normalized.storedSessionId
                  )
              );
              if (!duplicate) parsedSessions.push(normalized);
            }
          }
        }
      }
      const matchesCanonical = (
        session: OriaCoreSessionSummary,
        profile: OriaCoreUpstreamProfileSummary
      ) =>
        session.profile === publicProfile(profile.id) &&
        [profile.preferredSessionId, profile.preferredSessionResolvedId].some(
          (id) => id != null && (id === session.sessionId || id === session.storedSessionId)
        );
      const missingCanonicalProfiles =
        options.archived === 'only'
          ? []
          : profiles.filter(
              (profile) =>
                profile.preferredSessionId &&
                (options.profile === undefined ||
                  publicProfile(profile.id) === publicProfile(options.profile)) &&
                !parsedSessions.some(
                  (session) => !session.archived && matchesCanonical(session, profile)
                )
            );
      if (missingCanonicalProfiles.length) {
        const hiddenResponse = object(
          await supervisor
            .request('session.list', { ...query, include_hidden: true })
            .catch(() => null)
        );
        requireOwnerGeneration(ownerId, generation);
        for (const value of Array.isArray(hiddenResponse.sessions) ? hiddenResponse.sessions : []) {
          let session: OriaCoreSessionSummary | null;
          try {
            session = sessionSummary(value);
          } catch {
            continue;
          }
          if (
            !session ||
            session.archived ||
            !missingCanonicalProfiles.some((profile) => matchesCanonical(session, profile))
          ) {
            continue;
          }
          const duplicate = parsedSessions.findIndex(
            (existing) =>
              existing.profile === session.profile &&
              [existing.sessionId, existing.storedSessionId].some(
                (id) => id === session.sessionId || id === session.storedSessionId
              )
          );
          if (duplicate >= 0) {
            // The canonical chat may be revived after the primary snapshot was read.
            if (parsedSessions[duplicate].archived) parsedSessions[duplicate] = session;
            continue;
          }
          parsedSessions.push(session);
        }
      }
      const parsed = parsedSessions.map((session) => {
        const canonicalSession = canonicalSessions.get(session.profile);
        const summary = {
          ...session,
          ...(canonicalSession?.preferredSessionId
            ? {
                canonicalSessionId: canonicalSession.preferredSessionId,
                ...(canonicalSession.preferredSessionResolvedId
                  ? { canonicalSessionResolvedId: canonicalSession.preferredSessionResolvedId }
                  : {}),
              }
            : {}),
        };
        const publicSessionId =
          profileHandoffTargetPublicSessions.get(
            durableSessionScopeKey(session.profile, session.storedSessionId)
          ) ?? createdStoredToPublicSession.get(session.sessionId);
        if (publicSessionId && hasOwner(publicSessionId, ownerId)) {
          return { ...summary, sessionId: publicSessionId };
        }
        return {
          ...summary,
          sessionId: listedSessionId(session),
          ...(session.parentSessionId
            ? {
                parentSessionId: listedSessionId({
                  ...session,
                  sessionId: session.parentSessionId,
                  storedSessionId: session.parentSessionId,
                }),
              }
            : {}),
        };
      });
      const ownerScopes = listedManagedOwners.get(ownerId) ?? new Map();
      ownerScopes.set(
        sessionListScope(options),
        new Map(
          parsed.map((session) => [
            session.sessionId,
            { profile: session.profile, storedSessionId: session.storedSessionId },
          ])
        )
      );
      listedManagedOwners.set(ownerId, ownerScopes);
      for (const session of parsed) sessionProfiles.set(session.sessionId, session.profile);
      for (const session of parsed) {
        const durableScopeKey = durableSessionScopeKey(session.profile, session.storedSessionId);
        sessionWorkspaceKinds.set(session.sessionId, session.workspaceKind);
        sessionWorkspaceKinds.set(durableScopeKey, session.workspaceKind);
        sessionProjectIds.set(session.sessionId, session.projectId);
        sessionProjectIds.set(durableScopeKey, session.projectId);
      }
      return parsed;
    },

    async deleteDurableSession(_ownerId, owner) {
      await requestVoid('session.delete', {
        session_id: owner.storedSessionId,
        ...(owner.profile ? { profile: owner.profile } : {}),
      });
    },
    async resolveManagedSessionOwner(ownerId, publicSessionId) {
      if (hasOwner(publicSessionId, ownerId)) {
        const liveTarget = liveSessionTargets.get(publicSessionId);
        return {
          profile: liveTarget?.profile ?? null,
          storedSessionId:
            liveTarget?.storedSessionId ??
            createdPublicToStoredSession.get(publicSessionId) ??
            publicSessionId,
        };
      }
      const listed = [...(listedManagedOwners.get(ownerId)?.values() ?? [])]
        .map((scope) => scope.get(publicSessionId))
        .filter(
          (candidate): candidate is { profile: string | null; storedSessionId: string } =>
            candidate !== undefined
        );
      if (listed.length) {
        const [first, ...rest] = listed;
        if (
          rest.every(
            (candidate) =>
              candidate.profile === first.profile &&
              candidate.storedSessionId === first.storedSessionId
          )
        ) {
          return { ...first };
        }
        throw new Error(`Oria session ${publicSessionId} has conflicting listed identities`);
      }
      throw new Error(`Renderer ${ownerId} does not own Oria session ${publicSessionId}`);
    },
    async durableSessionExists(owner) {
      try {
        await supervisor.request('session.activity.tree', {
          stored_session_id: owner.storedSessionId,
          ...(owner.profile ? { profile: owner.profile } : {}),
        });
        return true;
      } catch (error) {
        if (error instanceof OriaCoreJsonRpcError && error.code === 4007) return false;
        throw error;
      }
    },
    async hasActiveSessionTree(owner) {
      const response = object(
        await supervisor.request('session.activity.tree', {
          stored_session_id: owner.storedSessionId,
          ...(owner.profile ? { profile: owner.profile } : {}),
        })
      );
      if (typeof response.active !== 'boolean') {
        throw new Error('Oria returned an invalid session activity tree');
      }
      return response.active;
    },
  };
}
