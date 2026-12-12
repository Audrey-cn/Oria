/**
 * Crash-restart policy: a pure decision function, mirroring the style of the
 * official desktop's `decideBootstrapRepair` — no hidden state, no timers,
 * exhaustive unit-testable matrix.
 *
 * The supervisor records every automatic restart timestamp; within `windowMs`
 * at most `maxRestarts` are granted, each delayed along the `backoffMs`
 * ladder. Once the window is saturated the decision is `exhausted` and the
 * supervisor stops at `crashed` with the forensics record surfaced to the
 * repair gate. Restarts always relaunch the SAME bundled Oria Core runtime —
 * never a silent fallback to any older kernel.
 */

export interface RestartDecision {
  restart: boolean;
  delayMs: number;
  reason: string;
}

export interface RestartPolicyInput {
  /** Epoch-ms timestamps of automatic restarts already granted. */
  recentRestarts: number[];
  now: number;
  maxRestarts?: number;
  windowMs?: number;
  backoffMs?: number[];
}

const DEFAULT_MAX_RESTARTS = 3;
const DEFAULT_WINDOW_MS = 5 * 60_000;
const DEFAULT_BACKOFF_MS = [1_000, 2_000, 5_000];

export function decideRestart(input: RestartPolicyInput): RestartDecision {
  const maxRestarts = input.maxRestarts ?? DEFAULT_MAX_RESTARTS;
  const windowMs = input.windowMs ?? DEFAULT_WINDOW_MS;
  const backoffMs = input.backoffMs ?? DEFAULT_BACKOFF_MS;

  const inWindow = input.recentRestarts.filter(
    (timestamp) => timestamp <= input.now && input.now - timestamp <= windowMs
  ).length;
  if (inWindow >= maxRestarts) {
    return { restart: false, delayMs: 0, reason: 'exhausted' };
  }
  const delayMs = backoffMs[inWindow] ?? backoffMs[backoffMs.length - 1] ?? 0;
  return { restart: true, delayMs, reason: 'crash-recovery' };
}
