import { useMemo } from 'react';
import type { AppSettings } from '../../../types';
import type { RunStatusDigest } from '../../../features/run-activity';
import type { useAgentActivity } from './useAgentActivity';
import {
  projectThreadRuntimeStatus,
  type RendererThreadSnapshot,
} from '../../../entities/thread-runtime';

type AgentActivitySummaryBridge = Pick<
  ReturnType<typeof useAgentActivity>,
  'events' | 'isRunning' | 'runState' | 'statusDigest'
>;

export type ShellActivityStatus = 'idle' | 'running' | 'waiting' | 'complete' | 'error';

function shellStatusFromSnapshot(snapshot: RendererThreadSnapshot): ShellActivityStatus {
  const runtimeStatus = projectThreadRuntimeStatus(snapshot);
  return runtimeStatus === 'needs-input' || runtimeStatus === 'needs-approval'
    ? 'waiting'
    : runtimeStatus === 'failed'
      ? 'error'
      : runtimeStatus === 'running' || runtimeStatus === 'queued'
        ? 'running'
        : runtimeStatus === 'completed'
          ? 'complete'
          : 'idle';
}

export function alignRunStatusDigestWithSnapshot(
  digest: RunStatusDigest,
  snapshot?: RendererThreadSnapshot
): RunStatusDigest {
  if (!snapshot) return digest;
  const status = shellStatusFromSnapshot(snapshot);
  return {
    ...digest,
    tone: status,
    hasActivity: status !== 'idle' || digest.hasActivity,
    hasActionRequired: status === 'waiting' || status === 'error',
  };
}

interface UseShellActivitySummaryOptions {
  agentActivity: AgentActivitySummaryBridge;
  language: AppSettings['language'];
  snapshot?: RendererThreadSnapshot;
}

export function summarizeShellActivity(
  agentActivity: AgentActivitySummaryBridge,
  snapshot?: RendererThreadSnapshot
) {
  if (snapshot) {
    const status = shellStatusFromSnapshot(snapshot);
    return {
      count: status === 'running' || status === 'waiting' || status === 'error' ? 1 : 0,
      status,
    };
  }
  const hasActionRequired =
    agentActivity.statusDigest.tone === 'waiting' ||
    agentActivity.statusDigest.tone === 'error' ||
    agentActivity.statusDigest.hasActionRequired ||
    agentActivity.runState.status === 'error';
  const hasActiveTask = agentActivity.isRunning || hasActionRequired;
  const status: ShellActivityStatus =
    agentActivity.statusDigest.tone === 'waiting'
      ? 'waiting'
      : agentActivity.statusDigest.tone === 'error' || agentActivity.runState.status === 'error'
        ? 'error'
        : agentActivity.isRunning
          ? 'running'
          : agentActivity.statusDigest.tone === 'complete' && agentActivity.statusDigest.hasActivity
            ? 'complete'
            : 'idle';

  return {
    count: hasActiveTask ? 1 : 0,
    status,
  };
}

export function useShellActivitySummary({
  agentActivity,
  language,
  snapshot,
}: UseShellActivitySummaryOptions) {
  return useMemo(() => {
    const runtimeBadge = window.__NEW_CC_BROWSER_RUNTIME__?.label[language === 'zh' ? 'zh' : 'en'];
    const summary = summarizeShellActivity(agentActivity, snapshot);

    return { ...summary, runtimeBadge };
  }, [agentActivity, language, snapshot]);
}
