import { describe, it, expect } from 'vitest';
import {
  shouldAutoApprove,
  DEFAULT_AUTO_APPROVE_CONFIG,
} from '@electron/modules/agent-bridge/auto-approve';

describe('shouldAutoApprove', () => {
  it('auto-approves safe tools', () => {
    expect(shouldAutoApprove('read_file', 'safe', DEFAULT_AUTO_APPROVE_CONFIG)).toBe(true);
  });

  it('does not auto-approve dangerous tools', () => {
    expect(shouldAutoApprove('execute_command', 'dangerous', DEFAULT_AUTO_APPROVE_CONFIG)).toBe(
      false
    );
  });

  it('approves cautious tools when in tools list', () => {
    expect(
      shouldAutoApprove('write_file', 'cautious', {
        tools: ['write_file'],
        riskLevels: ['cautious'],
        alwaysAllowPatterns: [],
      })
    ).toBe(true);
    expect(shouldAutoApprove('write_file', 'cautious', DEFAULT_AUTO_APPROVE_CONFIG)).toBe(false);
  });

  it('approves cautious tools matching alwaysAllowPatterns', () => {
    expect(
      shouldAutoApprove('read_file', 'cautious', {
        tools: [],
        riskLevels: [],
        alwaysAllowPatterns: ['read_.*'],
      })
    ).toBe(true);
  });
});
