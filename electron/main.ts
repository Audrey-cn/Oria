import { hasOriaEnvFlag } from './shared/oria-env';
import { app } from 'electron';
import { acquirePrimaryInstanceAuthority } from './app/instance-authority';
import { createThreadDeepLinkController, DEEP_LINK_SCHEMES } from './app/deep-link';
import { configureDevelopmentAppIdentity } from './app/development-app-identity';

configureDevelopmentAppIdentity(app, process.argv);

const SECURITY_KEYWORDS = ['sandbox', 'capability', 'csp'];

function isSecurityRelated(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  const lower = message.toLowerCase();
  return SECURITY_KEYWORDS.some((keyword) => lower.includes(keyword));
}

process.on('uncaughtException', (error) => {
  const message = error instanceof Error ? error.message : String(error);
  if (isSecurityRelated(error)) {
    console.error('[main] Uncaught exception (security-related):', message);
  } else {
    console.warn('[main] Uncaught exception (non-fatal):', message);
  }
  void captureMainException(error instanceof Error ? error : new Error(message));
});

process.on('unhandledRejection', (reason) => {
  console.warn(
    '[main] Unhandled rejection (non-fatal):',
    reason instanceof Error ? reason.message : reason
  );
  void captureMainException(reason instanceof Error ? reason : new Error(String(reason)));
});

const threadDeepLinks = createThreadDeepLinkController();
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    app.quit();
  });
}
app.on('open-url', (event, url) => {
  event.preventDefault();
  threadDeepLinks.accept(url);
});

const instanceAuthority = acquirePrimaryInstanceAuthority(app);
if (instanceAuthority) {
  threadDeepLinks.acceptArguments(process.argv);
  instanceAuthority.bindSecondInstanceArguments((argv) => threadDeepLinks.acceptArguments(argv));
  void startPrimaryInstance().catch((error) => {
    console.error('[main] Failed to start primary instance:', error);
    app.quit();
  });
}

async function startPrimaryInstance(): Promise<void> {
  const [{ registerIpcHandlers }, appShell, runtimeAuthorityModule] = await Promise.all([
    import('./ipc'),
    import('./app'),
    import('./shared/runtime-authority'),
  ]);
  const runtimeAuthority = runtimeAuthorityModule.resolveRuntimeAuthority({
    env: process.env,
    isPackaged: app.isPackaged,
  });
  instanceAuthority?.bindRestorePrimaryWindow(appShell.restorePrimaryWindow);
  threadDeepLinks.bind(appShell.navigateMainWindowToSession);
  if (app.isPackaged && !hasOriaEnvFlag('E2E')) {
    for (const scheme of DEEP_LINK_SCHEMES) app.setAsDefaultProtocolClient(scheme);
  }
  registerIpcHandlers({ runtimeAuthority });
  appShell.bootstrapElectronApp({ runtimeAuthority });
}

async function captureMainException(error: Error): Promise<void> {
  try {
    const { captureException } = await import('./modules/telemetry/crashReporter');
    await captureException(error);
  } catch (captureError) {
    console.warn('[main] Failed to report main-process exception:', captureError);
  }
}
