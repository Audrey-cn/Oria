import { useEffect, useRef } from 'react';

export interface EscapeDismissLayer {
  enabled?: boolean;
  onDismiss: () => void;
  shouldDismiss?: (event: KeyboardEvent) => boolean;
  priority?: number;
}

interface RegisteredLayer extends Required<Omit<EscapeDismissLayer, 'shouldDismiss'>> {
  shouldDismiss?: EscapeDismissLayer['shouldDismiss'];
  order: number;
}

export interface EscapeDismissStack {
  handleKeyDown: (event: KeyboardEvent) => boolean;
  register: (layer: EscapeDismissLayer) => () => void;
}

export function createEscapeDismissStack(): EscapeDismissStack {
  let order = 0;
  const layers = new Set<RegisteredLayer>();

  return {
    register(layer) {
      const registered: RegisteredLayer = {
        enabled: layer.enabled !== false,
        onDismiss: layer.onDismiss,
        shouldDismiss: layer.shouldDismiss,
        priority: layer.priority ?? 0,
        order: ++order,
      };
      layers.add(registered);
      return () => layers.delete(registered);
    },
    handleKeyDown(event) {
      if (event.key !== 'Escape') return false;

      let topmost: RegisteredLayer | undefined;
      for (const layer of layers) {
        if (
          layer.enabled &&
          (!topmost ||
            layer.priority > topmost.priority ||
            (layer.priority === topmost.priority && layer.order > topmost.order))
        ) {
          topmost = layer;
        }
      }

      if (!topmost || topmost.shouldDismiss?.(event) === false) return false;

      event.preventDefault();
      event.stopImmediatePropagation();
      topmost.onDismiss();
      return true;
    },
  };
}

const escapeDismissStack = createEscapeDismissStack();
let listenerCount = 0;
let listeningDocument: Document | null = null;

function subscribeToEscapeDismissals() {
  if (typeof document === 'undefined') return () => undefined;

  if (!listeningDocument) {
    listeningDocument = document;
    listeningDocument.addEventListener('keydown', escapeDismissStack.handleKeyDown, true);
  }
  listenerCount += 1;

  return () => {
    listenerCount -= 1;
    if (listenerCount === 0 && listeningDocument) {
      listeningDocument.removeEventListener('keydown', escapeDismissStack.handleKeyDown, true);
      listeningDocument = null;
    }
  };
}

/**
 * Registers an overlay with the application-wide Escape stack. The topmost
 * enabled layer (highest priority, then latest registration) is the only one
 * allowed to react to a key press.
 */
export function useEscapeDismissLayer({
  enabled,
  onDismiss,
  shouldDismiss,
  priority = 0,
}: EscapeDismissLayer): void {
  const onDismissRef = useRef(onDismiss);
  const shouldDismissRef = useRef(shouldDismiss);

  useEffect(() => {
    onDismissRef.current = onDismiss;
    shouldDismissRef.current = shouldDismiss;
  }, [onDismiss, shouldDismiss]);

  useEffect(() => {
    if (!enabled) return;

    const unregister = escapeDismissStack.register({
      enabled,
      onDismiss: () => onDismissRef.current(),
      shouldDismiss: (event) => shouldDismissRef.current?.(event) ?? true,
      priority,
    });
    const unsubscribe = subscribeToEscapeDismissals();
    return () => {
      unregister();
      unsubscribe();
    };
  }, [enabled, priority]);
}
