import { useEffect, useRef } from 'react';
import { interceptPreviewClose } from '@/shared/lib/previewCloseInterceptors';

export { registerPreviewCloseInterceptor } from '@/shared/lib/previewCloseInterceptors';

/** Narrow bridge surface this hook needs from `window.electronAPI`. */
export interface PreviewCloseChromeBridge {
  onClosePreviewRequested?: (callback: () => void) => () => void;
  setPreviewShortcutActive?: (active: boolean) => void;
}

/** Renderer-side outcome of an intercepted ⌘W / Ctrl+W chord. */
export type PreviewCloseChromeAction = 'close-preview' | 'close-window';

/**
 * Pure renderer decision (official parity: "the renderer decides
 * tab-vs-window"): an open right-rail preview is closed; with no preview
 * open the OS-standard ⌘W expectation is preserved by closing the window.
 * Extracted so the decision is unit-testable without mounting the hook.
 */
export function resolvePreviewCloseAction(previewOpen: boolean): PreviewCloseChromeAction {
  return previewOpen ? 'close-preview' : 'close-window';
}

export interface UsePreviewCloseChromeOptions {
  /** Right-rail preview is open (rail expanded and a preview showing). */
  previewOpen: boolean;
  /** Close the right-rail preview; invoked while `previewOpen` is true. */
  onClosePreview(): void;
  /** Window-close fallback; defaults to `window.close()`. */
  closeWindow?(): void;
  /** Test seam: alternate bridge (defaults to `window.electronAPI`). */
  bridge?: PreviewCloseChromeBridge;
}

function defaultCloseWindow(): void {
  window.close();
}

/**
 * Renderer half of the F9 preview chrome pair (official Hermes Desktop
 * parity). Subscribes to main's ⌘W / Ctrl+W close request once on mount and
 * routes it through {@link resolvePreviewCloseAction}; also reports
 * `setPreviewShortcutActive` whenever the preview opens/closes (official
 * renderer parity — the main-side flag is vestigial upstream, kept for
 * surface parity). Missing bridge surfaces fail closed: no shortcut routing,
 * no crash.
 */
export function usePreviewCloseChrome({
  previewOpen,
  onClosePreview,
  closeWindow,
  bridge,
}: UsePreviewCloseChromeOptions): void {
  const previewOpenRef = useRef(previewOpen);
  const onClosePreviewRef = useRef(onClosePreview);
  const closeWindowRef = useRef(closeWindow);

  useEffect(() => {
    previewOpenRef.current = previewOpen;
  }, [previewOpen]);
  useEffect(() => {
    onClosePreviewRef.current = onClosePreview;
  }, [onClosePreview]);
  useEffect(() => {
    closeWindowRef.current = closeWindow;
  }, [closeWindow]);

  useEffect(() => {
    const api = bridge ?? (typeof window !== 'undefined' ? window.electronAPI : undefined);
    // Bind the narrowed member once so the narrowed type survives the
    // subscription closure below.
    const onClosePreviewRequested = api?.onClosePreviewRequested;
    if (!onClosePreviewRequested) return;

    const unsubscribe = onClosePreviewRequested(() => {
      if (interceptPreviewClose()) return;
      if (resolvePreviewCloseAction(previewOpenRef.current) === 'close-preview') {
        onClosePreviewRef.current();
      } else {
        (closeWindowRef.current ?? defaultCloseWindow)();
      }
    });

    return unsubscribe;
  }, [bridge]);

  useEffect(() => {
    const api = bridge ?? (typeof window !== 'undefined' ? window.electronAPI : undefined);
    api?.setPreviewShortcutActive?.(previewOpen);
  }, [bridge, previewOpen]);
}
