import '@testing-library/jest-dom/vitest';
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  within,
} from '@testing-library/react';
import { useEffect, useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { McpPanel } from '../../src/modules/oria-shell/components/McpPanel';
import { MissionControlPill } from '../../src/modules/oria-shell/components/MissionControlPill';
import { MissionKanbanDrawer } from '../../src/modules/oria-shell/components/MissionKanbanDrawer';
import { useMissionControlState } from '../../src/modules/oria-shell/hooks/useMissionControlState';
import { useOriaCoreCapabilityHubs } from '../../src/modules/oria-shell/hooks/useOriaCoreCapabilityHubs';
import { oriaCoreInvalidationBus } from '../../src/modules/oria-shell/model/oriaCoreInvalidationBus';
import { ConnectorStorefrontSection } from '../../src/widgets/settings-shell/ui/ConnectorStorefrontSection';

afterEach(() => {
  cleanup();
  oriaCoreInvalidationBus.resetForTests();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const remoteServer = {
  name: 'example-mcp',
  url: 'https://example.test/mcp',
  transport: 'http',
  enabled: true,
  tools: [],
};

function McpHub() {
  const controller = useOriaCoreCapabilityHubs();
  const { activateHub } = controller;
  useEffect(() => activateHub('mcp'), [activateHub]);
  return <McpPanel controller={controller} mode="embedded" language="en" onClose={() => {}} />;
}

describe('Wave L1 Domain B closure', () => {
  it('reports a background MCP install failure and omits the installed receipt', async () => {
    vi.useFakeTimers();
    const getHubMcpCatalog = vi.fn(async () => ({
      servers: [],
      diagnostics: [],
      entries: [
        {
          name: 'example-mcp',
          description: 'Example MCP server',
          transport: 'stdio',
          authType: 'none',
          requiredEnv: [],
          installed: false,
        },
      ],
    }));
    vi.stubGlobal('electronAPI', {
      oriaCore: {
        getHubMcpCatalog,
        installHubMcpEntry: vi.fn(async () => ({ ok: true, background: true, action: 'install' })),
        getHubActionStatus: vi.fn(async () => ({
          running: false,
          exitCode: 7,
          lines: ['Starting installation', '  ', 'Package download failed', ''],
        })),
      },
    });
    const { result } = renderHook(useOriaCoreCapabilityHubs);
    await act(async () => result.current.activateHub('mcp'));
    const panel = () => (
      <McpPanel controller={result.current} mode="embedded" language="en" onClose={vi.fn()} />
    );
    const { container, rerender } = render(panel());
    fireEvent.click(screen.getByText('Discover'));
    await act(async () => result.current.installMcpEntry('example-mcp', {}));
    rerender(panel());

    expect(result.current.mcpMutation.installs['example-mcp']).toMatchObject({
      installing: false,
      result: null,
      error: expect.stringMatching(/7.*Package download failed/),
    });
    expect(
      screen.getByText(
        'Installation did not finish. Check the connector requirements and try again.'
      )
    ).toBeInTheDocument();
    expect(screen.queryByText(/Package download failed/)).not.toBeInTheDocument();
    expect(container.querySelector('[data-oria-core-mcp-install-result]')).toBeNull();
    await act(async () => vi.advanceTimersByTimeAsync(200));
    expect(getHubMcpCatalog).toHaveBeenCalledTimes(1);
  });

  it('reports a background SkillHub action failure without refreshing sources', async () => {
    vi.useFakeTimers();
    const listHubSkillSources = vi.fn();
    vi.stubGlobal('electronAPI', {
      oriaCore: {
        installSkillFromHub: vi.fn(async () => ({ name: 'install' })),
        getHubActionStatus: vi.fn(async () => ({
          running: false,
          exitCode: 2,
          output: 'Installing\nDependency unavailable\n',
          lines: [],
        })),
        listHubSkillSources,
      },
    });
    const { result } = renderHook(useOriaCoreCapabilityHubs);
    await act(async () => result.current.installSkill('example-skill'));

    expect(result.current.skillsHub.actions['example-skill']).toMatchObject({
      running: false,
      error: expect.stringMatching(/2.*Dependency unavailable/),
    });
    expect(listHubSkillSources).not.toHaveBeenCalled();
  });

  it('reports a failed Curator run and preserves its final status', async () => {
    const getCuratorStatus = vi.fn();
    vi.stubGlobal('electronAPI', {
      oriaCore: {
        runCurator: vi.fn(async () => ({ name: 'curate' })),
        getHubActionStatus: vi.fn(async () => ({
          running: false,
          exitCode: 1,
          error: 'Unable to read input\n',
        })),
        getCuratorStatus,
      },
    });
    const { result } = renderHook(useOriaCoreCapabilityHubs);
    act(() => result.current.requestRunCurator());
    await act(async () => result.current.confirmRunCurator());

    expect(result.current.curator).toMatchObject({
      running: false,
      action: { exitCode: 1 },
      error: expect.stringMatching(/1.*Unable to read input/),
    });
    expect(getCuratorStatus).not.toHaveBeenCalled();
  });

  it('adds and removes configured MCP servers from the panel and refreshes the inventory', async () => {
    let servers: (typeof remoteServer)[] = [];
    const addHubMcpServer = vi.fn(async () => {
      servers = [remoteServer];
    });
    const removeHubMcpServer = vi.fn(async () => {
      servers = [];
      return { ok: true };
    });
    vi.stubGlobal('electronAPI', {
      oriaCore: {
        getHubMcpCatalog: vi.fn(async () => ({ servers, entries: [], diagnostics: [] })),
        addHubMcpServer,
        removeHubMcpServer,
      },
    });
    render(<McpHub />);
    fireEvent.click(screen.getByRole('button', { name: 'Add server' }));
    fireEvent.change(screen.getByLabelText('Server name'), {
      target: { value: remoteServer.name },
    });
    fireEvent.change(screen.getByLabelText('URL'), { target: { value: remoteServer.url } });
    fireEvent.click(screen.getAllByRole('button', { name: 'Add server' }).at(-1)!);
    expect(await screen.findByText(remoteServer.name)).toBeInTheDocument();
    expect(addHubMcpServer).toHaveBeenCalledExactlyOnceWith({
      profile: null,
      name: remoteServer.name,
      url: remoteServer.url,
    });

    fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
    expect(await screen.findByText('No MCP servers are configured.')).toBeInTheDocument();
    expect(removeHubMcpServer).toHaveBeenCalledExactlyOnceWith({
      profile: null,
      name: remoteServer.name,
    });
  });

  it('refreshes the MCP panel after storefront mutations and surfaces audit save failures', async () => {
    let enabled = true;
    const setDisabledTools = vi.fn(async () => {
      throw new Error('Unable to save tool permissions');
    });
    vi.stubGlobal('electronAPI', {
      connectors: { setDisabledTools },
      oriaCore: {
        getHubMcpCatalog: vi.fn(async () => ({
          servers: [{ ...remoteServer, enabled }],
          entries: [],
          diagnostics: [],
        })),
        setMcpServerEnabled: vi.fn(async () => {
          enabled = false;
          return { ok: true };
        }),
      },
    });
    render(
      <>
        <McpHub />
        <ConnectorStorefrontSection language="en" labels={{}} />
      </>
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Manage example-mcp' }));
    const connector = within(screen.getByRole('dialog', { name: 'example-mcp' }));
    fireEvent.click(connector.getByRole('button', { name: 'Disable' }));
    expect(await screen.findByRole('switch', { name: 'Enable MCP server' })).toBeInTheDocument();

    fireEvent.click(connector.getByRole('button', { name: 'Audit Permissions & Prune Tools' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Confirm & Apply' }));
    expect(
      await connector.findByText('The connector could not complete the request. Try again shortly.')
    ).toBeInTheDocument();
    expect(connector.queryByText('Unable to save tool permissions')).not.toBeInTheDocument();
    expect(setDisabledTools).toHaveBeenCalledOnce();
  });

  it('notifies other cron listeners only after successful mutations', async () => {
    vi.useFakeTimers();
    const listHubCronJobs = vi.fn(async () => []);
    vi.stubGlobal('electronAPI', {
      oriaCore: {
        listHubCronJobs,
        pauseHubCronJob: vi.fn(async () => ({ id: 'job' })),
        deleteHubCronJob: vi.fn(async () => ({ ok: false })),
      },
    });
    const { result } = renderHook(useOriaCoreCapabilityHubs);
    const listener = vi.fn();
    const unsubscribe = oriaCoreInvalidationBus.subscribe(['cron'], listener);
    await act(async () => result.current.pauseCronJob('job'));
    await act(async () => vi.advanceTimersByTimeAsync(200));
    expect(listener).toHaveBeenCalledExactlyOnceWith(['cron']);

    act(() => result.current.requestCronDelete('job'));
    await act(async () => result.current.confirmCronDelete());
    await act(async () => vi.advanceTimersByTimeAsync(200));
    expect(result.current.cronMutation.error).toBeTruthy();
    expect(listener).toHaveBeenCalledTimes(1);
    unsubscribe();
  });

  it('opens Mission Control for active Kanban tasks before any agents start', async () => {
    const getKanbanBoard = vi.fn(async () => ({
      columns: [
        {
          tasks: [
            { id: 'progress', title: 'Prepare the build', status: 'in_progress' },
            { id: 'review', title: 'Review the build', status: 'review' },
            { id: 'blocked', title: 'Resolve the dependency', status: 'blocked' },
          ],
        },
      ],
    }));
    const getKanbanStats = vi.fn(async () => ({
      byStatus: { in_progress: 1, review: 1, blocked: 1 },
    }));
    vi.stubGlobal('electronAPI', { oriaCoreRuntime: { getKanbanBoard, getKanbanStats } });

    function MissionControl() {
      const [open, setOpen] = useState(false);
      const state = useMissionControlState({
        sessionId: 'session-1',
        activity: { open: [], groups: [] },
        approvals: [],
        worktrees: [],
        taskStatuses: {},
        drawerOpen: open,
        onApproval: vi.fn(),
        onInspectAgent: vi.fn(),
        onInspectSession: vi.fn(),
        language: 'en',
      });
      return (
        <>
          <MissionControlPill
            state={state}
            language="en"
            open={open}
            onToggle={() => setOpen(true)}
          />
          <MissionKanbanDrawer state={state} language="en" open={open} />
        </>
      );
    }

    render(<MissionControl />);
    const pill = await screen.findByRole('button', { name: /1 in progress.*2 awaiting review/ });
    expect(getKanbanBoard).toHaveBeenCalledTimes(1);
    expect(getKanbanStats).toHaveBeenCalledTimes(1);
    await act(async () => fireEvent.click(pill));
    expect(screen.getByText('Prepare the build')).toBeInTheDocument();
    expect(screen.getByText('Review the build')).toBeInTheDocument();
    expect(screen.getByText('Resolve the dependency')).toBeInTheDocument();
  });
});
