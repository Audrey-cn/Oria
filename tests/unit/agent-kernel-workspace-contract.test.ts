import { describe, expect, it } from 'vitest';
import { join, resolve } from 'node:path';
import {
  buildWorkspaceContract,
  enforceWorkspaceContract,
} from '@electron/modules/agent-bridge/kernel';

describe('workspace contract', () => {
  it('builds a conservative project boundary contract for external kernels', () => {
    const projectRoot = resolve('workspace', 'new-cc');

    expect(buildWorkspaceContract(projectRoot)).toEqual({
      projectRoot,
      instructionsFile: 'AGENTS.md',
      readablePaths: [projectRoot],
      writablePaths: [projectRoot],
      blockedPaths: [
        join(projectRoot, '.git'),
        join(projectRoot, 'node_modules'),
        join(projectRoot, 'dist'),
        join(projectRoot, '.log'),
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
      memoryPolicy: 'proposal',
      writePolicy: 'diff-review',
    });
  });

  it('blocks tools that are not declared in the workspace contract', () => {
    const contract = buildWorkspaceContract('/workspace/new-cc');

    expect(
      enforceWorkspaceContract(contract, 'browser.open', {
        url: 'https://example.com',
      })
    ).toEqual({
      allowed: false,
      reason: 'Tool is not allowed by workspace contract: browser.open',
    });
  });

  it('allows native core and browser tools used by the in-process kernel', () => {
    const contract = buildWorkspaceContract('/workspace/new-cc');

    expect(
      enforceWorkspaceContract(contract, 'fetch_web_content', {
        requests: [{ url: 'https://example.com', prompt: 'Read the page' }],
      })
    ).toMatchObject({ allowed: true });
    expect(
      enforceWorkspaceContract(contract, 'search_web', {
        query: 'Hermes Agent review',
      })
    ).toMatchObject({ allowed: true });
    expect(
      enforceWorkspaceContract(contract, 'validate_research_evidence', {
        taskType: 'overview',
        claims: [],
      })
    ).toMatchObject({ allowed: true });
    expect(
      enforceWorkspaceContract(contract, 'run_commands', {
        commands: ['curl -I https://example.com'],
      })
    ).toMatchObject({ allowed: true });
    expect(
      enforceWorkspaceContract(contract, 'browser_navigate', {
        url: 'https://example.com',
      })
    ).toMatchObject({ allowed: true });
    expect(
      enforceWorkspaceContract(contract, 'runSubagentTeam', {
        subtasks: [
          { label: 'one', prompt: 'Inspect one area.' },
          { label: 'two', prompt: 'Inspect another area.' },
        ],
      })
    ).toMatchObject({ allowed: true });
    expect(
      enforceWorkspaceContract(contract, 'runSubagent', {
        description: 'inspect one area',
        prompt: 'Inspect one area of the project.',
      })
    ).toMatchObject({ allowed: true });
    expect(
      enforceWorkspaceContract(contract, 'memory.search', { query: 'release codename' })
    ).toMatchObject({ allowed: true });
    expect(
      enforceWorkspaceContract(contract, 'skill.search', { query: 'document helper' })
    ).toMatchObject({ allowed: true });
    expect(
      enforceWorkspaceContract(contract, 'skill.load', { name: 'document-helper' })
    ).toMatchObject({ allowed: true });
    expect(enforceWorkspaceContract(contract, 'computer_use_screenshot', {})).toMatchObject({
      allowed: true,
    });
    expect(enforceWorkspaceContract(contract, 'cua_click', { x: 10, y: 20 })).toMatchObject({
      allowed: true,
    });
  });

  it('builds strict and autonomous sandbox workspace policies', () => {
    expect(buildWorkspaceContract('/workspace/new-cc', 'strict')).toEqual(
      expect.objectContaining({
        memoryPolicy: 'disabled',
        writePolicy: 'diff-review',
      })
    );

    expect(buildWorkspaceContract('/workspace/new-cc', 'autonomous-sandbox')).toEqual(
      expect.objectContaining({
        memoryPolicy: 'proposal',
        writePolicy: 'direct-in-worktree',
      })
    );
  });
});
