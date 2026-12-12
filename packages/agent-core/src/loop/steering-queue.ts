/**
 * steering-queue — buffer mid-turn user messages and inject them between steps.
 *
 * Original New CC implementation. While a turn is running the user may add more
 * guidance ("also check X", "stop after this"). Those messages are pushed here
 * and drained by the loop at the start of each model step, so they are folded
 * into the conversation before the next model call rather than dropped or racing
 * the in-flight request.
 */

export class SteeringQueue {
  private pending: string[] = [];

  /** Enqueue a mid-turn user message. Blank input is ignored. */
  push(text: string): void {
    if (typeof text === 'string' && text.trim().length > 0) {
      this.pending.push(text);
    }
  }

  /** Return and clear all queued messages (in arrival order). */
  drain(): string[] {
    if (this.pending.length === 0) return [];
    const out = this.pending.slice();
    this.pending.length = 0;
    return out;
  }

  get size(): number {
    return this.pending.length;
  }
}
