import { useCallback, useEffect, useState, type RefObject } from 'react';

export interface MessageSelectionOverlayState {
  text: string;
  messageId: string;
  top: number;
  left: number;
}

interface UseMessageSelectionOverlayOptions {
  scrollRef: RefObject<HTMLElement | null>;
  messageCount: number;
  sessionId: string;
  onAddSelectedText?: (text: string, messageId: string) => void;
  onSelectionApplied?: () => void;
}

function nodeToElement(node: Node | null) {
  if (!node) return null;
  return node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement;
}

export function useMessageSelectionOverlay({
  scrollRef,
  messageCount,
  sessionId,
  onAddSelectedText,
  onSelectionApplied,
}: UseMessageSelectionOverlayOptions) {
  const [selectionOverlay, setSelectionOverlay] = useState<MessageSelectionOverlayState | null>(
    null
  );

  const clearSelectionOverlay = useCallback(() => {
    setSelectionOverlay(null);
  }, []);

  const updateSelectionOverlay = useCallback(() => {
    if (!onAddSelectedText) {
      setSelectionOverlay(null);
      return;
    }

    const element = scrollRef.current;
    const selection = window.getSelection();
    if (!element || !selection || selection.rangeCount === 0 || selection.isCollapsed) {
      setSelectionOverlay(null);
      return;
    }

    const selectedText = selection.toString().trim();
    if (!selectedText) {
      setSelectionOverlay(null);
      return;
    }

    const anchorMessage = nodeToElement(selection.anchorNode)?.closest<HTMLElement>(
      '[data-message-id]'
    );
    const focusMessage = nodeToElement(selection.focusNode)?.closest<HTMLElement>(
      '[data-message-id]'
    );
    if (
      !anchorMessage ||
      anchorMessage !== focusMessage ||
      anchorMessage.dataset.messageRole !== 'assistant' ||
      !element.contains(anchorMessage)
    ) {
      setSelectionOverlay(null);
      return;
    }

    const range = selection.getRangeAt(0);
    const rangeRect = range.getBoundingClientRect();
    const firstRect = range.getClientRects()[0];
    const rect = rangeRect.width > 0 && rangeRect.height > 0 ? rangeRect : firstRect;
    if (!rect) {
      setSelectionOverlay(null);
      return;
    }

    const scrollRect = element.getBoundingClientRect();
    const rawLeft = rect.left - scrollRect.left + element.scrollLeft + rect.width / 2;
    const rawTop = rect.top - scrollRect.top + element.scrollTop - 10;
    const minLeft = element.scrollLeft + 72;
    const maxLeft = element.scrollLeft + element.clientWidth - 72;
    const minTop = element.scrollTop + 40;

    setSelectionOverlay({
      text: selectedText,
      messageId: anchorMessage.dataset.messageId ?? '',
      top: Math.max(minTop, rawTop),
      left: Math.min(Math.max(rawLeft, minLeft), maxLeft),
    });
  }, [onAddSelectedText, scrollRef]);

  const scheduleSelectionOverlayUpdate = useCallback(() => {
    window.requestAnimationFrame(updateSelectionOverlay);
  }, [updateSelectionOverlay]);

  const handleAddSelectedText = useCallback(() => {
    if (!selectionOverlay) return;
    onAddSelectedText?.(selectionOverlay.text, selectionOverlay.messageId);
    setSelectionOverlay(null);
    window.getSelection()?.removeAllRanges();
    onSelectionApplied?.();
  }, [onAddSelectedText, onSelectionApplied, selectionOverlay]);

  useEffect(() => {
    setSelectionOverlay(null);
  }, [messageCount, sessionId]);

  return {
    selectionOverlay,
    clearSelectionOverlay,
    scheduleSelectionOverlayUpdate,
    handleAddSelectedText,
  };
}
