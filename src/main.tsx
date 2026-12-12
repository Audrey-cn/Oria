import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import { AppErrorBoundary, RendererFailure } from './AppErrorBoundary';
import { installFocusModalityTracker } from './shared/lib/focusModality';
import { installRendererDiagnostics } from './shared/lib/rendererDiagnostics';
import { startRenderer } from './shared/lib/rendererStartup';
import { initScrollActivityObserver } from './shared/lib/scrollActivityObserver';

const disposeDiagnostics = installRendererDiagnostics();
import.meta.hot?.dispose(disposeDiagnostics);
installFocusModalityTracker();
initScrollActivityObserver();

const root = createRoot(document.getElementById('root')!);
await startRenderer(
  async () => {
    if (new URLSearchParams(window.location.search).get('computer') === '1') {
      document.documentElement.dataset.mode = 'dark';
      const { BotComputerWindow } =
        await import('./modules/bot-shell/components/BotComputerWindow');
      return () =>
        root.render(
          <StrictMode>
            <AppErrorBoundary>
              <BotComputerWindow />
            </AppErrorBoundary>
          </StrictMode>
        );
    }
    const { renderApp } = await import('./workbench-entry');
    return () => renderApp(root);
  },
  () => root.render(<RendererFailure startup />)
);
