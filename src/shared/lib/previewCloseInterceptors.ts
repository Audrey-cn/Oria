/** Renderer's modal stack for the main process's window-close shortcut. */
type CloseInterceptor = () => boolean;
const interceptors = new Set<CloseInterceptor>();

export function registerPreviewCloseInterceptor(intercept: CloseInterceptor): () => void {
  // Each registration owns its place even if the same callback is registered twice.
  const entry = () => intercept();
  interceptors.add(entry);
  return () => {
    interceptors.delete(entry);
  };
}

export function interceptPreviewClose(): boolean {
  return [...interceptors].reverse().some((entry) => interceptors.has(entry) && entry());
}
