import { useEffect, useState } from 'react';

export function useComposerGitBranch(
  sessionId?: string | null,
  workspacePath?: string | null,
  revision?: number
) {
  const [current, setCurrent] = useState<{
    sessionId: string;
    workspacePath: string;
    branch: string;
  }>();
  useEffect(() => {
    if (!sessionId || !workspacePath) return;
    const git = window.electronAPI?.gitPanel;
    if (!git?.getStatus) return;
    let active = true;
    void git.getStatus({ sessionId }).then(
      ({ branch }) => {
        if (active) setCurrent({ sessionId, workspacePath, branch });
      },
      () => {}
    );
    return () => {
      active = false;
    };
  }, [sessionId, workspacePath, revision]);
  return current && current.sessionId === sessionId && current.workspacePath === workspacePath
    ? current.branch
    : undefined;
}
