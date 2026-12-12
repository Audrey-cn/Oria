import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { OriaCoreBrowserTab } from '../../src/modules/oria-shell/components/OriaCoreBrowserTab';
import {
  OriaCoreDesktopWorkspace,
  type OriaCoreDesktopWorkspaceProps,
} from '../../src/modules/oria-shell/components/OriaCoreDesktopWorkspace';
import { useArtifactRegistry } from '../../src/stores/useArtifactRegistry';
import {
  createOriaCoreWorkspacePanelState,
  updateOriaCoreWorkspaceTab,
  openOriaCoreNewTab,
} from '../../src/modules/oria-shell/model/oria-core-workspace-topology';
import { useOriaCorePromptSubmission } from '../../src/modules/oria-shell/hooks/useOriaCorePromptActions';
import { sidePanelAddItems } from '../../src/modules/oria-shell/components/NewTabPage';

afterEach(() => {
  cleanup();
  useArtifactRegistry.getState().clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function workspace(overrides: Partial<OriaCoreDesktopWorkspaceProps> = {}) {
  return render(
    <OriaCoreDesktopWorkspace
      sessionId="chat-1"
      cwd={null}
      language="en"
      state={{
        activeView: 'preview',
        previewTabs: [],
        activePreviewId: null,
        agentTerminals: [{ processId: 'pty-1', chunks: [] }],
        activeTerminalId: null,
      }}
      tabs={[]}
      activeTabId={null}
      width={600}
      minWidth={320}
      maxWidth={800}
      closeThreshold={200}
      isFullWidth
      onToggleFullWidth={vi.fn()}
      onWidthChange={vi.fn()}
      onRequestClose={vi.fn()}
      onActivateTab={vi.fn()}
      onCloseTab={vi.fn()}
      onSelectTerminal={vi.fn()}
      onCloseTerminal={vi.fn()}
      onOpenPreview={vi.fn(async () => undefined)}
      {...overrides}
    />
  );
}

it('offers Plan and SSH in the shared launcher in both languages', () => {
  expect(sidePanelAddItems('en')).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ kind: 'plan', title: 'Plan' }),
      expect.objectContaining({ kind: 'ssh', title: 'SSH Remote' }),
    ])
  );
  expect(sidePanelAddItems('zh')).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ kind: 'plan', title: '计划' }),
      expect.objectContaining({ kind: 'ssh', title: 'SSH 远程' }),
    ])
  );
});

it('opens the singleton Plan tab from the workspace launcher', async () => {
  vi.stubGlobal('electronAPI', {});
  let topology = openOriaCoreNewTab(createOriaCoreWorkspacePanelState());
  workspace({
    tabs: topology.tabs,
    activeTabId: topology.activeTabId,
    onUpdateTabState: (id, state) => {
      topology = updateOriaCoreWorkspaceTab(topology, id, { state });
    },
  });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Open side panel tab' }));
  });
  fireEvent.click(screen.getByRole('menuitem', { name: 'Plan' }));
  expect(topology.activeTabId).toBe('plan');
  expect(topology.tabs).toEqual([expect.objectContaining({ kind: 'plan' })]);
});

it('opens a detected terminal URL in Browser with one click and unsubscribes', async () => {
  let receive: ((event: { sessionId: string; url: string }) => void) | undefined;
  const unsubscribe = vi.fn();
  vi.stubGlobal('electronAPI', {
    terminal: {
      onDevServerDetected: (listener: typeof receive) => {
        receive = listener;
        return unsubscribe;
      },
    },
  });
  const onOpenPreview = vi.fn(async () => undefined);
  const view = workspace({ onOpenPreview });
  const url = 'http://localhost:5173';
  act(() => receive?.({ sessionId: 'other-pty', url }));
  expect(screen.queryByRole('button', { name: 'Preview in Browser' })).toBeNull();
  act(() => receive?.({ sessionId: 'pty-1', url }));
  fireEvent.click(screen.getByRole('button', { name: 'Preview in Browser' }));
  expect(onOpenPreview).toHaveBeenCalledWith(url);
  await waitFor(() => expect(screen.queryByText(url, { exact: true })).toBeNull());
  act(() => receive?.({ sessionId: 'pty-1', url: 'http://localhost:5174' }));
  fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
  expect(screen.queryByRole('button', { name: 'Preview in Browser' })).toBeNull();
  view.unmount();
  expect(unsubscribe).toHaveBeenCalledOnce();
});

it('submits a plan approval to its conversation immediately', async () => {
  const submitPrompt = vi.fn(async () => ({ accepted: true }));
  vi.stubGlobal('electronAPI', { oriaCore: { submitPrompt } });
  const activeSessionRef = { current: 'chat-1' };
  const { result } = renderHook(() =>
    useOriaCorePromptSubmission({
      activeSessionRef,
      setProjection: vi.fn(),
      setError: vi.fn(),
    })
  );
  workspace({
    tabs: [
      {
        kind: 'plan',
        id: 'plan',
        title: 'Plan',
        source: 'manual',
        closable: true,
        createdAt: 0,
        updatedAt: 0,
      },
    ],
    activeTabId: 'plan',
    planSteps: [{ id: 'step', description: 'Update the workspace', completed: false }],
    onSubmitPlanPrompt: async (prompt) => {
      if (!(await result.current(prompt, [], 'chat-1'))) throw new Error('Plan submission failed');
    },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Proceed' }));
  expect(submitPrompt).toHaveBeenCalledWith({
    sessionId: 'chat-1',
    text: 'Plan approved. Please proceed with execution.',
    workbenchContext: true,
    submissionId: expect.stringMatching(/^[0-9a-f-]{36}$/),
  });
  await screen.findByText('Execution approved');
  fireEvent.click(screen.getByRole('button', { name: 'Comment on step 1' }));
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Keep the original layout' } });
  fireEvent.click(screen.getByRole('button', { name: 'Request changes' }));
  await screen.findByText('Feedback sent');
  expect(submitPrompt).toHaveBeenLastCalledWith({
    sessionId: 'chat-1',
    text: expect.stringContaining('Keep the original layout'),
    workbenchContext: true,
    submissionId: expect.stringMatching(/^[0-9a-f-]{36}$/),
  });
  activeSessionRef.current = 'other-chat';
  fireEvent.click(screen.getByRole('button', { name: 'Proceed' }));
  await screen.findByText('Failed to dispatch — please retry');
  expect(submitPrompt).toHaveBeenCalledTimes(2);
});

it('shows the console for a remote web page and captures its logs', async () => {
  type ConsoleListener = Parameters<NonNullable<ElectronAPI['browserView']>['onConsoleMessage']>[0];
  let receive: ConsoleListener | undefined;
  const url = 'https://example.com';
  vi.stubGlobal('electronAPI', {
    browserView: {
      open: vi.fn(async () => ({ ok: true })),
      setBounds: vi.fn(async () => ({ ok: true })),
      onConsoleMessage: (listener: typeof receive) => {
        receive = listener;
        return vi.fn();
      },
    },
  });
  render(
    <OriaCoreBrowserTab
      sessionId="chat-1"
      tabId="browser"
      language="en"
      target={{ kind: 'url', source: url, label: 'Remote', url }}
    />
  );
  fireEvent.click(await screen.findByRole('button', { name: /console/i }));
  act(() =>
    receive?.({
      scopeId: 'oria-core-preview:chat-1:browser',
      level: 0,
      message: 'Remote log',
      line: 1,
      sourceId: url,
    })
  );
  expect(screen.getByText('Remote log')).toBeTruthy();
});

it('mounts the connection manager when the SSH tab is active', () => {
  vi.stubGlobal('electronAPI', {});
  const tab = {
    kind: 'ssh',
    id: 'ssh',
    title: 'SSH Remote',
    source: 'manual',
    closable: true,
    createdAt: 0,
    updatedAt: 0,
  } satisfies OriaCoreDesktopWorkspaceProps['tabs'][number];
  workspace({ tabs: [tab], activeTabId: tab.id, stripPlacement: 'header' });
  expect(screen.getByText('Enable SSH')).toBeTruthy();
});

it('integrates mute into the browser toolbar and reflects DevTools toggle results', async () => {
  const url = 'https://example.com';
  const toggleDevTools = vi
    .fn()
    .mockResolvedValueOnce({ ok: true, opened: true })
    .mockResolvedValueOnce({ ok: true, opened: false });
  const openDevTools = vi.fn();
  const setAudioMuted = vi.fn(async () => ({ ok: true, audioMuted: true }));
  vi.stubGlobal('electronAPI', {
    browserView: {
      open: vi.fn(async () => ({ ok: true })),
      setBounds: vi.fn(async () => ({ ok: true })),
      toggleDevTools,
      openDevTools,
      setAudioMuted,
    },
  });
  render(
    <OriaCoreBrowserTab
      sessionId="chat-1"
      tabId="browser"
      language="en"
      target={{ kind: 'url', source: url, label: 'Remote', url }}
    />
  );
  fireEvent.click(screen.getByRole('button', { name: 'Site settings' }));
  const mute = screen.getByRole('button', { name: 'Mute tab' });
  expect(mute.closest('[role="dialog"]')?.getAttribute('aria-label')).toBe('Site settings');
  await act(async () => fireEvent.click(mute));
  expect(screen.getByRole('button', { name: 'Unmute tab' }).getAttribute('aria-pressed')).toBe(
    'true'
  );

  const devToolsItem = () => screen.getByRole('button', { name: 'Developer tools' });
  await act(async () => fireEvent.click(devToolsItem()));
  fireEvent.click(screen.getByRole('button', { name: 'Site settings' }));
  expect(devToolsItem().getAttribute('aria-pressed')).toBe('true');
  await act(async () => fireEvent.click(devToolsItem()));
  fireEvent.click(screen.getByRole('button', { name: 'Site settings' }));
  expect(devToolsItem().getAttribute('aria-pressed')).toBe('false');
  expect(toggleDevTools).toHaveBeenCalledTimes(2);
  expect(openDevTools).not.toHaveBeenCalled();
});

it('numbers and highlights artifact source and copies or downloads the selected version', async () => {
  vi.stubGlobal('electronAPI', {});
  const writeText = vi.fn(async () => undefined);
  vi.stubGlobal('navigator', { clipboard: { writeText } });
  const download = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  const createObjectURL = vi.fn(() => 'blob:code-artifact');
  vi.stubGlobal(
    'URL',
    Object.assign(class extends URL {}, { createObjectURL, revokeObjectURL: vi.fn() })
  );
  const code = 'const count = 42;\n// Current version';
  const registry = useArtifactRegistry.getState();
  const detection = { kind: 'code', language: 'typescript', title: 'Count.ts' } as const;
  const first = registry.upsert('chat-1', detection, 'const count = 1;')!;
  registry.upsert('chat-1', detection, code);
  const tab = {
    kind: 'preview',
    id: `artifact:${first.artifactId}`,
    title: 'Count.ts',
    source: 'manual',
    closable: true,
    createdAt: 0,
    updatedAt: 0,
  } as const;
  const view = workspace({
    activeTabId: tab.id,
    tabs: [tab],
    state: {
      activeView: 'preview',
      activeTerminalId: null,
      agentTerminals: [],
      activePreviewId: tab.id,
      previewTabs: [
        {
          id: tab.id,
          label: tab.title,
          target: {
            kind: 'artifact',
            artifactId: first.artifactId,
            source: tab.title,
            label: tab.title,
          },
        },
      ],
    },
  });
  expect(view.container.querySelectorAll('[data-artifact-line-number]')).toHaveLength(2);
  await waitFor(() => expect(view.container.querySelector('code span[style]')).toBeTruthy());
  fireEvent.click(screen.getByRole('button', { name: 'Copy Code' }));
  await screen.findByRole('button', { name: 'Copied' });
  expect(writeText).toHaveBeenLastCalledWith(code);
  fireEvent.click(screen.getByRole('button', { name: 'Download' }));
  const anchor = download.mock.contexts[0] as HTMLAnchorElement;
  expect(anchor.download).toBe('Count.ts');
  expect(anchor.href).toBe('blob:code-artifact');
  expect(createObjectURL).toHaveBeenCalledWith(expect.any(Blob));
  fireEvent.click(screen.getByRole('button', { name: 'Older version' }));
  fireEvent.click(screen.getByRole('button', { name: 'Copy Code' }));
  await waitFor(() => expect(writeText).toHaveBeenLastCalledWith('const count = 1;'));
  download.mockRestore();
});
