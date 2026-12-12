import {
  readProfileModelSpeed,
  subscribeProfileModelSpeed,
} from '@/shared/lib/oria-core/profileModelSpeed';
import { useCallback, useEffect, useMemo, useReducer, useRef, type SetStateAction } from 'react';

import type { OriaCoreModelCapabilitySelection } from '../components/ModelSelector';
import type { OriaCoreLogicalProject } from '../model/oriaCoreLogicalProjects';
import type { OriaCoreModelIdentity } from '../model/oriaCoreModelCatalog';

export type OriaCoreNewConversationDraftPhase = 'editing' | 'creating' | 'submitting' | 'failed';

export interface OriaCoreNewConversationDraft {
  draftId: string;
  generation: number;
  origin: 'global' | 'recent' | 'project';
  project: OriaCoreLogicalProject | null;
  profile: string | null;
  /** Set when the profile came from a local `/profile` slash command (vs. the agent picker). */
  profileCommanded: boolean;
  modelOverride: OriaCoreModelIdentity | null;
  capabilitySelection: OriaCoreModelCapabilitySelection;
  text: string;
  phase: OriaCoreNewConversationDraftPhase;
  error: string | null;
}

export interface OriaCoreDraftSubmissionSnapshot extends OriaCoreNewConversationDraft {
  normalizedText: string;
  attachmentPaths: readonly string[];
  readonly attemptToken: symbol;
}

export interface OriaCoreNewConversationDraftController {
  draft: OriaCoreNewConversationDraft | null;
  start(input: {
    origin: OriaCoreNewConversationDraft['origin'];
    project?: OriaCoreLogicalProject | null;
    profile?: string | null;
  }): void;
  setProject(project: OriaCoreLogicalProject | null): void;
  setProfile(profile: string | null): void;
  setProfileFromCommand(profile: string | null): void;
  setModelOverride(identity: OriaCoreModelIdentity | null): void;
  setCapabilitySelection(selection: OriaCoreModelCapabilitySelection): void;
  setText(text: SetStateAction<string>): void;
  beginSubmission(input?: {
    attachmentPaths?: readonly string[];
  }): OriaCoreDraftSubmissionSnapshot | null;
  markSubmitting(snapshot: OriaCoreDraftSubmissionSnapshot): boolean;
  fail(snapshot: OriaCoreDraftSubmissionSnapshot, message: string): boolean;
  commit(snapshot: OriaCoreDraftSubmissionSnapshot): boolean;
  abandon(): void;
  isCurrent(snapshot: Pick<OriaCoreNewConversationDraft, 'draftId' | 'generation'>): boolean;
}

interface DraftState {
  draft: OriaCoreNewConversationDraft | null;
  generation: number;
  submissionAttempt: symbol | null;
  speedOverridden: boolean;
}

type DraftIntent = Pick<OriaCoreNewConversationDraft, 'draftId' | 'generation'>;
type SubmissionIntent = DraftIntent & Pick<OriaCoreDraftSubmissionSnapshot, 'attemptToken'>;

type DraftAction =
  | {
      type: 'start';
      draftId: string;
      origin: OriaCoreNewConversationDraft['origin'];
      project: OriaCoreLogicalProject | null;
      profile: string | null;
      fast: boolean;
    }
  | { type: 'set-project'; project: OriaCoreLogicalProject | null }
  | { type: 'set-profile' | 'set-profile-command'; profile: string | null; fast: boolean }
  | { type: 'update-default-speed'; profile: string | null; fast: boolean }
  | { type: 'set-model'; identity: OriaCoreModelIdentity | null }
  | { type: 'set-capabilities'; selection: OriaCoreModelCapabilitySelection }
  | { type: 'set-text'; text: SetStateAction<string> }
  | { type: 'begin-submission'; intent: SubmissionIntent }
  | { type: 'mark-submitting'; intent: SubmissionIntent }
  | { type: 'fail'; snapshot: OriaCoreDraftSubmissionSnapshot; message: string }
  | { type: 'commit'; intent: SubmissionIntent }
  | { type: 'abandon' };

const initialCapabilitySelection: OriaCoreModelCapabilitySelection = {
  fast: false,
  reasoningEffort: null,
};

let fallbackDraftCounter = 0;

function createDraftId(): string {
  const cryptoApi = globalThis.crypto as (Crypto & { randomUUID?: () => string }) | undefined;
  if (typeof cryptoApi?.randomUUID === 'function') return cryptoApi.randomUUID();
  fallbackDraftCounter += 1;
  return `draft-${Date.now()}-${fallbackDraftCounter}`;
}

function sameIntent(
  state: OriaCoreNewConversationDraft | null,
  intent: DraftIntent
): state is OriaCoreNewConversationDraft {
  return (
    state !== null && state.draftId === intent.draftId && state.generation === intent.generation
  );
}

function isEditable(
  draft: OriaCoreNewConversationDraft | null
): draft is OriaCoreNewConversationDraft {
  return draft !== null && (draft.phase === 'editing' || draft.phase === 'failed');
}

function canFinishSubmission(state: DraftState, intent: SubmissionIntent): boolean {
  const draft = state.draft;
  return (
    draft !== null &&
    sameIntent(draft, intent) &&
    state.submissionAttempt === intent.attemptToken &&
    (draft.phase === 'creating' || draft.phase === 'submitting')
  );
}

function sameSubmission(state: DraftState, intent: SubmissionIntent): boolean {
  return sameIntent(state.draft, intent) && state.submissionAttempt === intent.attemptToken;
}

function draftFromSnapshot(
  snapshot: OriaCoreDraftSubmissionSnapshot,
  phase: OriaCoreNewConversationDraftPhase,
  error: string | null
): OriaCoreNewConversationDraft {
  return {
    draftId: snapshot.draftId,
    generation: snapshot.generation,
    origin: snapshot.origin,
    project: snapshot.project,
    profile: snapshot.profile,
    profileCommanded: snapshot.profileCommanded,
    modelOverride: snapshot.modelOverride,
    capabilitySelection: snapshot.capabilitySelection,
    text: snapshot.text,
    phase,
    error,
  };
}

function reducer(state: DraftState, action: DraftAction): DraftState {
  switch (action.type) {
    case 'start': {
      const generation = state.generation + 1;
      return {
        generation,
        submissionAttempt: null,
        speedOverridden: false,
        draft: {
          draftId: action.draftId,
          generation,
          origin: action.origin,
          project: action.project,
          profile: action.profile,
          profileCommanded: false,
          modelOverride: null,
          capabilitySelection: { ...initialCapabilitySelection, fast: action.fast },
          text: '',
          phase: 'editing',
          error: null,
        },
      };
    }
    case 'set-project':
      return isEditable(state.draft)
        ? { ...state, draft: { ...state.draft, project: action.project } }
        : state;
    case 'set-profile':
    case 'set-profile-command': {
      if (!isEditable(state.draft)) return state;
      const changed = state.draft.profile !== action.profile;
      return {
        ...state,
        speedOverridden: changed ? false : state.speedOverridden,
        draft: {
          ...state.draft,
          profile: action.profile,
          profileCommanded: action.type === 'set-profile-command',
          capabilitySelection: changed
            ? { ...state.draft.capabilitySelection, fast: action.fast }
            : state.draft.capabilitySelection,
        },
      };
    }
    case 'update-default-speed':
      return isEditable(state.draft) &&
        state.draft.profile === action.profile &&
        !state.speedOverridden
        ? {
            ...state,
            draft: {
              ...state.draft,
              capabilitySelection: { ...state.draft.capabilitySelection, fast: action.fast },
            },
          }
        : state;
    case 'set-model':
      return isEditable(state.draft)
        ? { ...state, draft: { ...state.draft, modelOverride: action.identity } }
        : state;
    case 'set-capabilities':
      return isEditable(state.draft)
        ? {
            ...state,
            speedOverridden:
              state.speedOverridden ||
              action.selection.fast !== state.draft.capabilitySelection.fast,
            draft: { ...state.draft, capabilitySelection: action.selection },
          }
        : state;
    case 'set-text':
      return isEditable(state.draft)
        ? {
            ...state,
            draft: {
              ...state.draft,
              text: typeof action.text === 'function' ? action.text(state.draft.text) : action.text,
            },
          }
        : state;
    case 'begin-submission':
      return sameIntent(state.draft, action.intent) && isEditable(state.draft)
        ? {
            ...state,
            submissionAttempt: action.intent.attemptToken,
            draft: { ...state.draft, phase: 'creating', error: null },
          }
        : state;
    case 'mark-submitting':
      return state.draft !== null &&
        sameSubmission(state, action.intent) &&
        state.draft.phase === 'creating'
        ? { ...state, draft: { ...state.draft, phase: 'submitting', error: null } }
        : state;
    case 'fail':
      return canFinishSubmission(state, action.snapshot)
        ? { ...state, draft: draftFromSnapshot(action.snapshot, 'failed', action.message) }
        : state;
    case 'commit':
      return canFinishSubmission(state, action.intent)
        ? { ...state, draft: null, submissionAttempt: null }
        : state;
    case 'abandon':
      return {
        generation: state.generation + 1,
        draft: null,
        submissionAttempt: null,
        speedOverridden: false,
      };
    default:
      return state;
  }
}

export function useOriaCoreNewConversationDraft(): OriaCoreNewConversationDraftController {
  const [state, dispatch] = useReducer(reducer, {
    draft: null,
    generation: 0,
    submissionAttempt: null,
    speedOverridden: false,
  });
  const stateRef = useRef(state);
  stateRef.current = state;
  const dispatchAction = useCallback((action: DraftAction) => {
    stateRef.current = reducer(stateRef.current, action);
    dispatch(action);
  }, []);

  useEffect(
    () =>
      subscribeProfileModelSpeed((profile, fast) => {
        dispatchAction({ type: 'update-default-speed', profile, fast });
      }),
    [dispatchAction]
  );

  const start = useCallback(
    (input: {
      origin: OriaCoreNewConversationDraft['origin'];
      project?: OriaCoreLogicalProject | null;
      profile?: string | null;
    }) => {
      dispatchAction({
        type: 'start',
        draftId: createDraftId(),
        origin: input.origin,
        project: input.project ?? null,
        profile: input.profile ?? null,
        fast: readProfileModelSpeed(input.profile ?? null),
      });
    },
    [dispatchAction]
  );
  const setProject = useCallback(
    (project: OriaCoreLogicalProject | null) => dispatchAction({ type: 'set-project', project }),
    [dispatchAction]
  );
  const setProfile = useCallback(
    (profile: string | null) =>
      dispatchAction({ type: 'set-profile', profile, fast: readProfileModelSpeed(profile) }),
    [dispatchAction]
  );
  const setProfileFromCommand = useCallback(
    (profile: string | null) =>
      dispatchAction({
        type: 'set-profile-command',
        profile,
        fast: readProfileModelSpeed(profile),
      }),
    [dispatchAction]
  );
  const setModelOverride = useCallback(
    (identity: OriaCoreModelIdentity | null) => dispatchAction({ type: 'set-model', identity }),
    [dispatchAction]
  );
  const setCapabilitySelection = useCallback(
    (selection: OriaCoreModelCapabilitySelection) =>
      dispatchAction({ type: 'set-capabilities', selection }),
    [dispatchAction]
  );
  const setText = useCallback(
    (text: SetStateAction<string>) => dispatchAction({ type: 'set-text', text }),
    [dispatchAction]
  );
  const beginSubmission = useCallback(
    (input?: { attachmentPaths?: readonly string[] }): OriaCoreDraftSubmissionSnapshot | null => {
      const draft = stateRef.current.draft;
      if (!isEditable(draft) || draft.text.trim().length === 0) return null;
      const snapshot = Object.defineProperty(
        {
          ...draft,
          phase: 'creating',
          error: null,
          normalizedText: draft.text.trim(),
          attachmentPaths: Object.freeze([...(input?.attachmentPaths ?? [])]),
        },
        'attemptToken',
        {
          value: Symbol('oria-core-new-conversation-attempt'),
          enumerable: false,
          writable: false,
          configurable: false,
        }
      ) as OriaCoreDraftSubmissionSnapshot;
      Object.freeze(snapshot);
      dispatchAction({ type: 'begin-submission', intent: snapshot });
      return snapshot;
    },
    [dispatchAction]
  );
  const markSubmitting = useCallback(
    (snapshot: OriaCoreDraftSubmissionSnapshot): boolean => {
      const current = stateRef.current;
      if (!sameSubmission(current, snapshot) || current.draft?.phase !== 'creating') return false;
      dispatchAction({ type: 'mark-submitting', intent: snapshot });
      return true;
    },
    [dispatchAction]
  );
  const fail = useCallback(
    (snapshot: OriaCoreDraftSubmissionSnapshot, message: string): boolean => {
      if (!canFinishSubmission(stateRef.current, snapshot)) return false;
      dispatchAction({ type: 'fail', snapshot, message });
      return true;
    },
    [dispatchAction]
  );
  const commit = useCallback(
    (snapshot: OriaCoreDraftSubmissionSnapshot): boolean => {
      if (!canFinishSubmission(stateRef.current, snapshot)) return false;
      dispatchAction({ type: 'commit', intent: snapshot });
      return true;
    },
    [dispatchAction]
  );
  const abandon = useCallback(() => dispatchAction({ type: 'abandon' }), [dispatchAction]);
  const isCurrent = useCallback(
    (snapshot: DraftIntent) => sameIntent(stateRef.current.draft, snapshot),
    []
  );

  return useMemo(
    () => ({
      draft: state.draft,
      start,
      setProject,
      setProfile,
      setProfileFromCommand,
      setModelOverride,
      setCapabilitySelection,
      setText,
      beginSubmission,
      markSubmitting,
      fail,
      commit,
      abandon,
      isCurrent,
    }),
    [
      abandon,
      beginSubmission,
      commit,
      fail,
      isCurrent,
      markSubmitting,
      setCapabilitySelection,
      setModelOverride,
      setProfile,
      setProfileFromCommand,
      setProject,
      setText,
      start,
      state.draft,
    ]
  );
}
