import type { OriaCoreModelIdentity } from './oriaCoreModelCatalog';
import type { OriaCoreHostEventView } from './types';
import { isReasoningEffortRejection, markReasoningEffortRejected } from './reasoningCapability';

// Runtime IDs, rather than the currently focused composer, fence late error events.
const sessionModels = new Map<string, OriaCoreModelIdentity>();
const turnModels = new Map<string, OriaCoreModelIdentity>();

export function rememberReasoningSessionModel(sessionId: string, identity: OriaCoreModelIdentity) {
  sessionModels.set(sessionId, { ...identity });
}

export function observeReasoningRuntimeEvent(event: Omit<OriaCoreHostEventView, 'ownerId'>): void {
  if (event.type === 'host.runtime-exit') {
    sessionModels.clear();
    turnModels.clear();
    return;
  }
  if (!event.session_id) return;
  const payload =
    event.payload && typeof event.payload === 'object'
      ? (event.payload as Record<string, unknown>)
      : {};
  if (event.type === 'session.info') {
    if (
      typeof payload.provider === 'string' &&
      payload.provider &&
      typeof payload.model === 'string' &&
      payload.model
    ) {
      rememberReasoningSessionModel(event.session_id, {
        provider: payload.provider,
        model: payload.model,
      });
    } else {
      // A new route without a public provider cannot inherit the old route's identity.
      sessionModels.delete(event.session_id);
    }
    return;
  }
  if (event.type === 'session.closed') {
    sessionModels.delete(event.session_id);
    turnModels.delete(event.session_id);
    return;
  }
  if (event.type === 'message.start') {
    const identity = sessionModels.get(event.session_id);
    if (identity) turnModels.set(event.session_id, identity);
    else turnModels.delete(event.session_id);
    return;
  }
  const failed =
    event.type === 'error' ||
    event.type === 'agent.error' ||
    (event.type === 'message.complete' && payload.status === 'error');
  const identity = turnModels.get(event.session_id) ?? sessionModels.get(event.session_id);
  const recoveredRejection =
    event.type === 'status.update' && payload.kind === 'reasoning_effort.unsupported';
  if (
    identity &&
    (recoveredRejection ||
      (failed && isReasoningEffortRejection(payload.message ?? payload.error ?? payload.text)))
  ) {
    markReasoningEffortRejected(identity);
  }
  if (event.type === 'message.complete') turnModels.delete(event.session_id);
}
