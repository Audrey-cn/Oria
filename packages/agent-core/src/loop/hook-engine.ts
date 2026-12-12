/**
 * HookEngine — lifecycle extension points around a turn.
 *
 * Original New CC implementation. Hosts register observers/policies that run at
 * turn start/end and around each tool call. A `before-tool` hook may BLOCK a call
 * (returns `{ block: true }`), which the loop turns into a synthetic error result
 * the model can observe — without coupling the loop to any specific policy.
 */

import type { StopReason } from '../contracts/events';

export interface HookContext {
  threadId: string;
  turnId: string;
}

export interface BeforeToolEvent {
  toolName: string;
  input: Record<string, unknown>;
}

export interface AfterToolEvent {
  toolName: string;
  /** The tool's input (so post-tool hooks can inspect what was written). */
  input: Record<string, unknown>;
  output: string;
  isError?: boolean;
}

export interface BeforeToolDecision {
  block?: boolean;
  reason?: string;
}

export interface AfterToolDecision {
  /** Text to append to the tool result so the model observes the feedback. */
  appendToResult?: string;
}

export interface AgentHooks {
  onTurnStart?(ctx: HookContext): void | Promise<void>;
  onTurnEnd?(ctx: HookContext & { stopReason: StopReason }): void | Promise<void>;
  onBeforeTool?(
    event: BeforeToolEvent,
    ctx: HookContext
  ): BeforeToolDecision | void | Promise<BeforeToolDecision | void>;
  onAfterTool?(
    event: AfterToolEvent,
    ctx: HookContext
  ): AfterToolDecision | void | Promise<AfterToolDecision | void>;
}

export class HookEngine {
  private readonly hooks: AgentHooks[] = [];

  register(hooks: AgentHooks): () => void {
    this.hooks.push(hooks);
    return () => {
      const index = this.hooks.indexOf(hooks);
      if (index >= 0) this.hooks.splice(index, 1);
    };
  }

  async turnStart(ctx: HookContext): Promise<void> {
    for (const hook of this.hooks) {
      await hook.onTurnStart?.(ctx);
    }
  }

  async turnEnd(ctx: HookContext & { stopReason: StopReason }): Promise<void> {
    for (const hook of this.hooks) {
      await hook.onTurnEnd?.(ctx);
    }
  }

  /** Returns the first blocking decision, or `{}` when all hooks allow. */
  async beforeTool(event: BeforeToolEvent, ctx: HookContext): Promise<BeforeToolDecision> {
    for (const hook of this.hooks) {
      const decision = await hook.onBeforeTool?.(event, ctx);
      if (decision && decision.block) return decision;
    }
    return {};
  }

  /** Runs post-tool hooks; returns combined text to append to the tool result. */
  async afterTool(event: AfterToolEvent, ctx: HookContext): Promise<string> {
    const appended: string[] = [];
    for (const hook of this.hooks) {
      const decision = await hook.onAfterTool?.(event, ctx);
      if (decision && decision.appendToResult) appended.push(decision.appendToResult);
    }
    return appended.join('\n\n');
  }
}
