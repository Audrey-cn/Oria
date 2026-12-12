import { useCallback, useEffect, useMemo, useRef, useState, type MutableRefObject } from 'react';
import type { MessageSource } from '../../../entities/session';
import { useChatStore } from '../../../stores/useChatStore';

interface StreamingState {
  isStreaming: boolean;
  accumulatedText: string;
  error: string | null;
  source?: MessageSource;
}

export function useStreaming(sessionId: string) {
  const emptyState = useMemo<StreamingState>(
    () => ({
      isStreaming: false,
      accumulatedText: '',
      error: null,
    }),
    []
  );
  const [stateBySession, setStateBySession] = useState<Record<string, StreamingState>>({});
  const accumulatedTextRef = useRef<Record<string, string>>({});
  const activeRunIdRef = useRef<Record<string, string | undefined>>({});

  const startStreaming = useCallback(() => {
    if (!sessionId) return;

    accumulatedTextRef.current[sessionId] = '';
    setStateBySession((current) => ({
      ...current,
      [sessionId]: {
        isStreaming: true,
        accumulatedText: '',
        error: null,
      },
    }));
  }, [sessionId]);

  const stopStreaming = useCallback(() => {
    if (!sessionId) return;

    setStateBySession((current) => ({
      ...current,
      [sessionId]: {
        ...(current[sessionId] ?? emptyState),
        isStreaming: false,
      },
    }));
  }, [emptyState, sessionId]);

  useEffect(() => {
    if (!sessionId) return;
    setStateBySession((current) => {
      const currentState = current[sessionId];
      if (!currentState?.isStreaming && !currentState?.accumulatedText && !currentState?.error) {
        return current;
      }

      return current;
    });
  }, [sessionId]);

  useEffect(() => {
    const api = window.electronAPI?.agent;
    if (!api) return;

    let animationFrame: number | null = null;
    const pendingAccumulatedText = new Map<string, string>();

    const clearPendingText = () => {
      if (animationFrame !== null) {
        window.cancelAnimationFrame(animationFrame);
        animationFrame = null;
      }
      pendingAccumulatedText.clear();
    };

    const flushPendingText = () => {
      animationFrame = null;
      const updates = Array.from(pendingAccumulatedText.entries());
      pendingAccumulatedText.clear();
      if (updates.length === 0) return;

      setStateBySession((current) => {
        let changed = false;
        const next = { ...current };

        for (const [targetSessionId, nextText] of updates) {
          const previous = next[targetSessionId] ?? emptyState;
          if (
            previous.isStreaming &&
            previous.accumulatedText === nextText &&
            previous.error === null
          ) {
            continue;
          }

          next[targetSessionId] = {
            ...previous,
            isStreaming: true,
            accumulatedText: nextText,
            error: null,
          };
          changed = true;
        }

        return changed ? next : current;
      });
    };

    const onStart = (data: { sessionId: string; runId?: string; source?: MessageSource }) => {
      if (!data.sessionId) return;
      pendingAccumulatedText.delete(data.sessionId);
      // Sync to useChatStore so it's the single source of truth for streaming state.
      useChatStore.getState().setSending(true);
      setStateBySession((current) => ({
        ...current,
        [data.sessionId]: startStreamingState({
          previous: current[data.sessionId],
          runId: (data as { runId?: string }).runId,
          source: data.source,
          accumulatedTextRef,
          activeRunIdRef,
          sessionId: data.sessionId,
        }),
      }));
    };

    const onDelta = (data: {
      sessionId: string;
      delta?: string;
      accumulated?: string;
      text?: string;
    }) => {
      if (!data.sessionId) return;

      const deltaText = data.delta ?? data.text ?? '';
      const nextText =
        data.accumulated ?? `${accumulatedTextRef.current[data.sessionId] ?? ''}${deltaText}`;
      accumulatedTextRef.current[data.sessionId] = nextText;
      pendingAccumulatedText.set(data.sessionId, nextText);
      if (animationFrame === null) {
        animationFrame = window.requestAnimationFrame(flushPendingText);
      }
    };

    const onFinish = (data: { sessionId: string; content?: string; source?: MessageSource }) => {
      if (!data.sessionId) return;

      pendingAccumulatedText.delete(data.sessionId);
      // Sync to useChatStore.
      useChatStore.getState().setSending(false);
      const finalText = resolveFinishedStreamingText(
        data.content,
        accumulatedTextRef.current[data.sessionId] ?? ''
      );
      accumulatedTextRef.current[data.sessionId] = finalText;
      setStateBySession((current) => ({
        ...current,
        [data.sessionId]: {
          ...(current[data.sessionId] ?? emptyState),
          isStreaming: false,
          accumulatedText: finalText,
          error: null,
          source: data.source,
        },
      }));
    };

    const onError = (data: { sessionId: string; error: string }) => {
      if (!data.sessionId) return;

      pendingAccumulatedText.delete(data.sessionId);
      // Sync to useChatStore.
      useChatStore.getState().setSending(false);
      setStateBySession((current) => ({
        ...current,
        [data.sessionId]: {
          ...(current[data.sessionId] ?? emptyState),
          isStreaming: false,
          error: data.error,
        },
      }));
    };

    const unsubStart = api.onStart?.(onStart) ?? (() => {});
    const unsubDelta = api.onDelta?.(onDelta) ?? (() => {});
    const unsubFinish = api.onFinish?.(onFinish) ?? (() => {});
    const unsubError = api.onError?.(onError) ?? (() => {});

    return () => {
      clearPendingText();
      unsubStart();
      unsubDelta();
      unsubFinish();
      unsubError();
    };
  }, [emptyState]);

  return {
    ...(sessionId ? (stateBySession[sessionId] ?? emptyState) : emptyState),
    startStreaming,
    stopStreaming,
  };
}

interface StartStreamingStateInput {
  activeRunIdRef: MutableRefObject<Record<string, string | undefined>>;
  accumulatedTextRef: MutableRefObject<Record<string, string>>;
  previous?: StreamingState;
  runId?: string;
  sessionId: string;
  source?: MessageSource;
}

export function startStreamingState({
  activeRunIdRef,
  accumulatedTextRef,
  previous,
  runId,
  sessionId,
  source,
}: StartStreamingStateInput): StreamingState {
  const previousRunId = activeRunIdRef.current[sessionId];
  const sameRun = runId ? previousRunId === runId : Boolean(previous?.isStreaming);
  const shouldPreserveText = sameRun && Boolean(previous?.accumulatedText);

  if (!shouldPreserveText) {
    accumulatedTextRef.current[sessionId] = '';
  }

  activeRunIdRef.current[sessionId] = runId ?? previousRunId;

  return {
    isStreaming: true,
    accumulatedText: shouldPreserveText ? (previous?.accumulatedText ?? '') : '',
    error: null,
    source: source ?? previous?.source,
  };
}

/** Prefer the canonical finish payload, but never discard already-rendered text. */
export function resolveFinishedStreamingText(content?: string, accumulated = ''): string {
  return content && content.length > 0 ? content : accumulated;
}
