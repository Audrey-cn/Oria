/** Only the main renderer warms other surfaces. Detached threads share the preload API. */
export function isMainWorkspaceWindow(): boolean {
  if (typeof window === 'undefined') return false;
  const type = new URLSearchParams(window.location?.search).get('windowType');
  return !type || type === 'main';
}
