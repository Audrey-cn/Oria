import { useCallback, useEffect, useMemo, useReducer, useRef } from 'react';
import {
  AutomationAuthorizationMutationError,
  buildAutomationAuthorizationGrantRequest,
  createElectronAutomationAuthorizationPort,
  createInitialAutomationAuthorizationUiState,
  reduceAutomationAuthorizationUiState,
  resolveAutomationAuthorizationPort,
  type AutomationAuthorizationPort,
  type AutomationAuthorizationCapability,
  type AutomationProjectContext,
} from './unattended-authorization';

interface UseAutomationAuthorizationOptions {
  enabled: boolean;
  project: AutomationProjectContext | null;
  sessionId?: string;
  capabilities: readonly AutomationAuthorizationCapability[];
  port?: AutomationAuthorizationPort | null;
  now?: () => number;
}

function runtimeAuthorizationCandidate(): unknown {
  if (typeof window === 'undefined') return undefined;
  return (
    window as unknown as {
      electronAPI?: { automations?: unknown };
    }
  ).electronAPI?.automations;
}

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

export function useAutomationAuthorization({
  enabled,
  project,
  sessionId = '',
  capabilities,
  port,
  now = Date.now,
}: UseAutomationAuthorizationOptions) {
  const resolvedPort = useMemo(() => {
    if (port !== undefined) return resolveAutomationAuthorizationPort(port);
    if (!project) return null;
    return createElectronAutomationAuthorizationPort(runtimeAuthorizationCandidate(), {
      sessionId,
      project,
      capabilities,
      now,
    });
  }, [capabilities, now, port, project, sessionId]);
  const [state, dispatch] = useReducer(
    reduceAutomationAuthorizationUiState,
    undefined,
    createInitialAutomationAuthorizationUiState
  );
  const mutationInFlightRef = useRef(false);
  const loadGenerationRef = useRef(0);

  useEffect(() => {
    if (!enabled || !project || !resolvedPort) return;
    const generation = loadGenerationRef.current + 1;
    loadGenerationRef.current = generation;
    let cancelled = false;
    dispatch({ type: 'load-started' });
    void resolvedPort
      .read(project)
      .then((snapshot) => {
        if (!cancelled && generation === loadGenerationRef.current) {
          dispatch({ type: 'load-succeeded', snapshot });
        }
      })
      .catch((error: unknown) => {
        if (!cancelled && generation === loadGenerationRef.current) {
          dispatch({
            type: 'load-failed',
            error: errorMessage(error, 'Unable to load unattended authorization.'),
          });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [enabled, project, resolvedPort]);

  const toggleCapability = useCallback((capabilityId: string) => {
    dispatch({ type: 'capability-toggled', capabilityId });
  }, []);

  const setExpiryHours = useCallback((expiryHours: number) => {
    dispatch({ type: 'expiry-changed', expiryHours });
  }, []);

  const openConfirmation = useCallback(async () => {
    if (!resolvedPort || mutationInFlightRef.current || state.busy) return;
    mutationInFlightRef.current = true;
    dispatch({ type: 'preview-started' });
    try {
      const request = buildAutomationAuthorizationGrantRequest({
        capabilityIds: state.selectedCapabilityIds,
        expiryHours: state.expiryHours,
        nowMs: now(),
      });
      const previews = await resolvedPort.preview(request);
      dispatch({ type: 'preview-succeeded', previews });
    } catch (error) {
      dispatch({
        type: 'preview-failed',
        error: errorMessage(error, 'Unable to preview unattended authorization.'),
      });
    } finally {
      mutationInFlightRef.current = false;
    }
  }, [now, resolvedPort, state.busy, state.expiryHours, state.selectedCapabilityIds]);

  const closeConfirmation = useCallback(() => {
    dispatch({ type: 'confirmation-closed' });
  }, []);

  const grant = useCallback(async () => {
    if (
      !project ||
      !resolvedPort ||
      mutationInFlightRef.current ||
      state.busy ||
      state.previews.length === 0
    )
      return;
    mutationInFlightRef.current = true;
    dispatch({ type: 'grant-started' });
    try {
      const snapshot = await resolvedPort.grant({
        previewIds: state.previews.map((preview) => preview.previewId),
        expiresAt: state.previews[0].expiresAt,
      });
      dispatch({ type: 'grant-succeeded', snapshot });
    } catch (error) {
      if (error instanceof AutomationAuthorizationMutationError) {
        dispatch({ type: 'grant-succeeded', snapshot: error.snapshot });
      }
      dispatch({
        type: 'grant-failed',
        error: errorMessage(error, 'Unable to grant unattended authorization.'),
      });
    } finally {
      mutationInFlightRef.current = false;
    }
  }, [project, resolvedPort, state]);

  const revoke = useCallback(
    async (targetId: string) => {
      if (!resolvedPort || mutationInFlightRef.current || state.busy) return;
      mutationInFlightRef.current = true;
      dispatch({ type: 'revoke-started' });
      try {
        const snapshot = await resolvedPort.revoke(targetId);
        dispatch({ type: 'revoke-succeeded', snapshot });
      } catch (error) {
        dispatch({
          type: 'revoke-failed',
          error: errorMessage(error, 'Unable to revoke unattended authorization.'),
        });
      } finally {
        mutationInFlightRef.current = false;
      }
    },
    [resolvedPort, state.busy]
  );

  return {
    state,
    toggleCapability,
    setExpiryHours,
    openConfirmation,
    closeConfirmation,
    grant,
    revoke,
  };
}
