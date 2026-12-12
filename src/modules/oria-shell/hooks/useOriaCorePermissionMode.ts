import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { RunMode } from '../../../types';
import { isTransientSessionRead, readWorkbenchSnapshot } from '../model/workbenchSessionReads';
import {
  projectRunModeToExecutionPolicy,
  projectRunModeToPermissionMode,
} from '../model/oriaCoreWorkspaceMode';
import type { OriaCorePermissionModeIdView, OriaCorePermissionModeStateView } from '../model/types';

type ExecutionPolicy = NonNullable<OriaCorePermissionModeStateView['executionPolicy']>;
const DEFAULT_AVAILABLE_MODES: OriaCorePermissionModeStateView['availableModes'] = [
  { id: 'default', name: 'Default', description: '' },
  { id: 'accept_edits', name: 'Accept Edits', description: '' },
  { id: 'dont_ask', name: 'Dont Ask', description: '' },
];
function defaultState(
  modeId: OriaCorePermissionModeIdView = 'default',
  executionPolicy?: ExecutionPolicy
): OriaCorePermissionModeStateView {
  return {
    currentModeId: modeId,
    availableModes: DEFAULT_AVAILABLE_MODES,
    ...(executionPolicy ? { executionPolicy } : {}),
  };
}
export type OriaCorePermissionModePendingAction = 'refresh' | 'set';
function messageFrom(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

export function useOriaCorePermissionMode(
  sessionId: string | null,
  reportError: (message: string | null) => void = () => undefined,
  globalPolicy?: { runMode: RunMode; turnRunning: boolean; draftId?: string }
) {
  const target = useMemo(() => (sessionId ? { sessionId } : null), [sessionId]);
  const targetRef = useRef(target);
  targetRef.current = target;
  const reportErrorRef = useRef(reportError);
  reportErrorRef.current = reportError;
  const generationRef = useRef(0);
  const draftExplicit = useRef(false);
  // Full Auto is a per-conversation opt-in, never a new-conversation default.
  const globalRunMode = globalPolicy?.runMode === 'full-auto' ? 'free' : globalPolicy?.runMode;
  const draftId = globalPolicy?.draftId;
  const draftDefault = globalRunMode
    ? defaultState(
        projectRunModeToPermissionMode(globalRunMode),
        projectRunModeToExecutionPolicy(globalRunMode)
      )
    : defaultState();
  const draftDefaultRef = useRef(draftDefault);
  draftDefaultRef.current = draftDefault;
  const [state, setState] = useState<OriaCorePermissionModeStateView | null>(() =>
    target ? null : draftDefault
  );
  const [stateSessionId, setStateSessionId] = useState<string | null>(sessionId);
  const [pendingAction, setPendingAction] = useState<OriaCorePermissionModePendingAction | null>(
    null
  );
  const [fullAccessSelection, setFullAccessSelection] = useState<{
    sessionId: string | null;
    draftId?: string;
  } | null>(null);

  const run = useCallback(
    async (
      action: OriaCorePermissionModePendingAction,
      operation: (id: string) => Promise<OriaCorePermissionModeStateView>,
      background = false
    ): Promise<boolean> => {
      const activeTarget = targetRef.current;
      if (!activeTarget) return false;
      const generation = ++generationRef.current;
      const api = window.electronAPI.oriaCore;
      const isCurrent = () =>
        generationRef.current === generation &&
        targetRef.current === activeTarget &&
        window.electronAPI.oriaCore === api;
      setPendingAction(action);
      if (action === 'set') reportErrorRef.current(null);
      try {
        const next =
          background && action === 'refresh'
            ? await readWorkbenchSnapshot(
                () => operation(activeTarget.sessionId),
                isCurrent,
                activeTarget.sessionId
              )
            : await operation(activeTarget.sessionId);
        if (!isCurrent()) return false;
        setStateSessionId(activeTarget.sessionId);
        setState(next);
        if (next.currentModeId !== 'dont_ask') {
          setFullAccessSelection(null);
        } else if (action === 'set') {
          setFullAccessSelection({ sessionId: activeTarget.sessionId });
        }
        return true;
      } catch (cause) {
        if (isCurrent() && !(background && isTransientSessionRead(cause, activeTarget.sessionId)))
          reportErrorRef.current(messageFrom(cause));
        return false;
      } finally {
        if (generationRef.current === generation) setPendingAction(null);
      }
    },
    []
  );
  const refresh = useCallback(
    (background = false) => {
      return run(
        'refresh',
        (id) => window.electronAPI.oriaCore.getPermissionMode({ sessionId: id }),
        background
      );
    },
    [run]
  );
  const applyMode = useCallback(
    (modeId: OriaCorePermissionModeIdView, executionPolicy?: ExecutionPolicy) =>
      run('set', (id) =>
        window.electronAPI.oriaCore.setPermissionMode({
          sessionId: id,
          modeId,
          ...(executionPolicy ? { executionPolicy } : {}),
        })
      ),
    [run]
  );
  const setMode = useCallback(
    async (
      modeId: OriaCorePermissionModeIdView,
      executionPolicy?: ExecutionPolicy
    ): Promise<boolean> => {
      if (!targetRef.current) {
        draftExplicit.current = true;
        setState(defaultState(modeId, executionPolicy));
        setFullAccessSelection(modeId === 'dont_ask' ? { sessionId: null, draftId } : null);
        return true;
      }
      return applyMode(modeId, executionPolicy);
    },
    [applyMode, draftId]
  );

  useEffect(() => {
    generationRef.current += 1;
    setStateSessionId(target?.sessionId ?? null);
    if (!target) draftExplicit.current = false;
    setState(target ? null : draftDefaultRef.current);
    setPendingAction(null);
    setFullAccessSelection(null);
    if (!target) return;

    let ready = false;
    const unsubscribe = window.electronAPI?.oriaCore?.onStatus?.((status) => {
      const wasReady = ready;
      ready = status.state === 'ready';
      if (ready && !wasReady) void refresh(true);
    });
    void refresh(true);
    return () => {
      generationRef.current += 1;
      unsubscribe?.();
    };
  }, [refresh, target, draftId]);

  useEffect(() => {
    // Settings only supplies untouched drafts. Existing sessions are runtime-owned;
    // choosing or revisiting one must never persist the current default over it.
    if (sessionId || draftExplicit.current) return;
    const next = draftDefaultRef.current;
    if (
      state?.currentModeId !== next.currentModeId ||
      state?.executionPolicy !== next.executionPolicy
    )
      setState(next);
  }, [sessionId, globalRunMode, state]);

  return {
    state: stateSessionId === sessionId ? state : null,
    userJustToggledFullAccess:
      fullAccessSelection?.sessionId === sessionId &&
      (sessionId !== null || fullAccessSelection.draftId === draftId),
    pending: stateSessionId !== sessionId || pendingAction !== null,
    pendingAction,
    refresh,
    setMode,
  };
}
