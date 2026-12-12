import { useEffect, useState } from 'react';
import type { ActiveModelContext } from './context-view';

export function useActiveModelContext(providerId?: string, modelId?: string) {
  const [context, setContext] = useState<ActiveModelContext>();

  useEffect(() => {
    let cancelled = false;
    setContext(undefined);
    if (!providerId || !modelId) return () => undefined;

    const getModelContext = window.electronAPI?.modelSettings?.getModelContext;
    if (!getModelContext) return () => undefined;

    void getModelContext(providerId, modelId)
      .then((nextContext) => {
        if (!cancelled) setContext(nextContext);
      })
      .catch(() => {
        if (!cancelled) setContext(undefined);
      });

    return () => {
      cancelled = true;
    };
  }, [modelId, providerId]);

  return context;
}
