// A settings import may be requested by the splash, an open handler and
// React.lazy at the same time. Share one promise (especially under file://)
// and expose its result synchronously so a warm first render never suspends.
export function createSettingsModuleLoader<T>(load: () => Promise<T>) {
  let pending: Promise<T> | undefined;
  let resolved: T | undefined;
  const preload = () =>
    (pending ??= load().then(
      (module) => {
        resolved = module;
        return module;
      },
      (error: unknown) => {
        // A speculative failure must not prevent retrying on navigation.
        pending = undefined;
        throw error;
      }
    ));
  preload.peek = () => resolved;
  return preload;
}
