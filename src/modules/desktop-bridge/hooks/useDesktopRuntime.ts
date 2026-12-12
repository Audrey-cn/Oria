import { useEffect, useState } from 'react';
import type { DesktopRuntime } from '../types';

const DEFAULT_RUNTIME: DesktopRuntime = {
  status: 'Render-only preview',
  version: '1.0.0',
  isElectron: false,
};

export function useDesktopRuntime(): DesktopRuntime {
  const [runtime, setRuntime] = useState<DesktopRuntime>(DEFAULT_RUNTIME);

  useEffect(() => {
    let disposed = false;

    const checkRuntime = async () => {
      try {
        const browserRuntime = window.__NEW_CC_BROWSER_RUNTIME__;
        if (browserRuntime) {
          setRuntime({
            status: browserRuntime.label.en,
            version: browserRuntime.version,
            isElectron: false,
          });
          return;
        }

        const response = await window.electronAPI?.ping();
        if (!response || disposed) {
          return;
        }

        const version = await window.electronAPI?.getAppVersion?.();
        setRuntime({
          status: 'Electron connected',
          version: version ?? DEFAULT_RUNTIME.version,
          isElectron: true,
        });
      } catch {
        if (!disposed) {
          setRuntime(DEFAULT_RUNTIME);
        }
      }
    };

    checkRuntime();

    return () => {
      disposed = true;
    };
  }, []);

  return runtime;
}
