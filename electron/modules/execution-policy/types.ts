export type PermissionSurface =
  'shell' | 'file' | 'network' | 'browser' | 'desktop' | 'mcp' | 'subagent';

export type PermissionSource = 'interactive' | 'automation' | 'subagent';
export type PermissionRunMode = 'strict' | 'standard' | 'free' | 'full-auto';
export type PermissionRisk = 'safe' | 'cautious' | 'dangerous' | 'hardline';

export type PermissionTargetKind =
  'path' | 'url' | 'host' | 'process' | 'service' | 'tool' | 'resource' | 'command' | 'unknown';

export interface PermissionTarget {
  kind: PermissionTargetKind;
  value: string;
  normalizedValue: string;
  access?: 'read' | 'write' | 'execute' | 'connect' | 'control';
  metadata?: Readonly<Record<string, string | number | boolean>>;
}

export interface ParsedExecutable {
  name: string;
  path: string;
  argv: string[];
  segmentIndex: number;
  wrapper?: boolean;
}

export interface ParsedCommandSegment {
  operator: 'start' | ';' | 'newline' | '&&' | '||' | '|' | '&';
  source: string;
  argv: string[];
  assignments: Readonly<Record<string, string>>;
}

export interface ParsedRedirect {
  operator: '<' | '<<' | '<<<' | '>' | '>>' | '<>' | '>|' | '>&' | '<&' | '&>' | '&>>';
  target: string;
  fileDescriptor?: number;
}

export interface ParsedSubstitution {
  kind: 'command' | 'backtick';
  source: string;
  depth: number;
}

export type CommandAmbiguity =
  | 'unclosed-single-quote'
  | 'unclosed-double-quote'
  | 'unclosed-backtick'
  | 'unclosed-substitution'
  | 'unbalanced-grouping'
  | 'missing-redirect-target'
  | 'dynamic-executable'
  | 'dynamic-redirect-target'
  | 'unsupported-heredoc'
  | 'unsupported-control-flow'
  | 'unsupported-function'
  | 'unsupported-eval'
  | 'unsupported-shell-dialect'
  | 'unsupported-encoded-command'
  | 'unsupported-indirect-execution'
  | 'unsupported-expansion';

export interface ParsedCommand {
  sourceKind: 'shell' | 'structured';
  source: string;
  display: string;
  redactedDisplay: string;
  cwd?: string;
  argv?: string[];
  segments: ParsedCommandSegment[];
  executables: ParsedExecutable[];
  redirects: ParsedRedirect[];
  substitutions: ParsedSubstitution[];
  ambiguities: CommandAmbiguity[];
  tokenCount: number;
  maxDepth: number;
}

export interface StructuredCommandInput {
  command: string;
  args?: readonly string[];
  cwd?: string;
}

export interface CommandParseLimits {
  maxLength?: number;
  maxTokens?: number;
  maxDepth?: number;
  maxSegments?: number;
}

export type CommandParseResult =
  { ok: true; command: ParsedCommand } | { ok: false; ruleId: string; reason: string };

export interface PermissionRequest {
  requestId: string;
  sessionId: string;
  runId: string;
  toolCallId: string;
  surface: PermissionSurface;
  action: string;
  targets: PermissionTarget[];
  source: PermissionSource;
  environment: 'local' | 'container' | 'remote';
  runMode: PermissionRunMode;
  workspaceRoot?: string;
  /** Main-process project identity required by durable unattended grants. */
  projectId?: string;
  /** Main-process automation subject; renderer input is never authoritative. */
  automationId?: string;
  /** Version/fingerprint of the compiled policy used for this request. */
  policyVersion?: string;
  policyFingerprint?: string;
  /** Canonical origins observed for this exact effect. */
  networkOrigins?: string[];
  command?: ParsedCommand;
  toolName?: string;
}

export interface PermissionDecision {
  decision: 'allow' | 'prompt' | 'deny' | 'unavailable';
  ruleId: string;
  risk: PermissionRisk;
  reason: string;
  decisionSource:
    'mode' | 'hardline' | 'user-deny' | 'grant' | 'smart-review' | 'user' | 'capability';
  grantScope?: 'once' | 'session' | 'always';
  recoverable: boolean;
  recoveryAction?: 'request-approval' | 'open-system-settings' | 'install-tool' | 'connect-service';
  /** Canonical risk rule used to bind an in-memory execution authorization. */
  normalizedRuleKey?: string;
  /** Complete policy fingerprint used for this decision. */
  policyFingerprint?: string;
}

export interface PolicyProfile {
  version: string;
  runMode: PermissionRunMode;
  source: PermissionSource;
  environment: PermissionRequest['environment'];
  allowRecoverableWithoutPrompt: boolean;
  requireApprovalForEffects: boolean;
  smartReviewEnabled: boolean;
  requireDurableGrantForUnattended: boolean;
}

export interface RiskClassification {
  risk: Exclude<PermissionRisk, 'hardline'>;
  ruleId: string;
  reason: string;
  recoverable: true;
}

export interface UserDenyRule {
  id: string;
  pattern: string;
}

export interface CompiledUserDenyRule {
  id: string;
  pattern: string;
  normalizedPattern: string;
}
