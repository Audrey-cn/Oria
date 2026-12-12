import { useEffect, useRef } from 'react';
import {
  type AttentionState,
  type AttentionTransition,
  deriveAttentionState,
  getAttentionTransition,
  getTransitionEffect,
  getAttentionStateInfo,
  type AttentionStateInfo,
} from '../model/attentionState';
import { panelIntentTracker } from '../model/panelIntent';

interface UseAttentionStateParams {
  runStatus: string;
  isResponding: boolean;
  hasRunningTools: boolean;
  hasChanges: boolean;
  hasErrors: boolean;
  hasPendingApproval: boolean;
  onTransitionEffect?: (effect: ReturnType<typeof getTransitionEffect>) => void;
}

interface UseAttentionStateResult {
  attentionState: AttentionState;
  attentionInfo: AttentionStateInfo;
  lastTransition: AttentionTransition | null;
}

export function useAttentionState(params: UseAttentionStateParams): UseAttentionStateResult {
  const { onTransitionEffect } = params;
  const prevStateRef = useRef<AttentionState>('quiet');
  const lastTransitionRef = useRef<AttentionTransition | null>(null);

  const attentionState = deriveAttentionState({
    runStatus: params.runStatus,
    isResponding: params.isResponding,
    hasRunningTools: params.hasRunningTools,
    hasChanges: params.hasChanges,
    hasErrors: params.hasErrors,
    hasPendingApproval: params.hasPendingApproval,
  });

  const attentionInfo = getAttentionStateInfo(attentionState);

  useEffect(() => {
    const prev = prevStateRef.current;
    const next = attentionState;

    if (prev === next) return;

    const transition = getAttentionTransition(prev, next);
    if (!transition) {
      prevStateRef.current = next;
      return;
    }

    lastTransitionRef.current = transition;

    if (next === 'working' || next === 'briefing') {
      if (prev === 'quiet') {
        panelIntentTracker.resetForNewRun();
      }
    }

    const effect = getTransitionEffect(transition);

    if (onTransitionEffect) {
      onTransitionEffect(effect);
    }

    prevStateRef.current = next;
  }, [attentionState, onTransitionEffect]);

  return {
    attentionState,
    attentionInfo,
    lastTransition: lastTransitionRef.current,
  };
}
