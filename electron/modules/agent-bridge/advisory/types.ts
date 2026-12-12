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

export type AdvisoryCandidateSource = 'saved' | 'login-shell' | 'process' | 'common';

export interface AdvisoryCandidate {
  invocationPath: string;
  resolvedPath?: string;
  source: AdvisoryCandidateSource;
  usable: boolean;
  isSymlink?: boolean;
  message?: string;
}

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
  candidates: AdvisoryCandidate[];
  desktopOnly?: boolean;
}

export interface AdvisoryBindingState {
  bindings: Partial<Record<AdvisoryAgentId, { executablePath: string }>>;
  acknowledgements: Partial<Record<AdvisoryAgentId, boolean>>;
}

export interface AdvisoryCommandResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  timedOut?: boolean;
}

export interface AdvisoryCommandOptions {
  timeoutMs: number;
  env?: NodeJS.ProcessEnv;
}

export type AdvisoryCommandRunner = (
  executablePath: string,
  args: readonly string[],
  options: AdvisoryCommandOptions
) => Promise<AdvisoryCommandResult>;

export interface AdvisoryRunRequest {
  sessionId: string;
  agentId: AdvisoryAgentId;
  task: string;
  projectRoot: string;
}

export interface AdvisoryManagementResult {
  ok: boolean;
  diagnostic?: SubAgentDiagnostic;
  error?: string;
  code?: 'DESKTOP_ONLY' | 'INVALID_AGENT' | 'INVALID_PATH' | 'NOT_READY';
}
