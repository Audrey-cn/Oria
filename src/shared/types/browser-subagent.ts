export interface BrowserSubagentSessionSummary {
  browserSessionId: string;
  parentSessionId?: string;
  role: string;
  status: 'idle' | 'running' | 'paused_for_user' | 'error' | 'disposed';
  pauseReason: string;
  finalUrl?: string;
  updatedAt: string;
}

interface BrowserSubagentPreloadApi {
  getSubagentSessions(): Promise<BrowserSubagentSessionSummary[]>;
  onSubagentStateChanged(callback: (session: BrowserSubagentSessionSummary) => void): () => void;
  resumeSubagent(request: {
    browserSessionId: string;
    instruction?: string;
    scopeId?: string;
  }): Promise<{ ok: boolean; status?: BrowserSubagentSessionSummary['status']; error?: string }>;
  takeOver(request: { browserSessionId: string }): Promise<{ ok: boolean; error?: string }>;
}

/** The browser feature gate and older preload versions can omit these methods. */
export function getBrowserSubagentApi(): Partial<BrowserSubagentPreloadApi> | undefined {
  return window.electronAPI?.browser as Partial<BrowserSubagentPreloadApi> | undefined;
}
