import type {
  CompanionChiefPrompt,
  CompanionConversationMessage,
  CompanionMissionSnapshot,
  CompanionTargetRef,
  CompanionTargetSummary,
  CompanionTurnState,
} from '../../../../electron/shared/companion';

import { COMPANION_IMAGE_DATA_URL_LIMIT } from '../../../../electron/shared/companion';
import type { getBotAppearance } from './botAppearance';

export function desktopCompanionAppearance(
  appearance: ReturnType<typeof getBotAppearance>,
  name?: string
) {
  return {
    name: (name || appearance.displayName || 'Oria').slice(0, 128),
    silhouette: appearance.persona,
    accentColor: appearance.palette.accent,
    paletteName: appearance.palette.name,
    photoDataUrl:
      appearance.photoDataUrl && appearance.photoDataUrl.length <= COMPANION_IMAGE_DATA_URL_LIMIT
        ? appearance.photoDataUrl
        : undefined,
  };
}

export interface ChiefCompanionState extends Pick<
  CompanionMissionSnapshot,
  | 'targets'
  | 'activeTargetId'
  | 'activeTargetConversation'
  | 'activeTargetTurnState'
  | 'activeTargetSessionId'
> {
  sessionId?: string;
  conversation: CompanionConversationMessage[];
  turnState: CompanionTurnState;
}

type ChiefHandlers = {
  ready: boolean;
  selectTarget(target: CompanionTargetRef): void;
  submitChiefPrompt(input: CompanionChiefPrompt, signal?: AbortSignal): Promise<boolean>;
  cancelChiefPrompt(sessionId?: string, target?: CompanionTargetRef): Promise<boolean>;
  focusChiefBot(): void;
};

let state: ChiefCompanionState | undefined;
let handlers: ChiefHandlers | undefined;
let pendingFocus = false;
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((listener) => listener());

export function subscribeChiefCompanion(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export const getChiefCompanionState = () => state;
export const isChiefPromptReady = () => handlers?.ready ?? false;

function equalTarget(a: CompanionTargetSummary, b: CompanionTargetSummary) {
  return (
    a.id === b.id &&
    a.name === b.name &&
    a.memberCount === b.memberCount &&
    a.memberTargetIds?.length === b.memberTargetIds?.length &&
    (a.memberTargetIds ?? []).every((id, index) => id === b.memberTargetIds?.[index]) &&
    (a.memberSilhouettes?.join(',') ?? '') === (b.memberSilhouettes?.join(',') ?? '') &&
    a.running === b.running &&
    a.unread === b.unread &&
    a.appearance?.name === b.appearance?.name &&
    a.appearance?.silhouette === b.appearance?.silhouette &&
    a.appearance?.accentColor === b.appearance?.accentColor &&
    a.appearance?.paletteName === b.appearance?.paletteName &&
    a.appearance?.photoDataUrl === b.appearance?.photoDataUrl
  );
}

export function publishChiefCompanionState(next: ChiefCompanionState) {
  const previous = state;
  const previousTargets = previous?.targets;
  if (
    previous &&
    next.sessionId === previous.sessionId &&
    next.conversation === previous.conversation &&
    next.turnState === previous.turnState &&
    next.activeTargetId === previous.activeTargetId &&
    next.activeTargetSessionId === previous.activeTargetSessionId &&
    next.activeTargetConversation === previous.activeTargetConversation &&
    next.activeTargetTurnState === previous.activeTargetTurnState &&
    next.targets?.length === previousTargets?.length &&
    (!previousTargets ||
      next.targets?.every((target, index) => equalTarget(target, previousTargets[index])))
  )
    return;
  state = next;
  notify();
}

export function registerChiefCompanion(next: ChiefHandlers) {
  handlers = next;
  if (pendingFocus && next.ready) {
    pendingFocus = false;
    next.focusChiefBot();
  }
  notify();
  return () => {
    if (handlers !== next) return;
    handlers = undefined;
    state = undefined;
    notify();
  };
}

export function selectCompanionTarget(target: CompanionTargetRef) {
  handlers?.selectTarget(target);
}

export function submitChiefPrompt(
  input: CompanionChiefPrompt,
  signal?: AbortSignal
): Promise<boolean> {
  return handlers?.ready ? handlers.submitChiefPrompt(input, signal) : Promise.resolve(false);
}

export function cancelChiefPrompt(
  sessionId?: string,
  target?: CompanionTargetRef
): Promise<boolean> {
  return handlers?.cancelChiefPrompt(sessionId, target) ?? Promise.resolve(false);
}

export function focusChiefBot() {
  if (handlers?.ready) handlers.focusChiefBot();
  else pendingFocus = true;
}

export function cancelChiefBotFocus() {
  pendingFocus = false;
}
