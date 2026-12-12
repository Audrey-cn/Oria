/**
 * Baseline tests for hooks config parsing — hooks execute arbitrary user-provided
 * commands, so config validation is a security boundary.
 */
import { describe, it, expect } from 'vitest';
import { parseHookConfig } from '../../electron/modules/hooks/config';

describe('hooks config parser', () => {
  describe('valid configs', () => {
    it('returns empty config for null', () => {
      expect(parseHookConfig(null)).toEqual({});
    });

    it('returns empty config for non-object', () => {
      expect(parseHookConfig('string')).toEqual({});
    });

    it('parses a single hook definition', () => {
      const result = parseHookConfig({
        PreToolUse: [{ command: 'echo hello' }],
      });
      expect(result.PreToolUse).toHaveLength(1);
      expect(result.PreToolUse![0].command).toBe('echo hello');
    });

    it('parses hooks with matchers and timeouts', () => {
      const result = parseHookConfig({
        PreToolUse: [{ command: 'lint', matcher: 'write', timeoutMs: 5000 }],
      });
      expect(result.PreToolUse).toHaveLength(1);
      expect(result.PreToolUse![0].matcher).toBe('write');
      expect(result.PreToolUse![0].timeoutMs).toBe(5000);
    });

    it('filters out malformed entries', () => {
      const result = parseHookConfig({
        PreToolUse: [{ command: '' }, { command: 'valid' }, null, { notCommand: true }],
      });
      expect(result.PreToolUse).toHaveLength(1);
      expect(result.PreToolUse![0].command).toBe('valid');
    });

    it('ignores unknown event keys (only PreToolUse/PostToolUse/UserPromptSubmit recognized)', () => {
      const result = parseHookConfig({
        onUnknown: [{ command: 'bad' }],
        PreToolUse: [{ command: 'good' }],
      });
      // onUnknown is dropped; PreToolUse remains
      expect(result.PreToolUse).toHaveLength(1);
      expect((result as Record<string, unknown>).onUnknown).toBeUndefined();
    });

    it('handles non-array event values gracefully', () => {
      const result = parseHookConfig({
        PreToolUse: 'not-an-array',
      });
      expect(result.PreToolUse).toBeUndefined();
    });

    it('parses multiple event types', () => {
      const result = parseHookConfig({
        PreToolUse: [{ command: 'before' }],
        PostToolUse: [{ command: 'after' }],
        UserPromptSubmit: [{ command: 'submit' }],
      });
      expect(result.PreToolUse).toHaveLength(1);
      expect(result.PostToolUse).toHaveLength(1);
      expect(result.UserPromptSubmit).toHaveLength(1);
    });
  });
});
