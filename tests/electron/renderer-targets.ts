// The caller owns the overall startup deadline. A slow DevTools response
// means "not ready yet", not a new app launch or a fresh deadline.
export async function rendererTargets(endpoint: URL, alive: () => boolean) {
  if (!alive()) throw new Error('Installed Electron exited before renderer discovery');
  const signal = AbortSignal.timeout(2_000);
  try {
    const response = await fetch(`http://${endpoint.host}/json/list`, {
      signal,
      redirect: 'error',
    });
    if (!response.ok) throw new Error('Renderer discovery HTTP ' + response.status);
    const targets: { type: string; url: string }[] = await response.json();
    if (!Array.isArray(targets)) throw new Error('Invalid renderer target list');
    return targets;
  } catch (error) {
    if (
      alive() &&
      signal.aborted &&
      error instanceof Error &&
      (error === signal.reason || error.name === 'AbortError')
    )
      return [];
    throw error;
  }
}
