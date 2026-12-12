import { useCallback, useMemo } from 'react';
import type { ChatMessage } from '../../../entities/session';

export const MESSAGE_WINDOWING_MIN_COUNT = 80;

const ESTIMATED_ROW_HEIGHT = 168;
/* B5-5（契约 2026-08-29-thread-batch5 §1.3）：Codex 轮间距 gap-6 = 24px。 */
const ROW_GAP = 24;
const OVERSCAN_PX = 960;

interface UseMessageWindowingParams {
  enabled: boolean;
  measurementVersion: number;
  messages: ChatMessage[];
  rowHeights: Record<string, number>;
  scrollTop: number;
  viewportHeight: number;
  suppressedMessageIds?: ReadonlySet<string>;
}

export interface WindowedMessageRow {
  index: number;
  message: ChatMessage;
  offsetTop: number;
}

export function useMessageWindowing({
  enabled,
  measurementVersion,
  messages,
  rowHeights,
  scrollTop,
  viewportHeight,
  suppressedMessageIds,
}: UseMessageWindowingParams) {
  const layout = useMemo(() => {
    void measurementVersion;

    let totalHeight = 0;
    let visibleCount = 0;
    const offsets = messages.map((message) => {
      if (suppressedMessageIds?.has(message.id)) {
        return totalHeight;
      }
      if (visibleCount > 0) {
        totalHeight += ROW_GAP;
      }
      const offset = totalHeight;
      totalHeight += rowHeights[message.id] ?? ESTIMATED_ROW_HEIGHT;
      visibleCount += 1;
      return offset;
    });

    if (!enabled || viewportHeight <= 0) {
      return {
        enabled: false,
        offsets,
        rows: messages.map((message, index) => ({
          index,
          message,
          offsetTop: offsets[index] ?? 0,
        })),
        totalHeight,
      };
    }

    const startBoundary = Math.max(0, scrollTop - OVERSCAN_PX);
    const endBoundary = scrollTop + viewportHeight + OVERSCAN_PX;
    const rows: WindowedMessageRow[] = [];

    for (let index = 0; index < messages.length; index += 1) {
      const message = messages[index];
      if (suppressedMessageIds?.has(message.id)) continue;
      const offsetTop = offsets[index] ?? 0;
      const rowHeight = rowHeights[message.id] ?? ESTIMATED_ROW_HEIGHT;
      const rowBottom = offsetTop + rowHeight;

      if (rowBottom < startBoundary) continue;
      if (offsetTop > endBoundary) break;

      rows.push({ index, message, offsetTop });
    }

    return {
      enabled: true,
      offsets,
      rows,
      totalHeight,
    };
  }, [
    enabled,
    measurementVersion,
    messages,
    rowHeights,
    scrollTop,
    suppressedMessageIds,
    viewportHeight,
  ]);

  const getOffsetForMessage = useCallback(
    (messageId: string) => {
      const index = messages.findIndex((message) => message.id === messageId);
      if (index < 0) return undefined;
      return layout.offsets[index] ?? 0;
    },
    [layout.offsets, messages]
  );

  return {
    getOffsetForMessage,
    ...layout,
  };
}
