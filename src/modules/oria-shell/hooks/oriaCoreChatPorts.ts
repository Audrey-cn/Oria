import type { Dispatch, RefObject, SetStateAction } from 'react';

import type {
  OriaCoreChatProjection,
  OriaCoreHistoryMessageView,
  OriaCoreSemanticArchiveOperationView,
  OriaCoreSessionView,
} from '../model/types';
import type {
  OriaCoreApprovalSnapshotAuthority,
  OriaCoreHostEventRelay,
  OriaCoreHydrationResult,
  OriaCoreSessionRefreshResult,
} from './useOriaCoreChatAuthority';

/**
 * Ref objects and React setters are allocated by useOriaCoreChat and stay stable
 * for its lifetime. Sub-hooks destructure these ports, so a fresh ports object
 * never becomes a callback dependency or resubscribes the host listeners.
 */
export interface OriaCoreChatStatePorts {
  activeSessionRef: RefObject<string | null>;
  activeWorkspaceSessionRef: RefObject<string | null>;
  sessionTimestampRef: RefObject<Map<string, string>>;
  sessionWorkspaceKindRef: RefObject<Map<string, OriaCoreSessionView['workspaceKind']>>;
  sessionProjectIdRef: RefObject<Map<string, OriaCoreSessionView['projectId']>>;
  sessionCwdRef: RefObject<Map<string, string | null>>;
  sessionIdentityRef: RefObject<Map<string, { profile: string | null; storedSessionId: string }>>;
  sessionOrderRef: RefObject<string[]>;
  hydrationGenerationRef: RefObject<number>;
  userIntentGenerationRef: RefObject<number>;
  pendingHydrationRef: RefObject<{ sessionId: string; generation: number } | null>;
  sessionRefreshVersionRef: RefObject<number>;
  semanticRequestVersionRef: RefObject<number>;
  semanticInFlightRef: RefObject<boolean>;
  approvalSnapshotAuthorityRef: RefObject<OriaCoreApprovalSnapshotAuthority>;
  hostEventRelayRef: RefObject<OriaCoreHostEventRelay>;
  approvalsBySessionRef: RefObject<OriaCoreChatProjection['approvalsBySession']>;
  pendingApprovalSessionIdsRef: RefObject<Set<string>>;
  cachedHistoryRef: RefObject<Map<string, readonly OriaCoreHistoryMessageView[]>>;
  historyPageRef: RefObject<{
    sessionId: string;
    cursor: number | null;
    pending: boolean;
  } | null>;
  setProjection: Dispatch<SetStateAction<OriaCoreChatProjection>>;
  setError: Dispatch<SetStateAction<string | null>>;
  setQueueOwnerSessionId: Dispatch<SetStateAction<string | null>>;
  setProvisionalSessionId: Dispatch<SetStateAction<string | null>>;
  setSemanticArchiveOperation: Dispatch<SetStateAction<OriaCoreSemanticArchiveOperationView>>;
}

export type OriaCoreHydrateSession = (
  sessionId: string,
  options?: { expectedUserIntent?: number; preserveInFlight?: boolean }
) => Promise<OriaCoreHydrationResult>;

export type OriaCoreRefreshSessions = (options?: {
  requiredProfiles?: readonly (string | null)[];
}) => Promise<OriaCoreSessionRefreshResult>;
