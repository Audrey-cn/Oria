import { rendererFailureCode, reportRendererFailure } from './rendererDiagnostics';

const RETRY_KEY = 'oria:entry-retried';

// Chromium can cache failed module imports for the lifetime of the document.
// Only a failed *entry import*, before mounting any UI, may start a fresh one.
function claimReload(): boolean {
  try {
    if (sessionStorage.getItem(RETRY_KEY) !== null) return false;
    sessionStorage.setItem(RETRY_KEY, '1');
    return sessionStorage.getItem(RETRY_KEY) === '1';
  } catch {
    // With no persistent guard, leave the decision to the user.
    return false;
  }
}

export async function startRenderer(
  load: () => Promise<() => void | Promise<void>>,
  showFailure: () => void,
  reload = () => window.location.reload()
) {
  let mount;
  try {
    mount = await load();
  } catch (error) {
    console.error('[renderer] entry import failed', error);
    reportRendererFailure('startup', error);
    const code = rendererFailureCode(error);
    if ((code === 'module' || code === 'stylesheet') && claimReload()) {
      try {
        reload();
      } catch (reloadError) {
        console.error('[renderer] reload failed', reloadError);
      }
    }
    // Also provide a way out when navigation is blocked or ignored.
    showFailure();
    return;
  }
  try {
    sessionStorage.removeItem(RETRY_KEY);
  } catch {
    // A blocked storage area must not prevent a successful start.
  }
  try {
    await mount();
  } catch (error) {
    console.error('[renderer] startup failed', error);
    reportRendererFailure('startup', error);
    showFailure();
  }
}
