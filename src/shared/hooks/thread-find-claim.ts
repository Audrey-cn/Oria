/**
 * Cooperative claim for Cmd/Ctrl+F between the global page-level find bar
 * (shared/ui/FindInPageBar) and the chat thread find bar. A chat view's
 * MessageList claims the chord while mounted; the page bar yields so the
 * thread find opens instead of the native page find.
 */
let claimCount = 0;

export function isChatThreadFindClaimed(): boolean {
  return claimCount > 0;
}

export function claimChatThreadFind(): () => void {
  claimCount += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    claimCount -= 1;
  };
}

// Window capture listeners run in registration order. Check the live settings
// surface before either listener can schedule a competing focus on the next frame.
export function isSettingsFindClaimed(): boolean {
  return (
    typeof document !== 'undefined' && Boolean(document.querySelector?.('[data-settings-shell]'))
  );
}
