import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ComponentProps } from 'react';
import { ProjectAutomationAuthorizationCard } from '../../src/features/automation-management/ui/ProjectAutomationAuthorizationCard';
import { BotTaskInboxDrawer } from '../../src/modules/bot-shell/components/BotTaskInboxDrawer';
import { McpPanel } from '../../src/modules/oria-shell/components/McpPanel';
import { parseCustomConnector } from '../../src/widgets/settings-shell/ui/ConnectorStorefrontSection';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('capability recovery and localization', () => {
  it('imports a named server and its environment from MCP documentation', () => {
    expect(
      parseCustomConnector(
        JSON.stringify({
          mcpServers: { demo: { command: 'npx', args: ['-y', 'demo'], env: { TOKEN: '1' } } },
        })
      )
    ).toMatchObject({ name: 'demo', command: 'npx', args: ['-y', 'demo'], env: { TOKEN: '1' } });
  });

  it.each(['succeeds', 'fails'] as const)(
    'preserves the correct browser sign-in state when cancellation %s',
    async (outcome) => {
      const flow = {
        flowId: 'flow-1',
        serverName: 'Demo',
        status: 'authorization_required',
        authorizationUrl: 'https://example.test/authorize',
        error: null,
        tools: null,
      };
      const authMcpServer = vi.fn().mockResolvedValue(flow);
      const getMcpOAuthFlow = vi.fn().mockResolvedValue({ ...flow, status: 'approved' });
      const openExternalUrl = vi.fn().mockResolvedValue({ ok: true });
      const cancelMcpOAuthFlow = vi.fn().mockResolvedValue(undefined);
      if (outcome === 'fails')
        cancelMcpOAuthFlow.mockRejectedValueOnce(new Error('Cancellation failed'));
      vi.stubGlobal('electronAPI', {
        oriaCore: { authMcpServer, getMcpOAuthFlow },
        connectors: { cancelMcpOAuthFlow },
        openExternalUrl,
      });
      const controller = {
        lists: {
          mcp: {
            servers: [
              {
                name: 'Demo',
                transport: 'http',
                command: null,
                args: [],
                url: 'https://example.test/mcp',
                enabled: true,
                tools: [],
              },
            ],
            entries: [],
            diagnostics: [],
          },
        },
        mcpMutation: { tests: {}, toggling: {}, installs: {}, oauth: {}, error: null },
        refresh: vi.fn(),
      } as ComponentProps<typeof McpPanel>['controller'];
      render(<McpPanel controller={controller} language="en" mode="embedded" onClose={vi.fn()} />);

      fireEvent.click(screen.getByRole('button', { name: 'Authorize' }));
      const stop = await screen.findByRole('button', { name: 'Stop waiting' });
      expect(openExternalUrl).toHaveBeenCalledWith(flow.authorizationUrl);
      fireEvent.click(stop);
      expect(cancelMcpOAuthFlow).toHaveBeenCalledWith('flow-1');
      if (outcome === 'succeeds') {
        await waitFor(() =>
          expect(screen.queryByRole('button', { name: 'Stop waiting' })).toBeNull()
        );
        expect(screen.queryByRole('button', { name: 'Resume sign-in' })).toBeNull();
        expect(screen.getByRole('button', { name: 'Authorize' })).toBeTruthy();
        expect(getMcpOAuthFlow).not.toHaveBeenCalled();
        return;
      }
      fireEvent.click(await screen.findByRole('button', { name: 'Resume sign-in' }));
      await waitFor(() => expect(screen.getByText('Sign-in: Approved')).toBeTruthy());
      expect(getMcpOAuthFlow).toHaveBeenCalledWith({ profile: null, flowId: 'flow-1' });
      expect(authMcpServer).toHaveBeenCalledTimes(1);
      expect(screen.queryByRole('button', { name: 'Stop waiting' })).toBeNull();
    }
  );

  it('shows English actions on a task awaiting approval', async () => {
    const controller: ComponentProps<typeof BotTaskInboxDrawer>['controller'] = {
      tasks: [
        {
          id: 'task-1',
          botId: 'bot-1',
          title: 'Review report',
          prompt: 'Review report',
          tier: 'short',
          backend: 'oriaCore',
          status: 'awaiting_approval',
          budget: { maxDurationMs: 1000, maxRetries: 0, checkpointIntervalMs: 100 },
          createdAt: 0,
          updatedAt: 0,
          retryCount: 0,
          approvals: [
            {
              id: 'approval-1',
              kind: 'network',
              summary: 'Send report',
              risk: 'normal',
              requestedAt: 0,
            },
            {
              id: 'approval-2',
              kind: 'command',
              summary: 'Publish report',
              risk: 'high',
              requestedAt: 1,
            },
            { id: 'approval-3', kind: 'command', summary: 'Deploy', risk: 'high', requestedAt: 2 },
          ],
          tokenUsage: { input: 0, output: 0, total: 0 },
          eventSeq: 0,
        },
      ],
      activeTasks: [],
      pendingApprovalTasks: [],
      inboxTasks: [],
      unacknowledgedCount: 0,
      loading: false,
      error: null,
      refresh: vi.fn(),
      createTask: vi.fn(),
      pauseTask: vi.fn(),
      resumeTask: vi.fn(),
      cancelTask: vi.fn(),
      resolveApproval: vi.fn(),
      acknowledgeTask: vi.fn(),
      loadEvents: vi.fn(),
    };
    render(<BotTaskInboxDrawer controller={controller} language="en" onClose={vi.fn()} />);
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeTruthy();
    // Each request keeps its own decision buttons; approving one approval
    // never decides the next one.
    await act(async () =>
      fireEvent.click(screen.getAllByRole('button', { name: /^Approve this step · / })[0])
    );
    expect(controller.resolveApproval).toHaveBeenCalledWith('task-1', 'approval-1', 'approved');
    expect(controller.resolveApproval).toHaveBeenCalledTimes(1);

    await act(async () =>
      fireEvent.click(screen.getAllByRole('button', { name: /^Reject this step · / })[0])
    );
    expect(controller.resolveApproval).toHaveBeenCalledWith('task-1', 'approval-2', 'rejected', {
      onReject: 'resume',
    });

    await act(async () =>
      fireEvent.click(screen.getByRole('button', { name: /^Reject and pause · / }))
    );
    expect(controller.resolveApproval).toHaveBeenLastCalledWith(
      'task-1',
      'approval-3',
      'rejected',
      { onReject: 'pause' }
    );
  });

  it('localizes authorization and keeps the policy fingerprint and surfaces in collapsed details', () => {
    render(
      <ProjectAutomationAuthorizationCard
        language="zh"
        t={{}}
        project={{ projectId: 'demo', projectName: 'Demo', workspaceRoot: '/demo' }}
        state={{
          snapshot: {
            state: 'active',
            availableCapabilities: [],
            grantedCapabilityIds: [],
            grants: [
              {
                grantId: 'grant-1',
                capabilityIds: [],
                grantedAt: '2026-01-01T00:00:00Z',
                expiresAt: '2026-01-02T00:00:00Z',
                surfaces: ['scheduled-run'],
                policyFingerprint: 'abc123',
              },
            ],
            revocationTargets: [],
          },
          selectedCapabilityIds: [],
          previews: [],
          expiryHours: 24,
          confirmationOpen: false,
          busy: null,
          error: '',
        }}
        onToggleCapability={vi.fn()}
        onExpiryChange={vi.fn()}
        onOpenConfirmation={vi.fn()}
        onCloseConfirmation={vi.fn()}
        onGrant={vi.fn()}
        onRevoke={vi.fn()}
      />
    );
    expect(screen.getByRole('heading', { name: '无人值守授权' })).toBeTruthy();
    const details = screen.getByText('技术权限详情').closest('details')!;
    expect(details.open).toBe(false);
    expect(within(details).getByText('scheduled-run')).toBeTruthy();
    expect(within(details).getByText('abc123')).toBeTruthy();
  });
});
