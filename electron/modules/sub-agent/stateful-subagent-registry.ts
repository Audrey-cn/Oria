import type { SubAgentRole } from '../agent-bridge/sub-agent/types';

const MAX_RETAINED_TURNS = 4;
const MAX_RETAINED_TEXT_LENGTH = 4096;

export interface SubAgentConversation {
  conversationId: string;
  role: SubAgentRole;
  status: 'running' | 'idle' | 'killed';
  turnCount: number;
  workspacePath?: string;
  updatedAtMs: number;
}

interface TurnOutput {
  result?: string;
  error?: string;
}

interface RetainedTurn extends TurnOutput {
  prompt: string;
}

interface TurnRequest {
  conversationId: string;
  workspacePath?: string;
  prompt: string;
  history: readonly Readonly<RetainedTurn>[];
  signal: AbortSignal;
}

interface StartSubAgent {
  conversationId: string;
  role: SubAgentRole;
  parentSessionId?: string;
  workspacePath?: string;
  runTurn(request: TurnRequest): Promise<TurnOutput>;
  cleanupWorkspace?(): Promise<void> | void;
}

interface SessionEntry {
  state: SubAgentConversation;
  owner?: string;
  history: RetainedTurn[];
  runTurn: StartSubAgent['runTurn'];
  cleanupWorkspace?: StartSubAgent['cleanupWorkspace'];
  activeTurn?: { controller: AbortController; done: Promise<TurnOutput> };
  killing?: Promise<void>;
}

export class StatefulSubAgentRegistry {
  private readonly sessions = new Map<string, SessionEntry>();

  constructor(private readonly capacity = 32) {
    if (!Number.isSafeInteger(capacity) || capacity < 1) {
      throw new Error('Sub-agent session capacity must be a positive integer.');
    }
  }

  async startSubagent(options: StartSubAgent, prompt: string) {
    const message = this.requirePrompt(prompt);
    const { conversationId, role, workspacePath, parentSessionId, runTurn, cleanupWorkspace } =
      options;
    while (this.sessions.size >= this.capacity && !this.sessions.has(conversationId)) {
      const oldest = [...this.sessions.values()].find(({ activeTurn }) => activeTurn === undefined);
      if (!oldest) throw new Error('The sub-agent registry is full of running sessions.');
      const evictedId = oldest.state.conversationId;
      await this.killSubagent(evictedId);
      if (this.sessions.get(evictedId) === oldest) this.sessions.delete(evictedId);
    }
    if (this.sessions.has(conversationId)) {
      throw new Error(`Sub-agent conversation "${conversationId}" already exists.`);
    }

    const entry: SessionEntry = {
      state: {
        conversationId,
        role,
        workspacePath,
        status: 'idle',
        turnCount: 0,
        updatedAtMs: Date.now(),
      },
      owner: parentSessionId,
      history: [],
      runTurn,
      cleanupWorkspace,
    };
    this.sessions.set(conversationId, entry);
    return this.run(entry, message);
  }

  async continueSubagent(conversationId: string, followUpPrompt: string, parentSessionId?: string) {
    const entry = this.find(conversationId, parentSessionId);
    if (!entry) throw new Error(`Sub-agent conversation "${conversationId}" not found.`);
    if (entry.state.status !== 'idle') {
      throw new Error(`Sub-agent conversation "${conversationId}" is ${entry.state.status}.`);
    }
    return this.run(entry, this.requirePrompt(followUpPrompt));
  }

  listSubagents(parentSessionId?: string): SubAgentConversation[] {
    return [...this.sessions.values()]
      .filter((entry) => parentSessionId === undefined || entry.owner === parentSessionId)
      .map(({ state }) => ({ ...state }));
  }

  async killSubagent(conversationId: string, parentSessionId?: string): Promise<boolean> {
    const entry = this.find(conversationId, parentSessionId);
    if (!entry) return false;
    if (entry.killing) {
      await entry.killing;
      return false;
    }
    const newlyKilled = entry.state.status !== 'killed';
    if (!newlyKilled && !entry.cleanupWorkspace) return false;

    const { activeTurn } = entry;
    entry.state.status = 'killed';
    entry.history = [];
    this.touch(entry);
    entry.killing = Promise.resolve().then(async () => {
      await activeTurn?.done.catch(() => undefined);
      await entry.cleanupWorkspace?.();
      entry.cleanupWorkspace = undefined;
    });
    activeTurn?.controller.abort();
    try {
      await entry.killing;
    } finally {
      entry.killing = undefined;
    }
    return newlyKilled;
  }

  async killAllSubagents(parentSessionId?: string): Promise<string[]> {
    const conversations = this.listSubagents(parentSessionId);
    const killed = await Promise.all(
      conversations.map(async ({ conversationId }) =>
        (await this.killSubagent(conversationId, parentSessionId)) ? conversationId : undefined
      )
    );
    return killed.filter((id) => id !== undefined);
  }

  private find(conversationId: string, parentSessionId?: string): SessionEntry | undefined {
    const entry = this.sessions.get(conversationId);
    return parentSessionId === undefined || entry?.owner === parentSessionId ? entry : undefined;
  }

  private requirePrompt(prompt: string): string {
    const message = prompt.trim();
    if (!message) throw new Error('Sub-agent prompt is required.');
    return message;
  }

  private touch(entry: SessionEntry): void {
    entry.state.updatedAtMs = Date.now();
    // Map iteration order tracks recency even when timestamps tie.
    this.sessions.delete(entry.state.conversationId);
    this.sessions.set(entry.state.conversationId, entry);
  }

  private async run(entry: SessionEntry, prompt: string) {
    const { conversationId, workspacePath } = entry.state;
    const controller = new AbortController();
    entry.state.status = 'running';
    this.touch(entry);
    const done = Promise.resolve().then(() => {
      controller.signal.throwIfAborted();
      return entry.runTurn({
        conversationId,
        workspacePath,
        prompt,
        history: entry.history.map((turn) => ({ ...turn })),
        signal: controller.signal,
      });
    });
    entry.activeTurn = { controller, done };

    const killedOutput = { conversationId, error: 'Sub-agent conversation was killed.' };
    try {
      const output = await done;
      if (controller.signal.aborted) return killedOutput;
      const turn: RetainedTurn = { prompt: prompt.slice(0, MAX_RETAINED_TEXT_LENGTH) };
      if (output.result !== undefined)
        turn.result = output.result.slice(0, MAX_RETAINED_TEXT_LENGTH);
      if (output.error !== undefined) turn.error = output.error.slice(0, MAX_RETAINED_TEXT_LENGTH);
      entry.history = [...entry.history.slice(1 - MAX_RETAINED_TURNS), turn];
      return { ...output, conversationId };
    } catch (error) {
      if (controller.signal.aborted) return killedOutput;
      throw error;
    } finally {
      entry.activeTurn = undefined;
      if (entry.state.status === 'running') {
        entry.state.turnCount += 1;
        entry.state.status = 'idle';
        this.touch(entry);
      }
    }
  }
}
