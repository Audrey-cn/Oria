import React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { HashRouter } from 'react-router';
import App from './App';
import { AppBootSplashFallback } from './modules/oria-shell/components/AppBootSplash';
import { AppErrorBoundary } from './AppErrorBoundary';
import { MotionProvider } from './shared/motion';
import { connectDesktopPreferences, useAppStore } from './stores/useAppStore';
import {
  listenForExternalThemeChanges,
  syncRendererThemeFromMainSnapshot,
} from './shared/lib/themeRendererSync';
import './index.css';

if (import.meta.env.DEV) {
  const { applyBrowserPreviewPreferences, installBrowserRuntimeMock } =
    await import('./dev/browserRuntimeMock');
  applyBrowserPreviewPreferences();
  installBrowserRuntimeMock();
}

// macOS chrome uses the renderer's opaque theme surfaces. CSS uses this
// platform class to apply the macOS main-column background.
if (
  typeof navigator !== 'undefined' &&
  (/Mac|iPod|iPhone|iPad/.test(navigator.platform) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1))
) {
  document.documentElement.classList.add('is-mac');
}

// Theme bootstrap (Line N) — runs BEFORE the Oria Core initialization gate so
// loading the theme never depends on (and never starts) Hermes. The locally
// persisted AppSettings already applied synchronously at store creation
// (without re-pinning nativeTheme). Subscribe to the process-wide broadcast
// before the desktop hydrate so a theme change in another window is never
// missed, then await the desktop-authoritative theme before the first
// visible app frame. The legacy `newcc-theme` localStorage key is discarded
// — AppSettings is the only theme intent.
try {
  window.localStorage.removeItem('newcc-theme');
} catch {
  // Storage may be unavailable (private mode / test realms) — ignore.
}

listenForExternalThemeChanges((mode) => {
  useAppStore.getState().adoptExternalTheme(mode);
});

const getLanguage = () => useAppStore.getState().settings?.language;

export async function renderApp(root: Root = createRoot(document.getElementById('root')!)) {
  try {
    await syncRendererThemeFromMainSnapshot((mode) => {
      useAppStore.getState().adoptExternalTheme(mode);
    });
  } catch {
    // Snapshot unavailable — keep the locally rehydrated theme. nativeTheme
    // stays at the main-process pin.
  }
  // Show the resolved theme during preference migration and model hydration.
  // The live shell must still wait for the final settings snapshot.
  root.render(
    <AppErrorBoundary key="splash" getLanguage={getLanguage}>
      <AppBootSplashFallback />
    </AppErrorBoundary>
  );
  try {
    const disconnect = await connectDesktopPreferences();
    import.meta.hot?.dispose(disconnect);
    await useAppStore.getState().hydrateSettings({ syncRunMode: false });
  } catch {
    // Desktop settings may be unavailable (browser preview / tests). The
    // locally rehydrated theme is already on the DOM and nativeTheme stays
    // at the main-process pin.
  }
  root.render(
    <React.StrictMode>
      <AppErrorBoundary getLanguage={getLanguage}>
        <MotionProvider>
          <HashRouter>
            <App />
          </HashRouter>
        </MotionProvider>
      </AppErrorBoundary>
    </React.StrictMode>
  );
}
