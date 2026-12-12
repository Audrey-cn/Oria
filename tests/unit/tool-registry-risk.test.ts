import { describe, it, expect } from 'vitest';
import {
  classifyRisk,
  shouldAutoApprove,
  approvalTimeoutMs,
  allowKey,
  normalizeRiskText,
  stringifyForRisk,
  DEFAULT_PERMISSION_POLICY,
  APPROVAL_TIMEOUT_BY_RISK,
} from '@electron/modules/tool-registry/risk-classification';

// ── classifyRisk ──────────────────────────────────────────────────────

describe('classifyRisk', () => {
  it('classifies read-only tools as safe/read', () => {
    const result = classifyRisk('read_file', { path: '/tmp/test.ts' });
    expect(result.risk).toBe('safe');
    expect(result.category).toBe('read');
  });

  it('classifies search tools as safe/read', () => {
    const result = classifyRisk('search_files', { pattern: 'hello' });
    expect(result.risk).toBe('safe');
    expect(result.category).toBe('read');
  });

  it('classifies write tools as cautious/write', () => {
    const result = classifyRisk('write_file', { path: '/tmp/test.ts' });
    expect(result.risk).toBe('cautious');
    expect(result.category).toBe('write');
  });

  it('classifies edit tools as cautious/write', () => {
    const result = classifyRisk('edit_file', { path: '/tmp/test.ts' });
    expect(result.risk).toBe('cautious');
    expect(result.category).toBe('write');
  });

  it('classifies exec tool as dangerous/shell', () => {
    // 'exec' matches the shell regex directly
    const result = classifyRisk('exec', { command: 'ls' });
    expect(result.risk).toBe('dangerous');
    expect(result.category).toBe('shell');
  });

  it('classifies bash as dangerous (rm in input triggers destructive first)', () => {
    // normalizeRiskText: "bash command rm rf /" → destructive regex matches "rm"
    const result = classifyRisk('bash', { command: 'rm -rf /' });
    expect(result.risk).toBe('dangerous');
    expect(result.category).toBe('destructive');
  });

  it('classifies delete tools as dangerous/destructive', () => {
    const result = classifyRisk('delete_file', { path: '/tmp/test.ts' });
    expect(result.risk).toBe('dangerous');
    expect(result.category).toBe('destructive');
  });

  it('classifies rm commands as dangerous/destructive', () => {
    const result = classifyRisk('terminal', { command: 'rm -rf /tmp' });
    expect(result.risk).toBe('dangerous');
    expect(result.category).toBe('destructive');
  });

  it('classifies terminal with mkdir as dangerous/shell (terminal matches shell regex first)', () => {
    // normalizeRiskText: "terminal command mkdir test" → shell regex matches "terminal"
    const result = classifyRisk('terminal', { command: 'mkdir test' });
    expect(result.risk).toBe('dangerous');
    expect(result.category).toBe('shell');
  });

  it('handles camelCase tool names', () => {
    const result = classifyRisk('writeFile', { path: '/tmp/test.ts' });
    expect(result.risk).toBe('cautious');
    expect(result.category).toBe('write');
  });

  it('handles undefined input', () => {
    const result = classifyRisk('read_file', undefined);
    expect(result.risk).toBe('safe');
  });
});

// ── shouldAutoApprove ─────────────────────────────────────────────────

describe('shouldAutoApprove', () => {
  it('auto-approves everything in free run mode', () => {
    const policy = { ...DEFAULT_PERMISSION_POLICY, runMode: 'free' as const };
    expect(shouldAutoApprove({ risk: 'dangerous', category: 'shell' }, policy)).toBe(true);
  });

  it('auto-approves read in standard run mode', () => {
    expect(shouldAutoApprove({ risk: 'safe', category: 'read' }, DEFAULT_PERMISSION_POLICY)).toBe(
      true
    );
  });

  it('does not auto-approve read in strict run mode', () => {
    const policy = { ...DEFAULT_PERMISSION_POLICY, runMode: 'strict' as const };
    expect(shouldAutoApprove({ risk: 'safe', category: 'read' }, policy)).toBe(false);
  });

  it('does not auto-approve write in strict run mode', () => {
    const policy = { ...DEFAULT_PERMISSION_POLICY, runMode: 'strict' as const };
    expect(shouldAutoApprove({ risk: 'cautious', category: 'write' }, policy)).toBe(false);
  });

  it('auto-approves write in free run mode', () => {
    const policy = { ...DEFAULT_PERMISSION_POLICY, runMode: 'free' as const };
    expect(shouldAutoApprove({ risk: 'cautious', category: 'write' }, policy)).toBe(true);
  });

  it('auto-approves shell in free run mode', () => {
    const policy = { ...DEFAULT_PERMISSION_POLICY, runMode: 'free' as const };
    expect(shouldAutoApprove({ risk: 'dangerous', category: 'shell' }, policy)).toBe(true);
  });

  it('never auto-approves destructive in standard run mode', () => {
    expect(
      shouldAutoApprove({ risk: 'dangerous', category: 'destructive' }, DEFAULT_PERMISSION_POLICY)
    ).toBe(false);
  });
});

// ── approvalTimeoutMs ─────────────────────────────────────────────────

describe('approvalTimeoutMs', () => {
  it('returns correct timeout for safe', () => {
    expect(approvalTimeoutMs('safe')).toBe(10_000);
  });

  it('returns correct timeout for cautious', () => {
    expect(approvalTimeoutMs('cautious')).toBe(30_000);
  });

  it('returns correct timeout for dangerous', () => {
    expect(approvalTimeoutMs('dangerous')).toBe(60_000);
  });

  it('returns default 30s for unknown risk', () => {
    expect(approvalTimeoutMs('unknown')).toBe(30_000);
  });
});

// ── allowKey ──────────────────────────────────────────────────────────

describe('allowKey', () => {
  it('creates key with session and tool name', () => {
    expect(allowKey('session-1', 'read_file')).toBe('session-1:read_file');
  });

  it('lowercases tool name', () => {
    expect(allowKey('session-1', 'Write_File')).toBe('session-1:write_file');
  });
});

// ── normalizeRiskText ─────────────────────────────────────────────────

describe('normalizeRiskText', () => {
  it('splits camelCase', () => {
    expect(normalizeRiskText('writeFile')).toBe('write file');
  });

  it('splits snake_case', () => {
    expect(normalizeRiskText('read_file')).toBe('read file');
  });

  it('splits kebab-case', () => {
    expect(normalizeRiskText('execute-command')).toBe('execute command');
  });

  it('lowercases', () => {
    expect(normalizeRiskText('Bash')).toBe('bash');
  });
});

// ── stringifyForRisk ──────────────────────────────────────────────────

describe('stringifyForRisk', () => {
  it('stringifies objects', () => {
    const result = stringifyForRisk({ a: 1 });
    expect(result).toBe('{"a":1}');
  });

  it('handles null', () => {
    expect(stringifyForRisk(null)).toBe('{}');
  });

  it('handles undefined', () => {
    expect(stringifyForRisk(undefined)).toBe('{}');
  });

  it('handles circular references', () => {
    const obj: Record<string, unknown> = {};
    obj.self = obj;
    expect(stringifyForRisk(obj)).toContain('[Circular]');
  });

  it('handles bigint values', () => {
    expect(stringifyForRisk({ n: BigInt(42) })).toBe('{"n":"42"}');
  });

  it('handles function values', () => {
    const result = stringifyForRisk({ fn: function test() {} });
    expect(result).toContain('[Function test]');
  });
});

// ── Constants ─────────────────────────────────────────────────────────

describe('DEFAULT_PERMISSION_POLICY', () => {
  it('has expected defaults', () => {
    expect(DEFAULT_PERMISSION_POLICY.runMode).toBe('standard');
    expect(DEFAULT_PERMISSION_POLICY.workerDangerousToolPolicy).toBe('deny');
  });
});

describe('APPROVAL_TIMEOUT_BY_RISK', () => {
  it('has all risk levels', () => {
    expect(APPROVAL_TIMEOUT_BY_RISK.safe).toBeDefined();
    expect(APPROVAL_TIMEOUT_BY_RISK.cautious).toBeDefined();
    expect(APPROVAL_TIMEOUT_BY_RISK.dangerous).toBeDefined();
  });
});
