import { useRef, type KeyboardEvent, type RefObject } from 'react';

const toggleSelector = '.bot-header-identity, [data-bot-drawer-toggle]';
const outsideControls = `${toggleSelector}, .bot-composer`;

/** Keep focus in the composer on Escape, or return from the drawer to its actual opener. */
export function useBotDrawerFocus(
  open: boolean,
  composing: RefObject<boolean>,
  requestClose: () => void
) {
  const fallback = useRef<HTMLButtonElement>(null);
  const opener = useRef<HTMLButtonElement | null>(null);

  function onKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (
      !open ||
      event.key !== 'Escape' ||
      event.defaultPrevented ||
      event.nativeEvent.isComposing ||
      event.nativeEvent.keyCode === 229 ||
      composing.current ||
      !(event.target instanceof HTMLElement) ||
      !event.currentTarget.contains(event.target) ||
      !event.target.closest(outsideControls)
    )
      return;
    event.preventDefault();
    event.stopPropagation();
    requestClose();
  }

  function restoreFocus() {
    // A discard dialog restores its own opener when it unmounts.
    const restore = () => {
      if (document.activeElement?.closest(outsideControls)) return;
      (opener.current?.isConnected ? opener.current : fallback.current)?.focus();
    };
    if (document.activeElement?.closest('[role="alertdialog"]')) queueMicrotask(restore);
    else restore();
  }

  return { fallback, opener, onKeyDown, restoreFocus };
}
