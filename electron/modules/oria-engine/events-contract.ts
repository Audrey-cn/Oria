/**
 * Oria Core gateway event contract baseline.
 *
 * Sourced by `grep`-ing all `_emit(...)` and JSON-RPC `event` payloads out of
 * `runtime/oria-engine/tui_gateway/server.py` (lines 2000-18000) and the
 * `gateway.ready` event emitted by `runtime/oria-engine/tui_gateway/entry.py`
 * at startup. The TypeScript surface mirrors the `GatewayEvent` discriminated
 * union already declared in
 * `runtime/oria-engine/ui-tui/src/gatewayTypes.ts`, so the renderer and the
 * kernel agree on the same wire vocabulary.
 *
 * The lifecycle model is deliberately aligned with the Codex v2 "everything
 * is an item" model in `codex-rs/app-server-protocol/src/protocol/v2/turn.rs`
 * (see `TurnStatus::{Completed, Interrupted, Failed, InProgress}`). We
 * represent the same four-state vocabulary as the `OriaCoreTurnPhase` union so
 * that the New-CC shell can interpret Codex-style snapshot deltas and
 * Hermes-style event streams with one reducer.
 *
 * Whenever the Python backend adds or renames an event type, regenerate this
 * file from the source-of-truth grep and re-run the contract tests in
 * `tests/unit/oria-core-events-contract.test.ts`.
 */

/**
 * Phase tag for an event's position in the lifecycle.
 * Mirrors Codex's `TurnStatus` (Completed/Interrupted/Failed/InProgress)
 * and is the same vocabulary the snapshot reducer expects.
 */
export type OriaCoreEventPhase = 'start' | 'progress' | 'complete' | 'error' | 'interrupt';

/**
 * Canonical Oria Core gateway event types.
 *
 * Order matches the wire order in `GatewayEvent` (gatewayTypes.ts) and groups
 * events by their domain surface so a downstream consumer can pattern-match
 * the prefix (`message.*`, `turn.*`, `tool.*`, etc.) without a giant switch.
 */
export type OriaCoreEventType =
  // ── Gateway lifecycle ────────────────────────────────────────────
  | 'gateway.ready'
  | 'gateway.stderr'
  | 'gateway.protocol_error'
  | 'gateway.start_timeout'

  // ── Session lifecycle ─────────────────────────────────────────────
  | 'session.info'
  | 'session.updated'
  | 'session.usage'

  // ── Turn lifecycle (Codex "everything is an item") ────────────────
  | 'turn.start'
  | 'turn.completed'
  | 'turn.failed'
  | 'turn.error'
  | 'turn.interrupted'

  // ── Message streaming ─────────────────────────────────────────────
  | 'message.start'
  | 'message.delta'
  | 'message.interim'
  | 'message.complete'

  // ── Tool calls ─────────────────────────────────────────────────────
  | 'tool.start'
  | 'tool.progress'
  | 'tool.complete'
  | 'tool.generating'
  | 'tool.output_risk'

  // ── Reasoning / thinking ──────────────────────────────────────────
  | 'reasoning.delta'
  | 'reasoning.available'
  | 'thinking.delta'

  // ── Approvals & clarifications ────────────────────────────────────
  | 'approval.request'
  | 'approval.resolved'
  | 'clarify.request'
  | 'sudo.request'
  | 'sudo.expire'
  | 'secret.request'
  | 'secret.expire'

  // ── Subagent delegation ───────────────────────────────────────────
  | 'subagent.spawn_requested'
  | 'subagent.start'
  | 'subagent.thinking'
  | 'subagent.tool'
  | 'subagent.text'
  | 'subagent.progress'
  | 'subagent.complete'

  // ── Background tasks ──────────────────────────────────────────────
  | 'background.complete'

  // ── MoA (Mixture of Agents) ───────────────────────────────────────
  | 'moa.reference'
  | 'moa.aggregating'
  | 'moa.progress'
  | 'moa.phase'

  // ── Notifications ─────────────────────────────────────────────────
  | 'notification.show'
  | 'notification.clear'

  // ── UI / status ───────────────────────────────────────────────────
  | 'status.update'
  | 'reaction'
  | 'review.summary'
  | 'skin.changed'
  | 'dashboard.new_session_requested'

  // ── Voice & wake ──────────────────────────────────────────────────
  | 'voice.status'
  | 'voice.transcript'
  | 'voice.interrupted'
  | 'wake.detected'

  // ── Misc transport ────────────────────────────────────────────────
  | 'browser.progress'
  | 'terminal.close'
  | 'preview.restart.progress'
  | 'error'
  | 'billing.step_up.verification';

/**
 * Mapping from event type → lifecycle phase.
 *
 * Use this to derive a `OriaCoreTurnPhase` without a giant switch. The contract
 * test asserts each known event resolves to the correct phase.
 */
export const ORIA_CORE_EVENT_PHASE: Readonly<Record<OriaCoreEventType, OriaCoreEventPhase>> = {
  // gateway lifecycle
  'gateway.ready': 'complete',
  'gateway.stderr': 'progress',
  'gateway.protocol_error': 'error',
  'gateway.start_timeout': 'error',

  // session lifecycle
  'session.info': 'progress',
  'session.updated': 'progress',
  'session.usage': 'progress',

  // turn lifecycle
  'turn.start': 'start',
  'turn.completed': 'complete',
  'turn.failed': 'error',
  'turn.error': 'error',
  'turn.interrupted': 'interrupt',

  // message streaming
  'message.start': 'start',
  'message.delta': 'progress',
  'message.interim': 'progress',
  'message.complete': 'complete',

  // tool calls
  'tool.start': 'start',
  'tool.progress': 'progress',
  'tool.complete': 'complete',
  'tool.generating': 'progress',
  'tool.output_risk': 'progress',

  // reasoning
  'reasoning.delta': 'progress',
  'reasoning.available': 'complete',
  'thinking.delta': 'progress',

  // approvals
  'approval.request': 'progress',
  'approval.resolved': 'complete',
  'clarify.request': 'progress',
  'sudo.request': 'progress',
  'sudo.expire': 'complete',
  'secret.request': 'progress',
  'secret.expire': 'complete',

  // subagent
  'subagent.spawn_requested': 'start',
  'subagent.start': 'start',
  'subagent.thinking': 'progress',
  'subagent.tool': 'progress',
  'subagent.text': 'progress',
  'subagent.progress': 'progress',
  'subagent.complete': 'complete',

  // background
  'background.complete': 'complete',

  // MoA
  'moa.reference': 'progress',
  'moa.aggregating': 'progress',
  'moa.progress': 'progress',
  'moa.phase': 'progress',

  // notifications
  'notification.show': 'progress',
  'notification.clear': 'complete',

  // UI / status
  'status.update': 'progress',
  reaction: 'progress',
  'review.summary': 'progress',
  'skin.changed': 'progress',
  'dashboard.new_session_requested': 'progress',

  // voice
  'voice.status': 'progress',
  'voice.transcript': 'progress',
  'voice.interrupted': 'complete',
  'wake.detected': 'progress',

  // misc
  'browser.progress': 'progress',
  'terminal.close': 'complete',
  'preview.restart.progress': 'progress',
  error: 'error',
  'billing.step_up.verification': 'progress',
} as const;

/**
 * The shape of every event payload on the wire.
 *
 * Oria Core emits `{"method": "event", "params": {"type": "...", "payload": {...}, "session_id": "..."}}`
 * over the JSON-RPC stdio pipe. The kernel adapter maps that onto the
 * `OriaCoreEventContract` record so reducers and stores can pattern-match on
 * `type` without caring about the JSON-RPC envelope.
 */
export interface OriaCoreEventContract {
  /** Event discriminator — must be one of {@link OriaCoreEventType}. */
  type: OriaCoreEventType;

  /**
   * Event-specific payload. Kept as `Record<string, unknown>` because the
   * wire format is shaped per event type and the canonical per-type shape
   * lives in `runtime/oria-engine/ui-tui/src/gatewayTypes.ts`. Use the
   * discriminated `GatewayEvent` union from there for strict consumers.
   */
  payload: Record<string, unknown>;

  /**
   * Lifecycle phase tag — derived from {@link ORIA_CORE_EVENT_PHASE}.
   * Reducers can use this to fold an event stream into a Codex-style
   * `TurnStatus` without re-reading the type.
   */
  phase: OriaCoreEventPhase;

  /**
   * Optional session id. Gateway events emitted before a session exists
   * (such as `gateway.ready`) omit this.
   */
  session_id?: string;
}

/**
 * Well-known contracts that the snapshot test fixtures cover.
 *
 * Each contract names the lifecycle ordering the fixture must obey. The
 * `toMatchContract` matcher in `tests/matchers/to-match-contract.ts`
 * reads these to validate the NDJSON snapshots.
 */
export type OriaCoreContractName =
  'turn-lifecycle' | 'turn-error' | 'approval-flow' | 'subagent-flow';

/**
 * Spec describing the lifecycle sequence a fixture must satisfy.
 */
export interface OriaCoreContractSpec {
  /**
   * The required type sequence (each element must appear at least once, in
   * order, across the fixture). Streams may contain additional event types
   * between the listed anchors; the contract only constrains the anchor
   * ordering.
   */
  sequence: OriaCoreEventType[];

  /**
   * The terminal event that closes the contract. The fixture must end
   * (or contain as its final anchor) an event of this type.
   */
  terminal: OriaCoreEventType;

  /**
   * Optional pairing rule: every event of `pairs.request` in the fixture
   * must be matched by exactly one event of `pairs.response` with the same
   * `request_id` (or `tool_id`, depending on the contract) field.
   */
  pairs?: {
    request: OriaCoreEventType;
    response: OriaCoreEventType;
    /** Field name on the payload that links request to response. */
    idField: string;
  };
}

/**
 * Contract catalogue — used by the matcher and the unit tests.
 *
 * Kept in one place so adding a new fixture is a one-line change.
 */
export const ORIA_CORE_CONTRACTS: Readonly<Record<OriaCoreContractName, OriaCoreContractSpec>> = {
  'turn-lifecycle': {
    sequence: ['turn.start', 'message.start', 'message.complete', 'turn.completed'],
    terminal: 'turn.completed',
  },
  'turn-error': {
    sequence: ['turn.start', 'message.start', 'turn.error'],
    terminal: 'message.complete',
  },
  'approval-flow': {
    sequence: ['approval.request', 'approval.resolved'],
    terminal: 'turn.completed',
    pairs: { request: 'approval.request', response: 'approval.resolved', idField: 'request_id' },
  },
  'subagent-flow': {
    sequence: ['subagent.start', 'subagent.complete'],
    terminal: 'turn.completed',
  },
} as const;

/**
 * Type guard: narrow an arbitrary record down to `OriaCoreEventContract`.
 *
 * Returns false (rather than throwing) on missing or malformed input so the
 * matcher can collect every problem in a single pass instead of bailing on
 * the first bad event.
 */
export function isOriaCoreEvent(value: unknown): value is OriaCoreEventContract {
  if (!value || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  if (typeof v.type !== 'string') return false;
  if (!(v.type in ORIA_CORE_EVENT_PHASE)) return false;
  if (v.payload !== undefined && (v.payload === null || typeof v.payload !== 'object')) {
    return false;
  }
  if (v.session_id !== undefined && typeof v.session_id !== 'string') return false;
  return true;
}

/**
 * Project an event into the canonical {@link OriaCoreEventContract} shape,
 * filling in the `phase` field from {@link ORIA_CORE_EVENT_PHASE}.
 */
export function toOriaCoreEvent(raw: unknown): OriaCoreEventContract | null {
  if (!isOriaCoreEvent(raw)) return null;
  const type = raw.type as OriaCoreEventType;
  return {
    type,
    phase: ORIA_CORE_EVENT_PHASE[type],
    payload: (raw.payload as Record<string, unknown>) ?? {},
    ...(typeof raw.session_id === 'string' ? { session_id: raw.session_id } : {}),
  };
}
