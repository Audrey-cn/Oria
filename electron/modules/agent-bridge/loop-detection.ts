export const LOOP_DETECTION_SOFT_THRESHOLD = 3;
export const LOOP_DETECTION_HARD_THRESHOLD = 5;

export const IGNORED_PARAMS = new Set(['task_progress']);

export interface LoopDetectionState {
  lastToolName: string | null;
  lastToolParams: string | null;
  consecutiveIdenticalToolCount: number;
}

export interface LoopDetectionResult {
  softWarning: boolean;
  hardEscalation: boolean;
}

export function toolCallSignature(params: Partial<Record<string, string>> | undefined): string {
  if (!params) return '{}';
  const keys = Object.keys(params)
    .filter((k) => !IGNORED_PARAMS.has(k))
    .sort();
  return JSON.stringify(params, keys);
}

export function checkRepeatedToolCall(
  state: LoopDetectionState,
  toolName: string,
  currentSignature: string
): LoopDetectionResult {
  if (toolName === state.lastToolName && currentSignature === state.lastToolParams) {
    state.consecutiveIdenticalToolCount++;
  } else {
    state.consecutiveIdenticalToolCount = 1;
  }

  state.lastToolName = toolName;
  state.lastToolParams = currentSignature;

  return {
    softWarning: state.consecutiveIdenticalToolCount === LOOP_DETECTION_SOFT_THRESHOLD,
    hardEscalation: state.consecutiveIdenticalToolCount === LOOP_DETECTION_HARD_THRESHOLD,
  };
}

export function createInitialLoopDetectionState(): LoopDetectionState {
  return {
    lastToolName: null,
    lastToolParams: null,
    consecutiveIdenticalToolCount: 0,
  };
}
