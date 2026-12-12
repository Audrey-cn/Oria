/** Renderer-facing contract for explicitly invoked read-only advisory agents. */
export type AdvisoryAgentId = 'codex' | 'claude-code';

export type SubAgentHealth =
  | 'checking'
  | 'ready'
  | 'not-found'
  | 'needs-auth'
  | 'broken-link'
  | 'version-failed'
  | 'capability-failed'
  | 'launch-failed';

export interface SubAgentDiagnostic {
  agentId: AdvisoryAgentId;
  displayName: string;
  health: SubAgentHealth;
  invocationPath?: string;
  resolvedPath?: string;
  version?: string;
  checkedAt: string;
  acknowledged: boolean;
  failureStage?: 'discovery' | 'version' | 'auth' | 'capability' | 'launch';
  message?: string;
  authCommand: 'codex login' | 'claude';
  candidates: Array<{
    invocationPath: string;
    resolvedPath?: string;
    source: 'saved' | 'login-shell' | 'process' | 'common';
    usable: boolean;
    isSymlink?: boolean;
    message?: string;
  }>;
  desktopOnly?: boolean;
}

export interface AdvisoryManagementResult {
  ok: boolean;
  diagnostic?: SubAgentDiagnostic;
  error?: string;
  code?: 'DESKTOP_ONLY' | 'INVALID_AGENT' | 'INVALID_PATH' | 'NOT_READY';
}
