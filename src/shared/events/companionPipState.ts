// Only presentation metadata crosses between the drawer and PiP. The viewer
// retrieves its socket capability and credentials through the sandbox bridge.
export type CompanionPipState =
  | { active: false }
  | {
      active: true;
      targetLabel: string;
      endpointKey: string;
      title: string;
      manual?: true;
      running?: boolean;
    };

let snapshot: CompanionPipState = { active: false };
let dismissPinned: (() => void) | undefined;
const listeners = new Set<() => void>();

export function emitCompanionPipState(next: CompanionPipState, onDismiss?: () => void) {
  snapshot = next;
  dismissPinned = onDismiss;
  listeners.forEach((listener) => listener());
}

export function dismissCompanionPip(expected: CompanionPipState) {
  if (snapshot === expected) dismissPinned?.();
}

export const getCompanionPipState = () => snapshot;
export function subscribeCompanionPipState(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
