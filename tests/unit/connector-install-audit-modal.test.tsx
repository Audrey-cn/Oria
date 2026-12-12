import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import {
  ConnectorInstallAuditModal,
  type ConnectorInstallAuditPreview,
} from '../../src/widgets/settings-shell/ui/ConnectorInstallAuditModal';

const SAMPLE_PREVIEW: ConnectorInstallAuditPreview = {
  connectorId: 'github-mcp',
  name: 'GitHub MCP',
  transport: 'stdio',
  commandOrUrl: 'npx -y @modelcontextprotocol/server-github',
  requiredEnvKeys: ['GITHUB_PERSONAL_ACCESS_TOKEN'],
  warnings: ['Runs local stdio process'],
  declaredTools: [
    { name: 'list_issues', description: 'Read issues', riskHint: 'read' },
    { name: 'create_pr', description: 'Open pull request', riskHint: 'write' },
    { name: 'run_workflow', description: 'Trigger CI workflow', riskHint: 'exec' },
  ],
};

describe('ConnectorInstallAuditModal', () => {
  it('renders transparent permissions, env keys, warnings, and prunes toggled tools on confirm', () => {
    const onConfirm = vi.fn();
    const onCancel = vi.fn();
    render(
      <ConnectorInstallAuditModal
        open
        preview={SAMPLE_PREVIEW}
        language="zh"
        onCancel={onCancel}
        onConfirm={onConfirm}
      />
    );

    expect(screen.getByText('GITHUB_PERSONAL_ACCESS_TOKEN')).toBeTruthy();
    expect(screen.getByText('Runs local stdio process')).toBeTruthy();
    expect(screen.getByText('已启用 3 / 3 项工具')).toBeTruthy();

    fireEvent.click(screen.getByLabelText('run_workflow'));
    expect(screen.getByText('已启用 2 / 3 项工具')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '确认并应用权限' }));
    expect(onConfirm).toHaveBeenCalledWith(['run_workflow']);
  });

  it('shows explicit failure alert and never claims zero env vars when preview verification fails', () => {
    render(
      <ConnectorInstallAuditModal
        open
        preview={{ ...SAMPLE_PREVIEW, requiredEnvKeys: [], declaredTools: [] }}
        auditStatus="failed"
        auditError="Missing stdio command"
        language="zh"
        onCancel={vi.fn()}
        onConfirm={vi.fn()}
      />
    );

    expect(screen.getByText('无法读取完整权限清单，切勿视为无需授权')).toBeTruthy();
    expect(screen.getByText('Missing stdio command')).toBeTruthy();
    expect(screen.getByText('环境变量声明读取失败（未知）')).toBeTruthy();
    expect(screen.queryByText('无需额外环境变量')).toBeNull();
  });
});
