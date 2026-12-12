import { useCallback, useMemo, useRef, useState } from 'react';

import type { ProjectItem } from '../../../entities/session';
import { useAppStore } from '../../../stores/useAppStore';
import { oriaCoreProjectRef } from './useOriaCoreProjects';

interface ManagedWorktreePorts {
  refreshSessions(): Promise<unknown>;
  refreshProjects(): Promise<unknown>;
  activateSession(sessionId: string): Promise<unknown>;
  reportError(message: string | null): void;
}

interface PendingDelete {
  sessionId: string;
  bindingId: string;
}

export interface OriaCoreManagedBindingProjection {
  bindingId: string;
  owner: { profile: string | null; storedSessionId: string };
}

export function consumeOriaCoreWorktreeReconcile(
  result: PublicOriaCoreWorktreeTaskResult,
  reportError: (message: string | null) => void
): OriaCoreManagedBindingProjection[] {
  if (!result.ok)
    reportError(result.error ?? result.reason ?? 'Oria Core worktree reconcile failed.');
  return (result.bindings ?? []).flatMap((binding) =>
    binding.state === 'ready' && binding.owner
      ? [{ bindingId: binding.id, owner: binding.owner }]
      : []
  );
}

function failureMessage(result: PublicOriaCoreWorktreeTaskResult): string {
  if (result.error) return result.error;
  if (result.reason) return `Oria Core worktree operation failed: ${result.reason}.`;
  return 'Oria Core worktree operation failed.';
}

export function useOriaCoreManagedWorktreeTasks(ports: ManagedWorktreePorts) {
  const portsRef = useRef(ports);
  portsRef.current = ports;
  const creatingProjectIdsRef = useRef(new Set<string>());
  const [creatingProjectIds, setCreatingProjectIds] = useState<ReadonlySet<string>>(new Set());
  const [pendingDelete, setPendingDelete] = useState<PendingDelete | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const createTask = useCallback(async (project: ProjectItem) => {
    if (creatingProjectIdsRef.current.has(project.id)) return false;
    creatingProjectIdsRef.current.add(project.id);
    setCreatingProjectIds(new Set(creatingProjectIdsRef.current));
    portsRef.current.reportError(null);
    setNotice(null);
    try {
      const result = await window.electronAPI.worktree?.oriaCore?.create({
        ...oriaCoreProjectRef(project),
        ...(useAppStore.getState().settings.skillCreationMode === 'curated'
          ? { skillCreationMode: 'curated' as const }
          : {}),
      });
      if (!result?.ok || !result.publicSessionId) {
        const error = failureMessage(result ?? { ok: false });
        portsRef.current.reportError(error);
        setNotice(error);
        return false;
      }
      await Promise.all([portsRef.current.refreshSessions(), portsRef.current.refreshProjects()]);
      await portsRef.current.activateSession(result.publicSessionId);
      return true;
    } catch (cause) {
      const error = cause instanceof Error ? cause.message : String(cause);
      portsRef.current.reportError(error);
      setNotice(error);
      return false;
    } finally {
      creatingProjectIdsRef.current.delete(project.id);
      setCreatingProjectIds(new Set(creatingProjectIdsRef.current));
    }
  }, []);

  const confirmDelete = useCallback(async () => {
    const request = pendingDelete;
    if (!request) return false;
    portsRef.current.reportError(null);
    try {
      const result = await window.electronAPI.worktree?.oriaCore?.delete(request);
      if (!result?.ok) {
        const error = failureMessage(result ?? { ok: false });
        portsRef.current.reportError(error);
        setNotice(error);
        return false;
      }
      setPendingDelete(null);
      await Promise.all([portsRef.current.refreshSessions(), portsRef.current.refreshProjects()]);
      return true;
    } catch (cause) {
      const error = cause instanceof Error ? cause.message : String(cause);
      portsRef.current.reportError(error);
      setNotice(error);
      return false;
    }
  }, [pendingDelete]);

  return useMemo(
    () => ({
      createTask,
      requestDelete: (sessionId: string, bindingId: string) =>
        setPendingDelete({ sessionId, bindingId }),
      confirmDelete,
      cancelDelete: () => setPendingDelete(null),
      isCreating: (projectId: string) => creatingProjectIds.has(projectId),
      pendingDelete,
      notice,
    }),
    [confirmDelete, createTask, creatingProjectIds, notice, pendingDelete]
  );
}
