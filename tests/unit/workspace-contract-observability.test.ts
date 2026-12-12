import { describe, expect, it } from 'vitest';
import {
  isWorkspaceContractViolationMessage,
  workspaceContractViolationRunEvent,
} from '@electron/modules/agent-bridge/utils';

describe('workspace contract observability', () => {
  it('recognizes workspace contract violation tool output', () => {
    expect(
      isWorkspaceContractViolationMessage(
        'Workspace contract violation: Path is blocked by workspace contract: /workspace/.git'
      )
    ).toBe(true);
  });

  it('maps a workspace contract violation into a visible run error event', () => {
    expect(
      workspaceContractViolationRunEvent({
        runId: 'run-1',
        stepId: 'tool-1',
        order: 3,
        toolName: 'write_file',
        input: { path: '/workspace/new-cc/.git/config' },
        message:
          'Workspace contract violation: Path is blocked by workspace contract: /workspace/new-cc/.git',
      })
    ).toMatchObject({
      eventType: 'run:step:error',
      kind: 'guardrail',
      title: 'Workspace boundary blocked write_file',
      error:
        'Workspace contract violation: Path is blocked by workspace contract: /workspace/new-cc/.git',
      turnItem: {
        type: 'tool',
        phase: 'error',
        status: 'error',
        risk: 'blocked',
        targets: [{ type: 'file', value: '/workspace/new-cc/.git/config' }],
      },
    });
  });
});
