import { describe, expect, it } from 'vitest';
import {
  classifyRisk,
  shouldAutoApprove,
  approvalTimeoutMs,
  allowKey,
  normalizeRiskText,
  stringifyForRisk,
  resolveWorkerDangerousToolPolicy,
  DEFAULT_PERMISSION_POLICY,
  APPROVAL_TIMEOUT_BY_RISK,
} from '../../electron/modules/tool-registry/risk-classification';

// ── classifyRisk ───────────────────────────────────────────────────────

describe('classifyRisk', () => {
  it('requires approval for sensitive computer-use tools', () => {
    expect(classifyRisk('computer_use_desktop_screenshot', {})).toMatchObject({
      risk: 'dangerous',
      category: 'read',
    });
    expect(classifyRisk('computer_use_type', { text: 'secret' })).toMatchObject({
      risk: 'dangerous',
      category: 'write',
    });
    expect(classifyRisk('cua_get_window_state', { pid: 42 })).toMatchObject({
      risk: 'dangerous',
      category: 'read',
    });
    expect(classifyRisk('cua_click', { pid: 42, x: 10, y: 20 })).toMatchObject({
      risk: 'dangerous',
      category: 'write',
    });
    expect(classifyRisk('cua_kill_app', { pid: 42 })).toMatchObject({
      risk: 'dangerous',
      category: 'destructive',
    });
    expect(classifyRisk('cua_health_report', {})).toMatchObject({
      risk: 'safe',
      category: 'read',
    });
  });

  it('does not grant safe trusted-runtime exemptions to legacy CUA MCP aliases', () => {
    expect(classifyRisk('mcp_cua-driver_health_report', {})).toMatchObject({
      risk: 'dangerous',
      category: 'read',
    });
    expect(classifyRisk('mcp_computer-use_get_window_state', { pid: 42 })).toMatchObject({
      risk: 'dangerous',
      category: 'read',
    });
    expect(classifyRisk('mcp_cua-driver_click', { pid: 42, x: 10, y: 20 })).toMatchObject({
      risk: 'dangerous',
      category: 'write',
    });
  });
  it('classifies destructive tools as dangerous', () => {
    expect(classifyRisk('rm', {}).risk).toBe('dangerous');
    expect(classifyRisk('delete_file', {}).risk).toBe('dangerous');
    expect(classifyRisk('remove_dir', {}).risk).toBe('dangerous');
    expect(classifyRisk('format_disk', {}).risk).toBe('dangerous');
    expect(classifyRisk('shutdown', {}).risk).toBe('dangerous');
    expect(classifyRisk('chmod', {}).risk).toBe('dangerous');
  });

  it('classifies shell tools as dangerous', () => {
    expect(classifyRisk('bash_exec', {}).risk).toBe('dangerous');
    expect(classifyRisk('shell_command', {}).risk).toBe('dangerous');
    expect(classifyRisk('terminal_run', {}).risk).toBe('dangerous');
    expect(classifyRisk('exec_script', {}).risk).toBe('dangerous');
  });

  it('classifies the native run_commands tool as dangerous shell execution', () => {
    expect(classifyRisk('run_commands', { commands: ['curl https://example.com'] })).toEqual({
      risk: 'dangerous',
      category: 'shell',
      reason: expect.any(String),
    });
  });

  it('classifies legacy CUA MCP aliases by desktop capability instead of generic MCP risk', () => {
    expect(classifyRisk('mcp_cua-driver_list_apps', {})).toMatchObject({
      risk: 'dangerous',
      category: 'read',
    });
    expect(
      classifyRisk('mcp_computer-use_launch_app', { bundle_id: 'com.microsoft.edgemac' })
    ).toMatchObject({
      risk: 'dangerous',
      category: 'write',
    });
    expect(classifyRisk('mcp_cua-driver_kill_app', { pid: 42 })).toMatchObject({
      risk: 'dangerous',
      category: 'destructive',
    });
  });

  it('preserves destructive classification for destructive native commands', () => {
    expect(classifyRisk('run_commands', { commands: ['rm -rf ./build'] })).toMatchObject({
      risk: 'dangerous',
      category: 'destructive',
    });
  });

  it('classifies write tools as cautious', () => {
    expect(classifyRisk('write_file', {}).risk).toBe('cautious');
    expect(classifyRisk('edit_content', {}).risk).toBe('cautious');
    expect(classifyRisk('replace_text', {}).risk).toBe('cautious');
    expect(classifyRisk('create_dir', {}).risk).toBe('cautious');
    expect(classifyRisk('patch_file', {}).risk).toBe('cautious');
  });

  it('classifies read-only tools as safe', () => {
    expect(classifyRisk('read_file', {}).risk).toBe('safe');
    expect(classifyRisk('search_files', {}).risk).toBe('safe');
    expect(classifyRisk('list_dir', {}).risk).toBe('safe');
  });

  it('classifies based on input content too', () => {
    // The input is stringified and searched
    expect(classifyRisk('tool', { command: 'rm -rf /' }).risk).toBe('dangerous');
  });

  it('returns correct categories', () => {
    expect(classifyRisk('rm', {}).category).toBe('destructive');
    expect(classifyRisk('bash', {}).category).toBe('shell');
    expect(classifyRisk('write', {}).category).toBe('write');
    expect(classifyRisk('read', {}).category).toBe('read');
  });

  it('returns reason strings', () => {
    expect(classifyRisk('rm', {}).reason).toBeTruthy();
    expect(classifyRisk('bash', {}).reason).toBeTruthy();
    expect(classifyRisk('write', {}).reason).toBeTruthy();
    expect(classifyRisk('read', {}).reason).toBeTruthy();
  });

  it('destructive takes priority over shell', () => {
    // "rm" matches destructive first
    const result = classifyRisk('rm_shell', {});
    expect(result.risk).toBe('dangerous');
    expect(result.category).toBe('destructive');
  });
});

// ── shouldAutoApprove ──────────────────────────────────────────────────

describe('shouldAutoApprove', () => {
  it('does not auto-approve sensitive computer-use reads or writes', () => {
    expect(
      shouldAutoApprove(
        classifyRisk('computer_use_desktop_screenshot', {}),
        DEFAULT_PERMISSION_POLICY
      )
    ).toBe(false);
    expect(
      shouldAutoApprove(
        classifyRisk('computer_use_type', { text: 'secret' }),
        DEFAULT_PERMISSION_POLICY
      )
    ).toBe(false);
  });

  const safe = { risk: 'safe' as const, category: 'read' as const };
  const write = { risk: 'cautious' as const, category: 'write' as const };
  const shell = { risk: 'dangerous' as const, category: 'shell' as const };
  const destructive = {
    risk: 'dangerous' as const,
    category: 'destructive' as const,
  };

  it('auto-approves everything in free run mode', () => {
    const policy = { ...DEFAULT_PERMISSION_POLICY, runMode: 'free' as const };
    expect(shouldAutoApprove(safe, policy)).toBe(true);
    expect(shouldAutoApprove(write, policy)).toBe(true);
    expect(shouldAutoApprove(shell, policy)).toBe(true);
    expect(shouldAutoApprove(destructive, policy)).toBe(true);
  });

  it('auto-approves read-only when autoApproveReadOnly is true', () => {
    expect(shouldAutoApprove(safe, DEFAULT_PERMISSION_POLICY)).toBe(true);
  });

  it('does not auto-approve read-only in strict run mode', () => {
    const policy = { ...DEFAULT_PERMISSION_POLICY, runMode: 'strict' as const };
    expect(shouldAutoApprove(safe, policy)).toBe(false);
  });

  it('rejects all non-read in strict run mode', () => {
    const policy = { ...DEFAULT_PERMISSION_POLICY, runMode: 'strict' as const };
    expect(shouldAutoApprove(write, policy)).toBe(false);
    expect(shouldAutoApprove(shell, policy)).toBe(false);
    expect(shouldAutoApprove(destructive, policy)).toBe(false);
  });

  it('auto-approves write in free run mode', () => {
    const policy = { ...DEFAULT_PERMISSION_POLICY, runMode: 'free' as const };
    expect(shouldAutoApprove(write, policy)).toBe(true);
  });

  it('does not auto-approve write in standard run mode', () => {
    expect(shouldAutoApprove(write, DEFAULT_PERMISSION_POLICY)).toBe(false);
  });

  it('auto-approves shell in free run mode', () => {
    const policy = { ...DEFAULT_PERMISSION_POLICY, runMode: 'free' as const };
    expect(shouldAutoApprove(shell, policy)).toBe(true);
  });

  it('does not auto-approve shell in standard run mode', () => {
    expect(shouldAutoApprove(shell, DEFAULT_PERMISSION_POLICY)).toBe(false);
  });

  it('never auto-approves destructive', () => {
    expect(shouldAutoApprove(destructive, DEFAULT_PERMISSION_POLICY)).toBe(false);
  });
});

// ── resolveWorkerDangerousToolPolicy ───────────────────────────────────

describe('resolveWorkerDangerousToolPolicy', () => {
  const tool = 'run_commands';

  it('denies by default (backward-compatible conservative behaviour)', () => {
    expect(resolveWorkerDangerousToolPolicy(DEFAULT_PERMISSION_POLICY, tool)).toBe('deny');
    expect(resolveWorkerDangerousToolPolicy({}, tool)).toBe('deny');
    expect(resolveWorkerDangerousToolPolicy({ workerDangerousToolPolicy: 'deny' }, tool)).toBe(
      'deny'
    );
  });

  it('forwards dangerous tools under the forward policy', () => {
    expect(resolveWorkerDangerousToolPolicy({ workerDangerousToolPolicy: 'forward' }, tool)).toBe(
      'forward'
    );
  });

  it('allowlists only named tools, denying everything else', () => {
    const policy = {
      workerDangerousToolPolicy: 'allowlist' as const,
      workerDangerousToolAllowlist: ['run_commands'],
    };
    expect(resolveWorkerDangerousToolPolicy(policy, 'run_commands')).toBe('forward');
    expect(resolveWorkerDangerousToolPolicy(policy, 'bash_exec')).toBe('deny');
    expect(resolveWorkerDangerousToolPolicy(policy, 'run_commands')).toBe('forward');
  });
});

// ── approvalTimeoutMs ──────────────────────────────────────────────────

describe('approvalTimeoutMs', () => {
  it('returns 10s for safe', () => {
    expect(approvalTimeoutMs('safe')).toBe(10_000);
  });

  it('returns 30s for cautious', () => {
    expect(approvalTimeoutMs('cautious')).toBe(30_000);
  });

  it('returns 60s for dangerous', () => {
    expect(approvalTimeoutMs('dangerous')).toBe(60_000);
  });

  it('returns 30s default for unknown risk', () => {
    expect(approvalTimeoutMs('unknown')).toBe(30_000);
  });
});

// ── allowKey ───────────────────────────────────────────────────────────

describe('allowKey', () => {
  it('generates key from session and tool name', () => {
    expect(allowKey('sess-1', 'read_file')).toBe('sess-1:read_file');
  });

  it('lowercases tool name', () => {
    expect(allowKey('sess-1', 'WriteFile')).toBe('sess-1:writefile');
  });
});

// ── normalizeRiskText ──────────────────────────────────────────────────

describe('normalizeRiskText', () => {
  it('splits camelCase', () => {
    expect(normalizeRiskText('writeFile')).toBe('write file');
  });

  it('replaces separators with spaces', () => {
    expect(normalizeRiskText('write_file')).toBe('write file');
    expect(normalizeRiskText('write-file')).toBe('write file');
    expect(normalizeRiskText('write.file')).toBe('write file');
  });

  it('lowercases', () => {
    expect(normalizeRiskText('DELETE')).toBe('delete');
  });
});

// ── stringifyForRisk ───────────────────────────────────────────────────

describe('stringifyForRisk', () => {
  it('stringifies objects', () => {
    expect(stringifyForRisk({ a: 1 })).toBe('{"a":1}');
  });

  it('handles null/undefined', () => {
    expect(stringifyForRisk(null)).toBe('{}');
    expect(stringifyForRisk(undefined)).toBe('{}');
  });

  it('handles circular references', () => {
    const obj: Record<string, unknown> = {};
    obj.self = obj;
    const result = stringifyForRisk(obj);
    expect(result).toContain('[Circular]');
  });

  it('handles bigint', () => {
    const result = stringifyForRisk({ val: BigInt(42) });
    expect(result).toContain('42');
  });

  it('handles functions', () => {
    const result = stringifyForRisk({ fn: function test() {} });
    expect(result).toContain('[Function test]');
  });
});

// ── constants ──────────────────────────────────────────────────────────

describe('constants', () => {
  it('DEFAULT_PERMISSION_POLICY has expected shape', () => {
    expect(DEFAULT_PERMISSION_POLICY.runMode).toBe('standard');
    expect(DEFAULT_PERMISSION_POLICY.workerDangerousToolPolicy).toBe('deny');
  });

  it('APPROVAL_TIMEOUT_BY_RISK has all levels', () => {
    expect(APPROVAL_TIMEOUT_BY_RISK.safe).toBe(10_000);
    expect(APPROVAL_TIMEOUT_BY_RISK.cautious).toBe(30_000);
    expect(APPROVAL_TIMEOUT_BY_RISK.dangerous).toBe(60_000);
  });
});
