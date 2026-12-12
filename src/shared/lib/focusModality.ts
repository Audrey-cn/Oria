const navigationKeys = new Set([
  'Tab',
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  'Home',
  'End',
  'PageUp',
  'PageDown',
]);

export function installFocusModalityTracker() {
  const { dataset } = document.documentElement;
  const controller = new AbortController();
  const { signal } = controller;
  const setPointerModality = () => {
    dataset.focusModality = 'pointer';
  };

  setPointerModality();
  window.addEventListener(
    'keydown',
    (event) => {
      if (navigationKeys.has(event.key)) dataset.focusModality = 'keyboard';
    },
    { capture: true, signal }
  );
  for (const event of ['pointerdown', 'mousedown', 'touchstart']) {
    window.addEventListener(event, setPointerModality, { capture: true, passive: true, signal });
  }
  // Chromium can restore focus to a control when the application window reactivates.
  window.addEventListener('focus', setPointerModality, { signal });

  return () => controller.abort();
}
