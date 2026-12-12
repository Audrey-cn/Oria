import {
  useContext,
  useLayoutEffect,
  useId,
  useRef,
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { i18n } from '@/shared/i18n';
import { registerPreviewCloseInterceptor } from '@/shared/lib/previewCloseInterceptors';
import { BotSurfaceVisibleContext } from './BotSurfaceVisibleContext';
import './bot-modals.css';
import '../../../shared/ui/form-controls.css';

export interface BotGlassModalProps {
  title: string;
  onClose: () => void;
  children: ReactNode;
  busy?: boolean;
  role?: 'dialog' | 'alertdialog';
  /** Extra surface class, e.g. a wider inbox variant. */
  className?: string;
}

// Portals are direct children of body. A tunnel can disappear while its
// credential prompt is still open, so track the native dialog's removal too.
function subscribeModalHost(notify: () => void) {
  const observer = new MutationObserver(notify);
  observer.observe(document.body, { childList: true });
  return () => observer.disconnect();
}
function getModalHost() {
  return document.querySelector('dialog[open][data-bot-modal-host]') ?? document.body;
}

const focusableSelector =
  'button:not(:disabled), input:not(:disabled):not([type="hidden"]), select:not(:disabled), textarea:not(:disabled), a[href], details > summary:first-of-type, [tabindex]:not([tabindex="-1"])';

export function BotGlassModal({
  title,
  onClose,
  children,
  busy = false,
  role = 'dialog',
  className,
}: BotGlassModalProps) {
  const isVisible = useContext(BotSurfaceVisibleContext);
  const titleId = useId();
  const dialogRef = useRef<HTMLElement>(null);
  const closeRef = useRef(onClose);
  const busyRef = useRef(busy);
  closeRef.current = onClose;
  busyRef.current = busy;

  // A native takeover makes the rest of the document inert. Keep a credential
  // prompt opened from that desktop inside the same browser top layer.
  const portalTarget = useSyncExternalStore(subscribeModalHost, getModalHost);
  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (!isVisible || !dialog) return;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const topmost = () =>
      Array.from(portalTarget.querySelectorAll(':scope > .bot-modal-backdrop:not([inert])')).at(
        -1
      ) === dialog.parentElement;
    const focusable = () =>
      Array.from(dialog.querySelectorAll<HTMLElement>(focusableSelector)).filter(
        (element) =>
          element.tabIndex >= 0 &&
          !element.matches(':disabled') &&
          !element.closest('[hidden], [inert], details:not([open]) > :not(summary:first-of-type)')
      );
    const focusFirst = () => {
      if (!topmost()) return;
      const elements = focusable();
      const preferred = elements.find((element) => element.hasAttribute('data-modal-autofocus'));
      (preferred ?? elements[0] ?? dialog).focus();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (!topmost()) return;
      if (event.key === 'Escape' && !event.isComposing) {
        event.preventDefault();
        event.stopPropagation();
        if (!busyRef.current) closeRef.current();
      }
      if (event.key !== 'Tab') return;
      const elements = focusable();
      const first = elements[0];
      const last = elements.at(-1);
      if (!first || !last) {
        event.preventDefault();
        dialog.focus();
      } else if (
        event.shiftKey &&
        (document.activeElement === first || document.activeElement === dialog)
      ) {
        event.preventDefault();
        last.focus();
      } else if (
        !event.shiftKey &&
        (document.activeElement === last || !dialog.contains(document.activeElement))
      ) {
        event.preventDefault();
        first.focus();
      }
    };
    const onFocusIn = (event: FocusEvent) => {
      if (event.target instanceof Node && !dialog.contains(event.target)) focusFirst();
    };
    const unregisterClose = registerPreviewCloseInterceptor(() => {
      if (!busyRef.current) closeRef.current();
      return true;
    });
    // The desktop captures Escape on document before noVNC. Its nested prompt
    // gets the first chance to dismiss while preserving IME composition.
    const onNestedEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      onKeyDown(event);
    };
    if (portalTarget !== document.body) window.addEventListener('keydown', onNestedEscape, true);
    focusFirst();
    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('focusin', onFocusIn);
    return () => {
      unregisterClose();
      window.removeEventListener('keydown', onNestedEscape, true);
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('focusin', onFocusIn);
      if (opener?.isConnected) opener.focus();
    };
  }, [isVisible, portalTarget]);

  return createPortal(
    <div
      className="bot-modal-backdrop"
      style={isVisible ? undefined : { display: 'none' }}
      aria-hidden={!isVisible}
      inert={!isVisible}
      onClick={(event) => {
        if (event.target === event.currentTarget && !busy) onClose();
      }}
    >
      <section
        ref={dialogRef}
        role={role}
        aria-modal="true"
        aria-labelledby={titleId}
        aria-busy={busy || undefined}
        className={className ? `bot-glass-modal ${className}` : 'bot-glass-modal'}
        tabIndex={-1}
      >
        <div className="bot-modal-heading">
          <h2 id={titleId}>{title}</h2>
          <button
            type="button"
            className="bot-modal-close"
            aria-label={i18n.t('common.close')}
            onClick={onClose}
            disabled={busy}
          >
            <X size={18} aria-hidden="true" />
          </button>
        </div>
        <div className="bot-modal-content">{children}</div>
      </section>
    </div>,
    portalTarget
  );
}
