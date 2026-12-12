import {
  botOwnedSessionIds,
  type SessionOwnershipMetadata,
} from '../../../shared/lib/sessionOwnership';
import type { OriaCoreRuntimeStatusView } from './types';

export type CoreTurnSessionIdentity = { profile: string | null } & (
  { sessionId: string } | { publicSessionId: string }
);

export interface CoreTurnAuthorityInput {
  isDraft: boolean;
  draftProfile: string | null;
  activeSession: CoreTurnSessionIdentity | null;
  activeProfile: string | null;
}

export type CoreTurnAuthority =
  | {
      mode: 'draft' | 'idle';
      sessionId: null;
      profile: string | null;
      canMutateSessionModel: false;
    }
  | { mode: 'session'; sessionId: string; profile: string | null; canMutateSessionModel: true };

/** A session's exact owning profile (including default/null) outranks global UI state. */
export function resolveCoreTurnAuthority(input: CoreTurnAuthorityInput): CoreTurnAuthority {
  if (input.isDraft) {
    return {
      mode: 'draft',
      sessionId: null,
      profile: input.draftProfile,
      canMutateSessionModel: false,
    };
  }
  if (input.activeSession) {
    const session = input.activeSession;
    return {
      mode: 'session',
      sessionId: 'sessionId' in session ? session.sessionId : session.publicSessionId,
      profile: session.profile,
      canMutateSessionModel: true,
    };
  }
  return {
    mode: 'idle',
    sessionId: null,
    profile: input.activeProfile,
    canMutateSessionModel: false,
  };
}

export interface WorkbenchSessionVisibilityOptions {
  activeSessionId?: string | null;
  inspectedBotSessionId?: string | null;
  /** Include Bot descendants computed over the complete runtime session collection. */
  botOwnedSessionIds?: ReadonlySet<string>;
}

export function isSessionVisibleInWorkbench(
  session: SessionOwnershipMetadata,
  options: WorkbenchSessionVisibilityOptions
): boolean {
  const id = session.sessionId ?? session.id ?? session.storedSessionId;
  if (id && id === options.inspectedBotSessionId) return true;
  if (id && (options.botOwnedSessionIds?.has(id) || botOwnedSessionIds([session]).has(id))) {
    return false;
  }
  const profile = session.profile !== undefined ? session.profile : session.oriaCoreProfile;
  return (
    profile == null ||
    profile.toLowerCase() === 'default' ||
    Boolean(id && id === options.activeSessionId)
  );
}

export interface TurnSubmitReadinessInput {
  runtimeState: OriaCoreRuntimeStatusView['state'];
  text: string;
  attachmentCount?: number;
  /** Only a confirmed unconfigured model blocks; an unresolved catalog is not evidence. */
  modelConfigured?: boolean | null;
}

export type TurnSubmitReadiness =
  'ready' | 'blocked_unconfigured_model' | 'blocked_runtime_not_ready' | 'blocked_empty';

/** Deterministic precedence: content, runtime, confirmed model configuration.
 * Advisory capability UI is deliberately excluded from the authority inputs.
 */
export function resolveTurnSubmitReadiness(input: TurnSubmitReadinessInput): TurnSubmitReadiness {
  if (!input.text.trim() && !(input.attachmentCount && input.attachmentCount > 0)) {
    return 'blocked_empty';
  }
  if (input.runtimeState !== 'ready') return 'blocked_runtime_not_ready';
  if (input.modelConfigured === false) return 'blocked_unconfigured_model';
  return 'ready';
}
