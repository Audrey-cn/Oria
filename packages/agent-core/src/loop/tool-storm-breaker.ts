/**
 * ToolStormBreaker — circuit breaker for runaway tool-call loops.
 *
 * Original New CC implementation. The behavior goal (stop a model that gets
 * stuck re-issuing the same tool call from spinning a turn forever) is a generic
 * resilience pattern; the mechanism and code here are our own.
 *
 * Mechanism: a bounded sliding window of recent call signatures. A signature is
 * `toolName` + a canonical (key-sorted) JSON of the input, so equivalent inputs
 * hash identically. When a signature's occurrence count inside the window
 * reaches `repeatThreshold`, that call is judged a storm and the breaker trips.
 */

export interface ToolStormBreakerOptions {
  /** How many recent calls to remember. */
  windowSize?: number;
  /** Identical-signature count within the window that trips the breaker. */
  repeatThreshold?: number;
}

export interface StormInspection {
  tripped: boolean;
  signature: string;
  /** Occurrences of this signature currently in the window. */
  count: number;
}

export class ToolStormBreaker {
  private readonly window: string[] = [];
  private readonly windowSize: number;
  private readonly repeatThreshold: number;
  private trips = 0;

  constructor(options: ToolStormBreakerOptions = {}) {
    this.windowSize = Math.max(1, options.windowSize ?? 10);
    this.repeatThreshold = Math.max(2, options.repeatThreshold ?? 3);
  }

  /** Record a call and report whether it constitutes a storm. */
  inspect(toolName: string, input: unknown): StormInspection {
    const signature = `${toolName}::${canonicalize(input)}`;
    this.window.push(signature);
    if (this.window.length > this.windowSize) this.window.shift();
    let count = 0;
    for (const entry of this.window) {
      if (entry === signature) count += 1;
    }
    const tripped = count >= this.repeatThreshold;
    if (tripped) this.trips += 1;
    return { tripped, signature, count };
  }

  /** Total number of trips so far (used for a per-turn hard cap). */
  get tripCount(): number {
    return this.trips;
  }
}

function canonicalize(value: unknown): string {
  try {
    return JSON.stringify(sortKeys(value));
  } catch {
    return String(value);
  }
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value && typeof value === 'object') {
    const source = value as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(source).sort()) {
      sorted[key] = sortKeys(source[key]);
    }
    return sorted;
  }
  return value;
}
