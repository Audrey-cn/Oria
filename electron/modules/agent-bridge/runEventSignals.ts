/**
 * Main-process fan-out of a few agent run signals that other subsystems
 * (e.g. the automation event-trigger engine, C-3) want to react to, without
 * coupling them to AgentBridgeService internals or the renderer IPC channels.
 *
 * The shapes are a structural subset of the automations `AutomationEvent`, so a
 * signal can be handed straight to `dispatchAutomationEvent`.
 */

export type AgentAutomationSignal = { kind: 'session-end'; sessionId?: string };

type Listener = (signal: AgentAutomationSignal) => void;

const listeners = new Set<Listener>();

/** Subscribe to agent session-end signals. Returns unsubscribe. */
export function subscribeAgentRunEvents(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function emitAgentAutomationSignal(signal: AgentAutomationSignal): void {
  for (const listener of listeners) {
    try {
      listener(signal);
    } catch {
      /* a faulty subscriber must not disrupt agent streaming */
    }
  }
}
