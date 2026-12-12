import { useEffect, type ReactNode } from 'react';
import { act, create, type RenderedTree } from '../helpers/render-tree';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useConfirmStore } from '../../src/shared/ui';
import type { AppSettings } from '../../src/types';
import type {
  CapabilityCenterPage,
  SettingsSectionLifecycle,
} from '../../src/widgets/settings-shell';
import { SettingsPanel } from '../../src/widgets/settings-shell/ui/SettingsPanel';
import { WorkspaceSettingsSection } from '../../src/widgets/settings-shell/ui/WorkspaceSettingsSection';
import { EnvCredentialsSection } from '../../src/widgets/settings-shell/ui/EnvCredentialsSection';
import { RuntimeSettingsSection } from '../../src/widgets/settings-shell/ui/RuntimeSettingsSection';

vi.mock('../../src/widgets/settings-shell/ui/WorkspaceSettingsSection', async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import('../../src/widgets/settings-shell/ui/WorkspaceSettingsSection')
    >();
  return { ...actual, WorkspaceSettingsSection: vi.fn(actual.WorkspaceSettingsSection) };
});

vi.mock('../../src/widgets/settings-shell/ui/EnvCredentialsSection', async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import('../../src/widgets/settings-shell/ui/EnvCredentialsSection')
    >();
  return { ...actual, EnvCredentialsSection: vi.fn(actual.EnvCredentialsSection) };
});

vi.mock('../../src/widgets/settings-shell/ui/RuntimeSettingsSection', async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import('../../src/widgets/settings-shell/ui/RuntimeSettingsSection')
    >();
  return { ...actual, RuntimeSettingsSection: vi.fn(actual.RuntimeSettingsSection) };
});

const settings = {
  theme: 'auto',
  language: 'en',
  userName: 'User',
  userAvatar: 'default',
  reduceMotion: false,
  showProjectsInSidebar: true,
  showChatGroupTitleInSidebar: true,
  inAppNotifications: true,
  systemNotifications: true,
  permissionMode: 'cautious',
  guardianMode: 'standard',
  urlApprovalMode: 'ask-for-new',
  allowedOrigins: [],
  downloadApprovalMode: 'ask-for-new-host',
  shellConfirmation: true,
  fileWriteConfirmation: true,
  telemetryEnabled: false,
  memoryEnabled: true,
  contextSyncEnabled: true,
  autoApproveReadOnly: true,
  worktreeIsolation: false,
  showLineNumbers: true,
  threadDetailLevel: 'normal',
  projectInstructions: '',
  commandExecutorConfig: { maxConcurrent: 3, defaultTimeout: 300000, sandboxMode: true },
  appServerEnabled: false,
  appServerPort: 4193,
  wslPathAutoConvert: false,
  gitBranchPrefix: 'newcc/',
  gitCommitInstructions: '',
  gitPrInstructions: '',
} as AppSettings;

function DirtyAgent({ lifecycle }: { lifecycle: SettingsSectionLifecycle }) {
  useEffect(() => {
    lifecycle.onDirtyChange(true);
    return () => lifecycle.onDirtyChange(false);
  }, [lifecycle]);
  return <section data-oria-core-agents-center-mode="embedded">Dirty Agent</section>;
}

describe('Settings leave guard', () => {
  let renderer: RenderedTree | undefined;

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('window', { electronAPI: {} });
  });

  afterEach(() => {
    act(() => renderer?.unmount());
    renderer = undefined;
    useConfirmStore.setState({ state: null });
    vi.unstubAllGlobals();
  });

  function renderDirtySettings(
    options: {
      onClose?: () => void;
      onOpenCapabilityHub?: (page: 'discover' | 'skills' | 'mcp' | 'automations') => void;
      renderCapabilitySection?: (
        page: CapabilityCenterPage,
        lifecycle: SettingsSectionLifecycle
      ) => ReactNode;
    } = {}
  ) {
    act(() => {
      renderer = create(
        <SettingsPanel
          isOpen
          inline
          settings={settings}
          initialSection="agents"
          onClose={options.onClose ?? vi.fn()}
          onUpdate={vi.fn()}
          onOpenCapabilityHub={options.onOpenCapabilityHub ?? vi.fn()}
          renderAgentSection={(lifecycle): ReactNode => <DirtyAgent lifecycle={lifecycle} />}
          renderCapabilitySection={options.renderCapabilitySection}
        />
      );
    });
    return renderer!.root;
  }

  async function answerConfirmation(confirmed: boolean) {
    expect(useConfirmStore.getState().state?.message).toBe(
      'You have unsaved changes. If you leave now, your changes will be lost.'
    );
    await act(async () => useConfirmStore.getState().resolveConfirm(confirmed));
  }

  it('keeps Agents active when Models navigation is rejected and changes once when approved', async () => {
    const root = renderDirtySettings();
    const models = root.findByProps({ 'data-settings-nav-item': 'general' });

    act(() => models.props.onClick());
    await answerConfirmation(false);
    expect(root.findByProps({ 'data-settings-nav-item': 'models' }).props['aria-current']).toBe(
      'page'
    );
    expect(root.findByProps({ 'data-settings-shell': true }).props['data-settings-pane']).toBe(
      'directory'
    );

    act(() => models.props.onClick());
    await answerConfirmation(true);
    expect(root.findByProps({ 'data-settings-nav-item': 'general' }).props['aria-current']).toBe(
      'page'
    );
    expect(root.findByProps({ 'data-settings-shell': true }).props['data-settings-pane']).toBe(
      'detail'
    );
  });

  it('guards the Settings back button without closing on rejection', async () => {
    const onClose = vi.fn();
    const root = renderDirtySettings({ onClose });

    act(() => root.findByProps({ 'data-settings-back-button': true }).props.onClick());
    await answerConfirmation(false);
    expect(onClose).not.toHaveBeenCalled();

    act(() => root.findByProps({ 'data-settings-back-button': true }).props.onClick());
    await answerConfirmation(true);
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('guards internal capability navigation without closing Settings or opening an overlay', async () => {
    const onClose = vi.fn();
    const onOpenCapabilityHub = vi.fn();
    const root = renderDirtySettings({
      onClose,
      onOpenCapabilityHub,
      // The Hermes host embeds the capability hub inside Settings; capability
      // rows then navigate internally instead of leaving Settings.
      renderCapabilitySection: (page): ReactNode => (
        <section data-settings-view={page}>Embedded capability hub</section>
      ),
    });
    const skills = root.findByProps({ 'data-settings-nav-item': 'skills-plugins' });

    act(() => skills.props.onClick());
    await answerConfirmation(false);
    expect(onClose).not.toHaveBeenCalled();
    expect(onOpenCapabilityHub).not.toHaveBeenCalled();

    act(() => skills.props.onClick());
    await answerConfirmation(true);
    expect(onClose).not.toHaveBeenCalled();
    expect(onOpenCapabilityHub).not.toHaveBeenCalled();
    expect(
      root.findByProps({ 'data-settings-nav-item': 'skills-plugins' }).props['aria-current']
    ).toBe('page');
  });

  it('routes capability rows to the shared hub when no inline renderer is hosted', async () => {
    const onClose = vi.fn();
    const onOpenCapabilityHub = vi.fn();
    const root = renderDirtySettings({ onClose, onOpenCapabilityHub });
    const skills = root.findByProps({ 'data-settings-nav-item': 'skills-plugins' });

    act(() => skills.props.onClick());
    await answerConfirmation(false);
    expect(onClose).not.toHaveBeenCalled();
    expect(onOpenCapabilityHub).not.toHaveBeenCalled();

    act(() => skills.props.onClick());
    await answerConfirmation(true);
    expect(onClose).toHaveBeenCalledOnce();
    expect(onOpenCapabilityHub).toHaveBeenCalledWith('discover');
  });

  it('lets the first leave request exclusively own a pending confirmation', async () => {
    const onClose = vi.fn();
    const root = renderDirtySettings({ onClose });
    const models = root.findByProps({ 'data-settings-nav-item': 'general' });

    act(() => root.findByProps({ 'data-settings-back-button': true }).props.onClick());
    const firstConfirmation = useConfirmStore.getState().state;
    expect(firstConfirmation).not.toBeNull();

    act(() => models.props.onClick());
    expect(useConfirmStore.getState().state).toBe(firstConfirmation);

    await answerConfirmation(true);
    expect(onClose).toHaveBeenCalledOnce();
    expect(root.findByProps({ 'data-settings-nav-item': 'models' }).props['aria-current']).toBe(
      'page'
    );
    expect(models.props['aria-current']).toBeUndefined();
  });

  it('mounts the Artifacts editor for its deep link and keeps it out of General navigation', () => {
    const renderArtifactsSection = vi.fn(() => (
      <p data-settings-view="artifacts">Artifact preferences</p>
    ));
    act(() => {
      renderer = create(
        <SettingsPanel
          isOpen
          inline
          settings={settings}
          initialSection="artifacts"
          onClose={vi.fn()}
          onUpdate={vi.fn()}
          renderArtifactsSection={renderArtifactsSection}
        />
      );
    });
    const root = renderer!.root;
    expect(renderArtifactsSection).toHaveBeenCalled();
    expect(root.findAllByProps({ 'data-settings-view': 'artifacts' })).toHaveLength(1);
    expect(root.findByProps({ 'data-settings-nav-item': 'general' }).props['aria-current']).toBe(
      'page'
    );
    act(() =>
      root.findByProps({ 'data-settings-nav-item': 'projects-workspaces' }).props.onClick()
    );
    act(() => root.findByProps({ 'data-settings-nav-item': 'general' }).props.onClick());
    expect(root.findAllByProps({ 'data-settings-view': 'artifacts' })).toHaveLength(0);
    expect(useConfirmStore.getState().state).toBeNull();
  });

  it('guards the environment draft after the workspace and runtime editors are removed', async () => {
    vi.stubGlobal('window', {
      electronAPI: {
        oriaCore: {
          listEnvVars: vi.fn(),
          setEnvVar: vi.fn(),
          deleteEnvVar: vi.fn(),
          revealEnvVar: vi.fn(),
          getTerminalBackends: vi.fn(),
          selectTerminalBackend: vi.fn(),
          restartOriaCoreGateway: vi.fn(),
          getHubActionStatus: vi.fn(),
        },
      },
    });
    act(() => {
      renderer = create(
        <SettingsPanel isOpen inline settings={settings} onClose={vi.fn()} onUpdate={vi.fn()} />
      );
    });
    const root = renderer!.root;
    await act(async () =>
      root.findByProps({ 'data-settings-nav-item': 'projects-workspaces' }).props.onClick()
    );
    expect(WorkspaceSettingsSection).not.toHaveBeenCalled();
    expect(RuntimeSettingsSection).toHaveBeenCalled();
    expect(vi.mocked(RuntimeSettingsSection).mock.lastCall![0].onDirtyChange).toBeUndefined();
    const environment = vi.mocked(EnvCredentialsSection).mock.lastCall![0].onDirtyChange;
    act(() => environment(true));
    act(() => root.findByProps({ 'data-settings-nav-item': 'general' }).props.onClick());
    await answerConfirmation(false);
    expect(
      root.findByProps({ 'data-settings-nav-item': 'projects-workspaces' }).props['aria-current']
    ).toBe('page');
    act(() => environment(false));
    act(() => root.findByProps({ 'data-settings-nav-item': 'general' }).props.onClick());
    expect(useConfirmStore.getState().state).toBeNull();
    expect(root.findByProps({ 'data-settings-nav-item': 'general' }).props['aria-current']).toBe(
      'page'
    );
    // A callback from the old page must never dirty its successor.
    act(() => environment(true));
    await act(async () =>
      root.findByProps({ 'data-settings-nav-item': 'projects-workspaces' }).props.onClick()
    );
    expect(useConfirmStore.getState().state).toBeNull();
  });
});
