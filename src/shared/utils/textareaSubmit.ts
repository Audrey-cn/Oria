export interface MultilineSubmitEvent {
  key: string;
  shiftKey: boolean;
  ctrlKey?: boolean;
  metaKey?: boolean;
  isComposing?: boolean;
  nativeEvent?: {
    isComposing?: boolean;
  };
}

export type ComposerTurnIntent = 'none' | 'newline' | 'submit' | 'steer';

interface ComposerTurnState {
  isResponding: boolean;
  isLocalComposerCommand: boolean;
}

export function resolveComposerTurnIntent(
  event: MultilineSubmitEvent,
  state: ComposerTurnState
): ComposerTurnIntent {
  if (event.key !== 'Enter') return 'none';
  if (event.isComposing || event.nativeEvent?.isComposing) return 'none';
  if (event.shiftKey) return 'newline';
  if (state.isLocalComposerCommand) return 'submit';
  if (state.isResponding && (event.metaKey || event.ctrlKey)) return 'steer';
  return 'submit';
}

export function shouldSubmitMultilineInput(event: MultilineSubmitEvent): boolean {
  if (event.key !== 'Enter') return false;
  if (event.shiftKey) return false;
  if (event.isComposing || event.nativeEvent?.isComposing) return false;
  return true;
}
