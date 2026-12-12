import React from 'react';
import ReactDOM from 'react-dom/client';
import QuickApp from './QuickApp';
import { AppErrorBoundary } from './AppErrorBoundary';
import { MotionProvider } from './shared/motion';
import { bootstrapQuickTheme } from './shared/lib/themeRendererSync';
import './index.css';

// Quick Entry theme bootstrap (Line N): the quick window runs no app store and
// no Oria Core init — it takes the same theme snapshot from the main process and
// follows the shared DOM writer. applyAppTheme keeps data-mode / color-scheme
// in step with the main window (and with the system while the mode is auto);
// syncNative is false because the authoritative window already pinned the
// native source and the quick entry must not re-pin it.
//
// Subscribe BEFORE the snapshot request so a change mid-flight is not lost,
// and do not apply a default 'auto' (or a stale snapshot) over a newer event.
// The first visible frame waits for the snapshot (or a broadcast) so the
// window does not paint the CSS :root light tokens against a dark native pin.

function CompanionNotice({ mode }: { mode: string | null }) {
  const [notice, setNotice] = React.useState<{ title: string; body: string }>();
  React.useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const receiveNotice = (event: Event) => {
      event.preventDefault();
      setNotice((event as CustomEvent<{ title: string; body: string }>).detail);
      clearTimeout(timer);
      timer = setTimeout(() => setNotice(undefined), 5_000);
    };
    document.addEventListener('oria:companion-notice', receiveNotice);
    return () => {
      document.removeEventListener('oria:companion-notice', receiveNotice);
      clearTimeout(timer);
    };
  }, []);

  return (
    <div role="status" className="pointer-events-none absolute inset-x-2 top-2 z-10">
      {notice &&
        (mode === 'companion-popover' ? (
          <div className="rounded-lg bg-[var(--oria-surface-floating)] p-2 text-xs shadow-md">
            <p className="truncate font-semibold">{notice.title}</p>
            <p className="line-clamp-3 wrap-break-word">{notice.body}</p>
          </div>
        ) : (
          <span className="companion-orb-notice sr-only">
            {notice.title} {notice.body}
          </span>
        ))}
    </div>
  );
}

async function renderQuickApp(root: HTMLElement) {
  const mode = new URLSearchParams(window.location.search).get('mode');
  const isCompanionSurface = mode === 'companion' || mode === 'companion-popover';
  if (isCompanionSurface) {
    document.documentElement.dataset.quickSurface = 'transparent';
  } else {
    delete document.documentElement.dataset.quickSurface;
  }
  await bootstrapQuickTheme(window.electronAPI?.theme);

  ReactDOM.createRoot(root).render(
    <React.StrictMode>
      <MotionProvider>
        <AppErrorBoundary>
          <QuickApp />
          {isCompanionSurface && <CompanionNotice mode={mode} />}
        </AppErrorBoundary>
      </MotionProvider>
    </React.StrictMode>
  );
}

// Workbench can import this chunk for shared exports. Only quick.html owns this mount.
const quickRoot = document.getElementById('quick-root');
if (quickRoot) void renderQuickApp(quickRoot);
