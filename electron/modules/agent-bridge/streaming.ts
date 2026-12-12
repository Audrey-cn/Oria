/**
 * Streaming text helpers for progressive renderer updates.
 * Handles sanitization, backfill, and controlled-rate suffix streaming.
 */

import { createStreamingOutputSanitizer } from '../response-policy';
import type { ResponsePolicyMode } from '../response-policy/types';
import { commonPrefixLength, finalStreamStepSize } from './utils';

/**
 * Creates a streaming context that manages the interaction between
 * the raw agent text stream and the sanitized renderer stream.
 */
export function createStreamingContext(
  mode: ResponsePolicyMode,
  sessionId: string,
  sendToRenderer: (channel: string, payload: Record<string, unknown>) => void
) {
  let rendererAccumulatedText = '';
  let pendingTextBackfill: Promise<void> = Promise.resolve();
  let pendingLiveTarget: string | undefined;
  let liveTargetDrain: Promise<void> | undefined;
  const streamSanitizer = createStreamingOutputSanitizer({ mode });

  const sendRendererTextUpdate = (text: string, accumulated: string) => {
    rendererAccumulatedText = accumulated;
    sendToRenderer('agent:delta', {
      sessionId,
      delta: text,
      accumulated,
    });
  };

  const enqueueTextBackfill = (work: () => Promise<void>) => {
    pendingTextBackfill = pendingTextBackfill.then(work, work);
    return pendingTextBackfill;
  };

  const streamRendererSuffix = (targetText: string) => {
    if (!targetText) return;
    if (rendererAccumulatedText === targetText) return;

    if (!targetText.startsWith(rendererAccumulatedText)) {
      const prefixLength = commonPrefixLength(rendererAccumulatedText, targetText);
      const resetText = targetText.slice(0, prefixLength);
      if (resetText !== rendererAccumulatedText) {
        sendRendererTextUpdate('', resetText);
      }
    }

    const delta = targetText.slice(rendererAccumulatedText.length);
    sendRendererTextUpdate(delta, targetText);
  };

  const scheduleLiveTarget = (targetText: string): Promise<void> => {
    pendingLiveTarget = targetText;
    if (!liveTargetDrain) {
      liveTargetDrain = Promise.resolve()
        .then(() => {
          while (pendingLiveTarget !== undefined) {
            const latest = pendingLiveTarget;
            pendingLiveTarget = undefined;
            streamRendererSuffix(latest);
          }
        })
        .finally(() => {
          liveTargetDrain = undefined;
          if (pendingLiveTarget !== undefined) void scheduleLiveTarget(pendingLiveTarget);
        });
    }
    return liveTargetDrain;
  };

  const streamSanitizedBackfill = (text: string, accumulated?: string) => {
    enqueueTextBackfill(async () => {
      if (accumulated !== undefined) {
        const chunk = streamSanitizer.setFull(accumulated);
        if (chunk.accumulated) {
          streamRendererSuffix(chunk.accumulated);
        }
        return;
      }

      let index = 0;
      while (index < text.length) {
        const remaining = text.length - index;
        const step = finalStreamStepSize(remaining);
        const delta = text.slice(index, index + step);
        index += step;
        const chunk = streamSanitizer.pushDelta(delta);
        if (chunk.accumulated) {
          streamRendererSuffix(chunk.accumulated);
        }
      }
    });
  };

  const sendSanitizedStream = (text: string, accumulated?: string) => {
    const chunk =
      accumulated !== undefined
        ? streamSanitizer.setFull(accumulated)
        : streamSanitizer.pushDelta(text);

    if (!chunk.text) return;

    void scheduleLiveTarget(chunk.accumulated);
  };

  /** Wait for all pending backfill promises to resolve. */
  const awaitBackfill = async (): Promise<void> => {
    await pendingTextBackfill;
    while (liveTargetDrain || pendingLiveTarget !== undefined) {
      if (!liveTargetDrain && pendingLiveTarget !== undefined) {
        void scheduleLiveTarget(pendingLiveTarget);
      }
      if (liveTargetDrain) await liveTargetDrain;
    }
  };

  return {
    sendSanitizedStream,
    streamSanitizedBackfill,
    streamRendererSuffix,
    getRendererAccumulatedText: () => rendererAccumulatedText,
    setRendererAccumulatedText: (text: string) => {
      rendererAccumulatedText = text;
    },
    awaitBackfill,
  };
}
