import { useCallback, useEffect, useRef, useState } from 'react';
import { redactRunActivityText } from '../../../features/run-activity';
import { sortSubagentTasks, type StructuredSubagentTask } from './sidebar-types';
import type { ProgressSubagentSummary } from './summary-panel-state';

const REFRESH_INTERVAL_MS = 1_000;

type SessionSubagentTask = StructuredSubagentTask & {
  role: 'coordinator' | 'worker' | 'reviewer';
  description: string;
  prompt: string;
  result?: string;
  error?: string;
};

export function toProgressSubagentSummary(task: SessionSubagentTask): ProgressSubagentSummary {
  return {
    id: task.id,
    displayName: redactRunActivityText(task.description || task.role),
    objective: redactRunActivityText(task.prompt),
    role: task.role,
    status: task.status,
    result: task.result ? redactRunActivityText(task.result) : undefined,
    error: task.error ? redactRunActivityText(task.error) : undefined,
    startedAt: task.startedAt,
    completedAt: task.completedAt,
  };
}

function toProgressSubagentSummaries(
  tasks: readonly SessionSubagentTask[]
): ProgressSubagentSummary[] {
  return sortSubagentTasks(tasks).map(toProgressSubagentSummary);
}

export function useSummarySubagents(sessionId: string, enabled = true) {
  const [subagents, setSubagents] = useState<ProgressSubagentSummary[]>([]);
  const [cancellingTaskId, setCancellingTaskId] = useState<string>();
  const requestGenerationRef = useRef(0);
  const currentSessionIdRef = useRef(sessionId);
  currentSessionIdRef.current = sessionId;

  const refresh = useCallback(async () => {
    const requestSessionId = sessionId;
    const requestGeneration = requestGenerationRef.current + 1;
    requestGenerationRef.current = requestGeneration;
    const getTasks = window.electronAPI?.agent?.getSessionSubTasks;
    if (!sessionId || !getTasks) {
      if (
        requestGeneration === requestGenerationRef.current &&
        requestSessionId === currentSessionIdRef.current
      ) {
        setSubagents([]);
      }
      return;
    }
    try {
      const tasks = await getTasks(sessionId);
      if (
        !Array.isArray(tasks) ||
        requestGeneration !== requestGenerationRef.current ||
        requestSessionId !== currentSessionIdRef.current
      ) {
        return;
      }
      setSubagents(toProgressSubagentSummaries(tasks));
    } catch {
      // A transient IPC failure must not erase the last known lifecycle state.
    }
  }, [sessionId]);

  useEffect(() => {
    setSubagents([]);
    // 契约勘误三（D2）：存在外部馈送（hermes 投影）时该通道恒空，跳过 1s 轮询。
    if (!enabled) {
      requestGenerationRef.current += 1;
      return;
    }
    void refresh();
    if (!sessionId || !window.electronAPI?.agent?.getSessionSubTasks) {
      return () => {
        requestGenerationRef.current += 1;
      };
    }
    const timer = window.setInterval(() => void refresh(), REFRESH_INTERVAL_MS);
    return () => {
      requestGenerationRef.current += 1;
      window.clearInterval(timer);
    };
  }, [refresh, sessionId, enabled]);

  const cancelTask = useCallback(
    async (taskId: string) => {
      const cancel = window.electronAPI?.agent?.cancelSubTask;
      if (!cancel || cancellingTaskId) return;
      setCancellingTaskId(taskId);
      try {
        await cancel(taskId);
        await refresh();
      } finally {
        setCancellingTaskId(undefined);
      }
    },
    [cancellingTaskId, refresh]
  );

  return { subagents, cancellingTaskId, cancelTask };
}
