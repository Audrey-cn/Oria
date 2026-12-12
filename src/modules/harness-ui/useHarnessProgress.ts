import { useCallback, useEffect, useState } from 'react';
import type { HarnessFocusEvent, HarnessQuestionEvent, HarnessStepsEvent } from './types';

export interface HarnessProgressState {
  focus: HarnessFocusEvent | null;
  steps: HarnessStepsEvent | null;
  pendingQuestion: HarnessQuestionEvent | null;
  clearQuestion: () => void;
  clearProgress: () => void;
}

const emptyProgress = { focus: null, steps: null, pendingQuestion: null };
type Progress = Pick<HarnessProgressState, 'focus' | 'steps' | 'pendingQuestion'>;
type SessionProgress = Progress & { sessionId: string | null | undefined };
type ProgressListener<T> = (event: T, sessionId?: string) => void;

export function useHarnessProgress(activeSessionId?: string | null): HarnessProgressState {
  const [progress, setProgress] = useState<SessionProgress>({
    sessionId: activeSessionId,
    ...emptyProgress,
  });

  // Reset before children render so the previous session's question is never actionable.
  if (progress.sessionId !== activeSessionId) {
    setProgress({ sessionId: activeSessionId, ...emptyProgress });
  }

  useEffect(() => {
    const api = (
      window as unknown as {
        electronAPI?: {
          harnessProgress?: {
            onFocus: (cb: ProgressListener<HarnessFocusEvent>) => () => void;
            onSteps: (cb: ProgressListener<HarnessStepsEvent>) => () => void;
            onQuestion: (cb: ProgressListener<HarnessQuestionEvent>) => () => void;
          };
        };
      }
    ).electronAPI?.harnessProgress;
    if (!api) return undefined;

    const update = (next: Partial<Progress>, sessionId: string | undefined) => {
      setProgress((current) =>
        current.sessionId === undefined || (sessionId && current.sessionId === sessionId)
          ? { ...current, ...next }
          : current
      );
    };
    const unsubFocus = api.onFocus((focus, sessionId) => update({ focus }, sessionId));
    const unsubSteps = api.onSteps((steps, sessionId) => update({ steps }, sessionId));
    const unsubQuestion = api.onQuestion((pendingQuestion, sessionId) =>
      update({ pendingQuestion }, sessionId)
    );

    return () => {
      unsubFocus();
      unsubSteps();
      unsubQuestion();
    };
  }, []);

  const clearQuestion = useCallback(
    () => setProgress((current) => ({ ...current, pendingQuestion: null })),
    []
  );
  const clearProgress = useCallback(
    () => setProgress((current) => ({ ...current, focus: null, steps: null })),
    []
  );

  const { focus, steps, pendingQuestion } =
    progress.sessionId === activeSessionId ? progress : emptyProgress;
  return { focus, steps, pendingQuestion, clearQuestion, clearProgress };
}
