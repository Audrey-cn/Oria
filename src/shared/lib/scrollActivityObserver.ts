const userScrollIntent = new WeakMap<Element, number>();
const scrollTimers = new WeakMap<Element, ReturnType<typeof setTimeout>>();
let initialized = false;

const USER_SCROLL_INTENT_WINDOW_MS = 250;
const SCROLL_IDLE_HIDE_MS = 700;
const SCROLL_KEYS = new Set(['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' ']);

function markUserScrollIntent(event: Event) {
  const now = performance.now();
  // A gesture on a descendant can scroll an ancestor through scroll chaining.
  for (const target of event.composedPath()) {
    if (target instanceof Element) userScrollIntent.set(target, now);
  }
}

function handleKeyDown(event: KeyboardEvent) {
  if (SCROLL_KEYS.has(event.key)) {
    markUserScrollIntent(event);
  }
}

function handleScroll(event: Event) {
  const target = event.target;
  if (!(target instanceof Element)) return;

  // Streaming auto-follow and layout reflows elsewhere must stay quiet.
  const intentAt = userScrollIntent.get(target) ?? -Infinity;
  if (performance.now() - intentAt > USER_SCROLL_INTENT_WINDOW_MS) return;

  target.setAttribute('data-scrolling', 'true');
  clearTimeout(scrollTimers.get(target));
  scrollTimers.set(
    target,
    setTimeout(() => {
      target.setAttribute('data-scrolling', 'false');
      scrollTimers.delete(target);
    }, SCROLL_IDLE_HIDE_MS)
  );
}

export function initScrollActivityObserver() {
  if (initialized) return;
  initialized = true;
  document.addEventListener('wheel', markUserScrollIntent, { capture: true, passive: true });
  document.addEventListener('touchmove', markUserScrollIntent, { capture: true, passive: true });
  document.addEventListener('pointerdown', markUserScrollIntent, { capture: true, passive: true });
  document.addEventListener('keydown', handleKeyDown, { capture: true, passive: true });
  document.addEventListener('scroll', handleScroll, { capture: true, passive: true });
}
