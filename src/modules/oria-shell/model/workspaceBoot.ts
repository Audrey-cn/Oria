import { createContext, useContext, useEffect } from 'react';

// A renderer-local, one-shot signal. A later refresh or a window that never
// entered the normal startup gate must not hold up another window's first frame.
export const WorkspaceBootContext = createContext<(() => void) | null>(null);

export function useWorkspaceBootReady(ready: boolean) {
  const notify = useContext(WorkspaceBootContext);
  useEffect(() => {
    if (ready) notify?.();
  }, [notify, ready]);
}
