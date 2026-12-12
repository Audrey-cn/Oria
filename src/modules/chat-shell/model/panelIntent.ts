export type PanelIntentReason =
  | 'user-click'
  | 'user-close'
  | 'agent-activity'
  | 'agent-complete'
  | 'attention-change'
  | 'navigation'
  | 'default';

export type PanelUrgency = 'passive' | 'suggested' | 'blocking';

export interface PanelIntent {
  panel: 'sidebar' | 'right' | 'bottom';
  reason: PanelIntentReason;
  urgency: PanelUrgency;
  targetView?: string;
  timestamp: number;
}

class PanelIntentTracker {
  private intents = new Map<string, PanelIntent>();

  record(
    panel: string,
    reason: PanelIntentReason,
    urgency: PanelUrgency = 'passive',
    targetView?: string
  ) {
    this.intents.set(panel, {
      panel: panel as PanelIntent['panel'],
      reason,
      urgency,
      targetView,
      timestamp: Date.now(),
    });
  }

  get(panel: string): PanelIntent | undefined {
    return this.intents.get(panel);
  }

  wasUserClosed(panel: string): boolean {
    const intent = this.intents.get(panel);
    return intent?.reason === 'user-close';
  }

  shouldAutoOpen(panel: string): boolean {
    const intent = this.intents.get(panel);
    if (!intent) return true;
    if (intent.reason === 'user-close') {
      const elapsed = Date.now() - intent.timestamp;
      if (elapsed < 60_000) return false;
    }
    return true;
  }

  getUrgency(panel: string): PanelUrgency {
    return this.intents.get(panel)?.urgency ?? 'passive';
  }

  clearStale() {
    const now = Date.now();
    for (const [key, intent] of this.intents) {
      if (now - intent.timestamp > 60_000 && intent.reason !== 'user-close') {
        this.intents.delete(key);
      }
    }
  }

  resetForNewRun() {
    for (const [key, intent] of this.intents) {
      if (intent.reason === 'user-close') continue;
      this.intents.delete(key);
    }
  }
}

export const panelIntentTracker = new PanelIntentTracker();

export function derivePanelIntentFromAttention(
  prevState: string,
  nextState: string,
  currentIntents: Map<string, PanelIntent>
): PanelIntent | null {
  if (nextState === 'intervention') {
    return {
      panel: 'right',
      reason: 'attention-change',
      urgency: 'blocking',
      timestamp: Date.now(),
    };
  }

  if (nextState === 'review') {
    const wasUserClosed = currentIntents.get('right')?.reason === 'user-close';
    if (wasUserClosed) return null;
    return {
      panel: 'right',
      reason: 'attention-change',
      urgency: 'suggested',
      targetView: 'changes',
      timestamp: Date.now(),
    };
  }

  if (nextState === 'quiet' && prevState !== 'quiet') {
    return {
      panel: 'right',
      reason: 'agent-complete',
      urgency: 'passive',
      timestamp: Date.now(),
    };
  }

  return null;
}
