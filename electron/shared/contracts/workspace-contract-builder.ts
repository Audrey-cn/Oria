import { join, resolve } from 'path';
import type { AgentWorkspaceMode, WorkspaceContract } from './types';

export function buildWorkspaceContract(
  projectRoot: string,
  mode: AgentWorkspaceMode = 'guided'
): WorkspaceContract {
  const root = resolve(projectRoot);
  const policies = workspaceModePolicies(mode);

  return {
    projectRoot: root,
    instructionsFile: 'AGENTS.md',
    readablePaths: [root],
    writablePaths: [root],
    blockedPaths: [
      join(root, '.git'),
      join(root, 'node_modules'),
      join(root, 'dist'),
      join(root, '.log'),
    ],
    allowedTools: [
      'filesystem.read',
      'filesystem.write',
      'shell.run',
      'git.diff',
      'git.status',
      'memory.propose',
      'memory.search',
      'skill.propose',
      'skill.search',
      'skill.load',
      'runSubagent',
      'runSubagentTeam',
      'run_browser_subagent',
      'resume_browser_subagent',
      'define_subagent',
      'send_message',
      'run_workflow',
      'update_focus',
      'update_steps',
      'ask_question',
      'manage_task',
      'delegate_batch',
      'automation_create',
      'automation_list',
      'automation_run',
      'checkpoint_create',
      'checkpoint_list',
      'checkpoint_restore',
      'read_files',
      'search_codebase',
      'search_web',
      'run_commands',
      'edit_file',
      'apply_patch',
      'fetch_web_content',
      'search_github_repositories',
      'validate_research_evidence',
      'editor',
      'browser_*',
      'computer_use_*',
      'cua_*',
      'mcp_*',
    ],
    ...policies,
  };
}

function workspaceModePolicies(
  mode: AgentWorkspaceMode
): Pick<WorkspaceContract, 'memoryPolicy' | 'writePolicy'> {
  if (mode === 'strict') {
    return {
      memoryPolicy: 'disabled',
      writePolicy: 'diff-review',
    };
  }

  if (mode === 'autonomous-sandbox') {
    return {
      memoryPolicy: 'proposal',
      writePolicy: 'direct-in-worktree',
    };
  }

  return {
    memoryPolicy: 'proposal',
    writePolicy: 'diff-review',
  };
}
