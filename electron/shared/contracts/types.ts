export type AgentWorkspaceMode = 'guided' | 'strict' | 'autonomous-sandbox';

export interface WorkspaceContract {
  projectRoot: string;
  instructionsFile: 'AGENTS.md';
  readablePaths: string[];
  writablePaths: string[];
  blockedPaths: string[];
  allowedTools: string[];
  memoryPolicy: 'disabled' | 'proposal' | 'project-auto';
  writePolicy: 'diff-review' | 'direct-in-worktree' | 'direct';
}
