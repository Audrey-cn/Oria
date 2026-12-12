import { renderToStaticMarkup } from 'react-dom/server';
import { act, create, type RenderedTree } from '../helpers/render-tree';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DesktopOnlyNotice } from '../../src/shared/ui';
import { i18n } from '../../src/widgets/settings-shell/model/i18n';
import { SettingsPanel } from '../../src/widgets/settings-shell/ui/SettingsPanel';
import { ModelManagementSection } from '../../src/features/model-management/ui/ModelManagementSection';

import {
  ChatShellSettingsOverlay,
  preloadSettingsPanel,
} from '../../src/modules/chat-shell/components/ChatShellOverlays';
import type { OriaCoreModelCatalogController } from '../../src/modules/oria-shell';
import { ORIA_CORE_ROUND_1_PRODUCT_SHELL_CAPABILITIES } from '../../src/modules/oria-shell/model/oriaCoreProductShellCapabilities';
import type { AppSettings } from '../../src/types';
import type {
  OriaCoreModelSettingsBinding,
  SettingsSection,
} from '../../src/widgets/settings-shell';
import type {
  SettingsPanelProps,
  SettingsView,
} from '../../src/widgets/settings-shell/model/types';

const settings: AppSettings = {
  theme: 'auto',
  language: 'zh',
  modelProvider: 'anthropic',
  modelName: 'claude-sonnet-4-20250514',
  temperature: 0.7,
  maxTokens: 4096,
  modelIntelligence: 'standard',
  modelSpeed: 'standard',
  modelThinkingMode: 'auto',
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
};

function renderSettings(
  initialSection?: SettingsSection | SettingsView,
  options: Pick<
    SettingsPanelProps,
    'renderAgentSection' | 'renderArtifactsSection' | 'renderMaintenanceSection'
  > = {},
  language: 'zh' | 'en' = 'zh'
) {
  vi.stubGlobal('electronAPI', {
    oriaCore: completeOriaCoreSettingsBindings(),
  });
  return renderToStaticMarkup(
    <SettingsPanel
      isOpen
      inline
      settings={{ ...settings, language }}
      initialSection={initialSection}
      onClose={vi.fn()}
      onUpdate={vi.fn()}
      onOpenCapabilityHub={vi.fn()}
      renderAgentSection={options.renderAgentSection}
      renderArtifactsSection={options.renderArtifactsSection}
      renderMaintenanceSection={options.renderMaintenanceSection}
      oriaCoreModel={{
        controller: oriaCoreController(null),
        profiles: [null],
        selectedProfile: null,
      }}
    />
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function mountPanel(props: Partial<SettingsPanelProps> = {}) {
  return render(
    <SettingsPanel
      isOpen
      inline
      settings={settings}
      onClose={vi.fn()}
      onUpdate={vi.fn()}
      {...props}
    />
  );
}

it('closes the settings dialog with Escape but leaves nested dialogs and text inputs in control', async () => {
  const onClose = vi.fn();
  const { container } = mountPanel({
    onClose,
  });
  container.setAttribute('role', 'dialog');
  container.setAttribute('data-settings-overlay', '');
  const main = container.querySelector('main')!;
  const nested = document.createElement('div');
  nested.setAttribute('role', 'dialog');
  const input = document.createElement('input');
  main.append(nested, input);
  fireEvent.keyDown(nested, { key: 'Escape' });
  fireEvent.keyDown(input, { key: 'Escape' });
  fireEvent.keyDown(main, { key: 'Escape' });
  nested.setAttribute('aria-modal', 'true');
  document.body.append(nested);
  fireEvent.keyDown(main, { key: 'Escape' });
  nested.remove();
  expect(onClose).not.toHaveBeenCalled();
  fireEvent.keyDown(main, { key: 'Escape' });
  await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
});

function openAppearance() {
  const { container } = mountPanel();
  fireEvent.click(container.querySelector('[data-settings-tab="appearance"]')!);
  return container;
}

function navIds(html: string) {
  return Array.from(html.matchAll(/data-settings-nav-item="([^"]+)"/g), (match) => match[1]);
}

function groupIds(html: string) {
  return Array.from(html.matchAll(/data-settings-nav-group="([^"]+)"/g), (match) => match[1]);
}

function completeRuntimeBindings() {
  return {
    getTerminalBackends: vi.fn(),
    selectTerminalBackend: vi.fn(),
    listToolsets: vi.fn(),
    getToolsetConfig: vi.fn(),
    getToolsetModels: vi.fn(),
    setToolsetEnabled: vi.fn(),
    selectToolsetProvider: vi.fn(),
    selectToolsetModel: vi.fn(),
    restartOriaCoreGateway: vi.fn(),
    getHubActionStatus: vi.fn(),
  };
}

function completeOriaCoreSettingsBindings() {
  return {
    getSafetyConfig: vi.fn(),
    saveSafetyConfig: vi.fn(),
    getMemoryConfig: vi.fn(),
    saveMemoryConfig: vi.fn(),
    getWorkspaceConfig: vi.fn(),
    saveWorkspaceConfig: vi.fn(),
    listEnvVars: vi.fn(),
    setEnvVar: vi.fn(),
    deleteEnvVar: vi.fn(),
    revealEnvVar: vi.fn(),
    ...completeRuntimeBindings(),
  };
}

function renderOriaCoreSettings(initialSection: SettingsView | SettingsSection) {
  vi.stubGlobal('electronAPI', {
    oriaCore: completeOriaCoreSettingsBindings(),
    modelSettings: {
      getDefaultProjectDir: vi.fn(),
      setDefaultProjectDir: vi.fn(),
      pickDefaultProjectDir: vi.fn(),
    },
  });
  return renderToStaticMarkup(
    <SettingsPanel
      isOpen
      inline
      settings={settings}
      initialSection={initialSection}
      capabilities={ORIA_CORE_ROUND_1_PRODUCT_SHELL_CAPABILITIES.settings}
      onClose={vi.fn()}
      onUpdate={vi.fn()}
    />
  );
}

function oriaCoreController(profile: string | null = 'qa'): OriaCoreModelCatalogController {
  return {
    catalog: {
      profile,
      current: { provider: 'anthropic', model: 'claude' },
      sessionCurrent: null,
      deferred: null,
      providers: [
        {
          slug: 'anthropic',
          name: 'Anthropic',
          source: 'builtin',
          configured: true,
          authenticated: true,
          available: true,
          current: true,
          userDefined: false,
          authKind: 'api_key',
          warning: null,
          models: [
            {
              provider: 'anthropic',
              model: 'claude',
              name: 'Claude',
              featured: true,
              supportsFast: true,
              supportsReasoning: true,
              contextWindow: 200_000,
              inputPrice: 3,
              outputPrice: 15,
              warning: null,
            },
          ],
        },
      ],
      refreshedAt: '2026-08-16T04:05:06.000Z',
    },
    availableProviders: null,
    stale: false,
    loading: false,
    mutation: {
      operation: null,
      pending: false,
      error: null,
      refreshError: null,
      authProvider: null,
      authAttempt: null,
      authStatus: null,
    },
    error: null,
    refresh: vi.fn(async () => 'committed' as const),
    loadAvailableProviders: vi.fn(async () => undefined),
    loadProfileProviders: vi.fn(async () => []),
    loadAdvancedModelSettings: vi.fn(async () => ({
      profile,
      auxiliary: {
        main: { provider: 'anthropic', model: 'claude' },
        tasks: [],
      },
      moa: {
        defaultPreset: 'default',
        activePreset: '',
        presetCount: 1,
        enabledPresetCount: 0,
        defaultPresetComplete: true,
        enabled: false,
        aggregator: { provider: 'anthropic', model: 'claude' },
        referenceModelCount: 0,
      },
    })),
    setModel: vi.fn(),
    saveModelProviderKey: vi.fn(),
    disconnectModelProvider: vi.fn(),
    startModelProviderAuth: vi.fn(),
    getModelProviderAuthStatus: vi.fn(),
    completeModelProviderAuth: vi.fn(),
    cancelModelProviderAuth: vi.fn(),
    testCustomModelProvider: vi.fn(),
    upsertCustomModelProvider: vi.fn(),
    preflightDeleteCustomModelProvider: vi.fn(),
    deleteCustomModelProvider: vi.fn(),
    preflightCopyProfileModels: vi.fn(),
    copyProfileModels: vi.fn(),
    repairSessionModelIdentity: vi.fn(),
    cancelMutation: vi.fn(),
  } as unknown as OriaCoreModelCatalogController;
}

describe('Settings panel simplification', () => {
  it('routes a Hermes controller through the real overlay without mounting the legacy loader', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const legacyLoader = vi.fn(async () => ({ providers: {} }));
    vi.stubGlobal('electronAPI', { modelSettings: { get: legacyLoader } });
    vi.stubGlobal('localStorage', {
      getItem: vi.fn(() => null),
      setItem: vi.fn(),
      removeItem: vi.fn(),
    });
    const controller = oriaCoreController(null);
    let renderer: RenderedTree | undefined;

    await act(async () => {
      await preloadSettingsPanel();
    });
    await act(async () => {
      renderer = create(
        <ChatShellSettingsOverlay
          isOpen
          settings={{ ...settings, language: 'en' }}
          initialSection="models"
          onClose={vi.fn()}
          onUpdate={vi.fn()}
          oriaCoreModel={{
            controller,
            profiles: [null, 'qa', 'compliance'],
            selectedProfile: null,
          }}
        />
      );
    });

    await act(async () =>
      renderer!.root.findByProps({ 'data-settings-nav-item': 'models' }).props.onClick()
    );
    expect(
      renderer!.root.findAllByProps({
        'data-settings-editor': 'models',
        'data-oria-core-model-center': undefined,
      })
    ).toHaveLength(0);
    expect(renderer!.root.findByProps({ 'data-oria-core-model-center': true })).toBeTruthy();
    expect(legacyLoader).not.toHaveBeenCalled();
    const profileSelectors = renderer!.root
      .findAllByType('select')
      .filter((select) => select.props.id === 'oria-core-model-profile');
    expect(profileSelectors).toHaveLength(0);
    await act(async () => renderer?.unmount());

    await act(async () => {
      renderer = create(
        <ChatShellSettingsOverlay
          isOpen
          settings={{ ...settings, language: 'en' }}
          initialSection="models"
          onClose={vi.fn()}
          onUpdate={vi.fn()}
        />
      );
    });

    expect(
      renderer!.root.findAllByProps({
        'data-settings-editor': 'models',
        'data-oria-core-model-center': undefined,
      })
    ).toHaveLength(1);
    expect(legacyLoader).toHaveBeenCalledTimes(1);
    await act(async () => renderer?.unmount());
  });

  it('fails closed with a truthful disabled state for a malformed Hermes Profile binding', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const legacyLoader = vi.fn(async () => ({ providers: {} }));
    vi.stubGlobal('electronAPI', { modelSettings: { get: legacyLoader } });
    vi.stubGlobal('localStorage', {
      getItem: vi.fn(() => null),
      setItem: vi.fn(),
      removeItem: vi.fn(),
    });
    let renderer: RenderedTree | undefined;

    await act(async () => preloadSettingsPanel());
    await act(async () => {
      renderer = create(
        <ChatShellSettingsOverlay
          isOpen
          settings={{ ...settings, language: 'en' }}
          initialSection="models"
          onClose={vi.fn()}
          onUpdate={vi.fn()}
          oriaCoreModel={
            {
              controller: oriaCoreController(),
              profiles: [null, 'qa'],
              selectedProfile: ' qa ',
            } as unknown as OriaCoreModelSettingsBinding
          }
        />
      );
    });

    const error = renderer!.root.findByProps({ 'data-oria-core-model-binding-error': true });
    expect(error.children.join('')).toContain('Bot model controls are unavailable');
    expect(error.props.className).toContain('rounded-[var(--settings-card-radius)]');
    expect(error.props.className).not.toContain('rounded-[16px]');
    expect(renderer!.root.findAllByProps({ 'data-oria-core-model-center': true })).toHaveLength(0);
    expect(legacyLoader).not.toHaveBeenCalled();

    await act(async () => renderer?.unmount());

    await act(async () => {
      renderer = create(
        <ChatShellSettingsOverlay
          isOpen
          settings={{ ...settings, language: 'en' }}
          initialSection="models"
          onClose={vi.fn()}
          onUpdate={vi.fn()}
          oriaCoreModel={{
            controller: oriaCoreController('qa'),
            profiles: [null, 'compliance'],
            selectedProfile: 'qa',
          }}
        />
      );
    });

    expect(renderer!.root.findByProps({ 'data-oria-core-model-binding-error': true })).toBeTruthy();
    expect(renderer!.root.findAllByProps({ 'data-oria-core-model-center': true })).toHaveLength(0);
    expect(legacyLoader).not.toHaveBeenCalled();

    await act(async () => renderer?.unmount());
  });

  it.each([
    ['zh', '常规与外观', '已归档对话'],
    ['en', 'General & Appearance', 'Archived chats'],
  ] as const)(
    'opens the Appearance tab and moves focus to the next primary entry in %s',
    (language, first, second) => {
      const { container } = mountPanel({ settings: { ...settings, language } });
      const [appearance, general] = container.querySelectorAll<HTMLButtonElement>(
        '[data-settings-nav-item]'
      );
      expect(appearance.textContent).toBe(first);
      expect(general.textContent).toBe(second);
      expect(appearance.getAttribute('aria-current')).toBe('page');
      expect(container.querySelector('[data-settings-view="appearance"]')).not.toBeNull();
      appearance.focus();
      fireEvent.keyDown(appearance, { key: 'ArrowDown' });
      expect(document.activeElement).toBe(general);
      fireEvent.keyDown(general, { key: 'Home' });
      expect(document.activeElement).toBe(appearance);
    }
  );

  it('renders consolidated workbench settings groups', () => {
    const html = renderSettings('general', {
      renderAgentSection: () => (
        <section data-oria-core-agents-center-mode="embedded">Embedded Agents</section>
      ),
    });

    expect(html).toContain('<nav aria-label="设置"');
    expect(groupIds(html)).toEqual(['personal', 'integrations', 'coding', 'archived']);
    expect(navIds(html)).toEqual([
      'general',
      'archived-chats',
      'models',
      'agent-channels',
      'skills-plugins',
      'permissions',
      'memory-context',
      'projects-workspaces',
      'voice',
    ]);
    expect(html).not.toContain('data-settings-utility-item="archived-chats"');
    expect(html).toContain('data-settings-utility-item="about"');
    expect(html).toMatch(
      /data-settings-nav-item="memory-context"[^>]*class="[^"]*cursor-pointer[^"]*"/
    );
    expect(html).toMatch(
      /data-settings-nav-item="memory-context"[^>]*>[\s\S]*?<svg[^>]*aria-hidden="true"/
    );
    expect(html).toContain('data-settings-nav-title');
    expect(html).not.toContain('data-settings-nav-item="advanced"');
    expect(html).not.toContain('data-settings-nav-item="capabilities"');
    expect(html).not.toContain('data-settings-nav-item="hermes-desktop"');
    expect(html).toContain('type="text"');
    expect(html).toContain('placeholder="搜索设置…"');
    expect(navIds(html)).not.toContain('agents');
    expect(navIds(html)).toContain('archived-chats');
  });

  it('uses one aligned content frame for every Settings view', () => {
    const views = [
      renderSettings('general'),
      renderSettings('models'),
      renderSettings('agents', {
        renderAgentSection: () => <section>Embedded Agents</section>,
      }),
      renderSettings('logs'),
    ];

    expect(views[0]).toContain('data-settings-page="normal"');
    expect(views[1]).toContain('data-settings-page="normal"');
    expect(views[2]).toContain('data-settings-page="normal"');
    expect(views[3]).toContain('data-settings-page="normal"');
    expect(views[3]).toContain('data-settings-view="diagnostics"');
    expect(views[1]).toContain('data-settings-editor="models"');
    expect(views[1]).toContain('data-settings-editor-pane="providers"');
    expect(views[1]).not.toContain('data-local-settings-page-title="true"');
    for (const html of views) expect(html).toContain('max-w-[var(--settings-page-normal)]');
  });

  it('routes navigation through a width-aware SettingsPage and keeps compact back navigation in the detail DOM', () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('electronAPI', {
      oriaCore: completeOriaCoreSettingsBindings(),
      modelSettings: {
        getDefaultProjectDir: vi.fn(),
        setDefaultProjectDir: vi.fn(),
        pickDefaultProjectDir: vi.fn(),
      },
    });
    let renderer: RenderedTree | undefined;

    act(() => {
      renderer = create(
        <SettingsPanel
          isOpen
          inline
          settings={settings}
          onClose={vi.fn()}
          onUpdate={vi.fn()}
          oriaCoreModel={{
            controller: oriaCoreController(),
            profiles: [null, 'qa'],
            selectedProfile: 'qa',
          }}
        />
      );
    });

    act(() => renderer!.root.findByProps({ 'data-settings-nav-item': 'models' }).props.onClick());

    expect(renderer!.root.findByProps({ 'data-settings-shell': true }).props).toMatchObject({
      'data-settings-layout': 'page',
      'data-settings-pane': 'detail',
    });
    expect(renderer!.root.findByProps({ 'data-settings-page': 'normal' })).toBeTruthy();
    // Content-width contract: the 20px page padding lives on the detail scroll
    // container, outside the max-width content column.
    expect(renderer!.root.findByProps({ 'data-settings-detail': true }).props.className).toContain(
      'p-[var(--settings-page-padding)]'
    );
    expect(renderer!.root.findByProps({ 'data-settings-editor': 'models' })).toBeTruthy();
    expect(renderer!.root.findAllByProps({ 'data-local-settings-page-title': true })).toHaveLength(
      0
    );
    expect(
      renderer!.root.findByProps({ 'data-settings-compact-back': true }).props['aria-label']
    ).toBe('返回设置');

    act(() => renderer?.unmount());
  });

  it('navigates from inline search results and clears the query on activation', () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('electronAPI', {
      oriaCore: completeOriaCoreSettingsBindings(),
      modelSettings: {
        getDefaultProjectDir: vi.fn(),
        setDefaultProjectDir: vi.fn(),
        pickDefaultProjectDir: vi.fn(),
      },
    });
    let renderer: RenderedTree | undefined;

    act(() => {
      renderer = create(
        <SettingsPanel isOpen inline settings={settings} onClose={vi.fn()} onUpdate={vi.fn()} />
      );
    });
    const search = renderer!.root.findByProps({ role: 'searchbox', 'aria-label': '搜索设置' });
    act(() => search.props.onChange({ target: { value: '外观' } }));

    expect(
      renderer!.root
        .findAll((node) => typeof node.props['data-settings-nav-item'] === 'string')
        .map((item) => item.props['data-settings-nav-item'])
    ).toEqual([]);
    const result = renderer!.root.findByProps({ 'data-settings-search-result': 'appearance' });
    expect(result.props.className).toContain('bg-control-hover');
    act(() => result.props.onClick());

    expect(
      renderer!.root.findByProps({ role: 'searchbox', 'aria-label': '搜索设置' }).props.value
    ).toBe('');
    expect(
      renderer!.root.findByProps({ 'data-settings-nav-item': 'general' }).props['aria-current']
    ).toBe('page');
    expect(
      renderer!.root.findByProps({ 'data-settings-shell': true }).props['data-settings-pane']
    ).toBe('detail');

    act(() => renderer?.unmount());
  });

  it('surfaces row-level documents with a panel header and lands on the anchored row', () => {
    const { getByRole } = mountPanel();
    const search = getByRole('searchbox', { name: '搜索设置' }) as HTMLInputElement;
    fireEvent.change(search, { target: { value: '显示名称' } });

    const result = getByRole('button', { name: '显示名称' });
    expect(result.className).toContain('ps-8');
    expect.soft(result.parentElement?.firstElementChild?.textContent).toBe('外观');
    expect.soft(result.getAttribute('data-settings-search-result')).toBe('appearance.display-name');
    fireEvent.click(result);

    const detail = getByRole('main');
    expect
      .soft(detail.querySelector('[data-settings-row-id="appearance.display-name"]'))
      .not.toBeNull();
    expect
      .soft(detail.querySelector('[data-settings-row-id="appearance.language"]'))
      .not.toBeNull();
    expect(search.value).toBe('');
  });

  it('renders the detail title as an in-flow Codex-style page header', () => {
    const html = renderSettings('general');

    expect(html).toContain('data-settings-page-header');
    expect(html).toMatch(
      /data-settings-page-header[^>]*class="[^"]*pb-\[var\(--settings-header-gap\)\][^"]*"/
    );
    expect(html).toMatch(
      /<h1[^>]*class="[^"]*text-2xl[^"]*font-medium[^"]*"[^>]*>常规与外观<\/h1>/
    );
    expect(html).toContain('data-settings-page-content');
    expect(html).toContain('gap-[var(--settings-section-gap)]');
    expect(html).not.toContain('sticky top-0');
  });

  it.each(['en', 'zh'] as const)(
    'renders one localized page header per category in %s',
    (language) => {
      const labels = i18n[language];
      const pages = [
        ['general', labels.generalAndAppearance, labels.generalPageSubtitle],
        ['appearance', labels.generalAndAppearance, labels.generalPageSubtitle],
        ['models', labels.modelsAndRouting, labels.modelsScopeHint],
        ['skills-plugins', labels.extensionsAndAutomation, labels.pluginsSectionSubtitle],
        ['automations', labels.extensionsAndAutomation, labels.pluginsSectionSubtitle],
        ['permissions', labels.safetyPermissions, labels.permissionsPageSubtitle],
        ['memory-context', labels.memoryData, labels.memoryPageSubtitle],
        ['projects-workspaces', labels.workspaceAndDevelopment, labels.projectsPageSubtitle],
        ['archived-chats', labels.archivedThreadsTitle, labels.archivePageSubtitle],
        ['about', labels.aboutAndDiagnostics, labels.aboutPageSubtitle],
      ] as const;

      for (const [view, title, subtitle] of pages) {
        const html = renderSettings(view, {}, language);
        const page = new DOMParser().parseFromString(html, 'text/html');
        const header = page.querySelector('[data-settings-page-header]')!;
        expect(page.querySelectorAll('h1')).toHaveLength(1);
        expect(header.querySelector('h1')?.textContent).toBe(title);
        const subtitles = header.querySelectorAll('p');
        expect(subtitles).toHaveLength(1);
        expect(subtitles[0].textContent).toBe(subtitle);
        expect(subtitles[0].classList.contains('text-base')).toBe(true);
      }
    }
  );

  it('renders the real injected Agents view as embedded content without a nested modal', () => {
    const html = renderSettings('agents', {
      renderAgentSection: () => (
        <section data-oria-core-agents-center-mode="embedded" data-settings-editor="agents">
          Embedded Agents
        </section>
      ),
    });

    expect(html).toContain('data-settings-view="models"');
    expect(html).toContain('data-settings-page="normal"');
    expect(html).toContain('data-settings-editor="agents"');
    expect(html).toContain('data-oria-core-agents-center-mode="embedded"');
    expect(html).not.toContain('aria-modal="true"');
    expect(html).not.toContain('data-local-settings-page-title="true"');
  });

  it('keeps the user-selected Agents destination when its live controller rerenders', () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('electronAPI', {
      oriaCore: {
        getSafetyConfig: vi.fn(),
        saveSafetyConfig: vi.fn(),
      },
    });
    let renderer: RenderedTree | undefined;
    const panel = (label: string) => (
      <SettingsPanel
        isOpen
        inline
        settings={settings}
        initialSection="general"
        onClose={vi.fn()}
        onUpdate={vi.fn()}
        renderAgentSection={() => <section data-agent-settings-live>{label}</section>}
      />
    );

    act(() => {
      renderer = create(panel('Agents controller v1'));
    });
    act(() => renderer!.root.findByProps({ 'data-settings-nav-item': 'models' }).props.onClick());
    act(() => renderer!.root.findByProps({ 'data-settings-model-tab': 'agents' }).props.onClick());
    expect(renderer!.root.findByProps({ 'data-agent-settings-live': true }).children).toEqual([
      'Agents controller v1',
    ]);

    act(() => renderer!.update(panel('Agents controller v2')));
    expect(renderer!.root.findByProps({ 'data-agent-settings-live': true }).children).toEqual([
      'Agents controller v2',
    ]);

    act(() => renderer?.unmount());
  });

  it('keeps Settings open and renders extension destinations in the content area', () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('electronAPI', {
      oriaCore: {
        getSafetyConfig: vi.fn(),
        saveSafetyConfig: vi.fn(),
      },
    });
    const onClose = vi.fn();
    const onOpenCapabilityHub = vi.fn();
    let renderer: RenderedTree | undefined;

    act(() => {
      renderer = create(
        <SettingsPanel
          isOpen
          inline
          settings={settings}
          onClose={onClose}
          onUpdate={vi.fn()}
          onOpenCapabilityHub={onOpenCapabilityHub}
          renderCapabilitySection={(page) => (
            <section data-settings-capability={page}>Embedded capability</section>
          )}
        />
      );
    });
    const skills = renderer!.root.findByProps({ 'data-settings-nav-item': 'skills-plugins' });
    act(() => skills.props.onClick());

    expect(onClose).not.toHaveBeenCalled();
    expect(onOpenCapabilityHub).not.toHaveBeenCalled();
    expect(skills.props['aria-current']).toBe('page');
    expect(renderer!.root.findByProps({ 'data-settings-capability': 'discover' })).toBeTruthy();
    act(() => renderer?.unmount());
  });

  it('keeps an internal destination selected and resets the content scroll', () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('electronAPI', { oriaCore: completeOriaCoreSettingsBindings() });
    const main = { scrollTop: 120 };
    let renderer: RenderedTree | undefined;

    act(() => {
      renderer = create(
        <SettingsPanel
          isOpen
          inline
          settings={{ ...settings, language: 'en' }}
          initialSection="general"
          onClose={vi.fn()}
          onUpdate={vi.fn()}
        />,
        { createRefValue: (element) => (element.type === 'main' ? main : {}) }
      );
    });
    main.scrollTop = 120;
    const memory = renderer!.root.findByProps({ 'data-settings-nav-item': 'memory-context' });
    act(() => memory.props.onClick());

    expect(memory.props['aria-current']).toBe('page');
    expect(
      renderer!.root.findByProps({ 'data-settings-page-header': true }).findByType('h1').children
    ).toEqual(['Memory & Data']);
    expect(main.scrollTop).toBe(0);
    act(() => renderer?.unmount());
  });

  it('hides unavailable draft tabs while retaining parent pages with available local tools', async () => {
    vi.stubGlobal('electronAPI', {
      oriaCore: {
        getMemoryConfig: vi.fn(),
        getWorkspaceConfig: vi.fn(),
        listEnvVars: vi.fn(),
        getTerminalBackends: vi.fn(),
        getAdvancedConfig: vi.fn(),
      },
    });
    const html = renderToStaticMarkup(
      <SettingsPanel
        isOpen
        inline
        settings={settings}
        initialSection="projects-workspaces"
        showArchivedSessions
        capabilities={{
          sections: {
            general: true,
            models: true,
            permissions: true,
            capabilities: true,
            dataPrivacy: true,
            advanced: true,
          },
          advancedSections: {
            interface: true,
            shortcuts: true,
            externalAdvisers: true,
            selfCheck: true,
            logs: true,
            about: true,
          },
        }}
        onClose={vi.fn()}
        onUpdate={vi.fn()}
      />
    );

    for (const id of ['projects-workspaces', 'agent-channels']) {
      expect(html).toContain(`data-settings-nav-item="${id}"`);
    }
    for (const id of ['environments', 'terminal-execution']) {
      expect(html).not.toContain(`data-settings-nav-item="${id}"`);
    }
    expect(html).not.toContain('data-settings-tab="projects-workspaces"');
    expect(html).not.toContain('data-settings-tab="terminal-execution"');
    expect(html).not.toContain('data-default-project-dir');
    expect(html).not.toContain('data-oria-core-env-credentials-settings');
    expect(html).not.toContain('data-oria-core-runtime-settings');
    expect(html).not.toContain('role="tablist"');
    expect(html).toContain('data-settings-view="git"');
    const { container, unmount } = mountPanel({ initialSection: 'memory-context' });
    expect(container.querySelector('[data-settings-tab="memory-context"]')).toBeNull();
    expect(container.querySelector('[data-oria-core-memory-settings]')).toBeNull();
    expect(
      container.querySelector('[data-settings-nav-item="general"]')?.getAttribute('aria-current')
    ).toBe('page');
    await waitFor(() =>
      expect(
        container.querySelector('#settings-tab-panel [data-settings-view="appearance"]')
      ).not.toBeNull()
    );
    unmount();

    // The tab strip is rendered when both Memory and Usage are available.
    expect(renderOriaCoreSettings('usage')).toMatch(
      /data-settings-tab="usage"[^>]*aria-selected="true"/
    );
  });

  it('exposes draft-backed rows when their real renderer bindings are complete', () => {
    vi.stubGlobal('electronAPI', {
      oriaCore: {
        getMemoryConfig: vi.fn(),
        saveMemoryConfig: vi.fn(),
        getWorkspaceConfig: vi.fn(),
        saveWorkspaceConfig: vi.fn(),
        listEnvVars: vi.fn(),
        setEnvVar: vi.fn(),
        deleteEnvVar: vi.fn(),
        revealEnvVar: vi.fn(),
        ...completeRuntimeBindings(),
      },
    });
    const html = renderToStaticMarkup(
      <SettingsPanel isOpen inline settings={settings} onClose={vi.fn()} onUpdate={vi.fn()} />
    );

    for (const id of ['memory-context', 'projects-workspaces']) {
      expect(html).toContain(`data-settings-nav-item="${id}"`);
    }
    expect(html).not.toContain('data-settings-nav-item="environments"');
    expect(html).not.toContain('data-settings-nav-item="terminal-execution"');
  });

  it('routes each complete Hermes Settings capability to its user task section', () => {
    expect(renderOriaCoreSettings('permissions')).toContain('data-oria-core-safety-settings');
    expect(renderOriaCoreSettings('memory-context')).toContain('data-oria-core-memory-settings');
    expect(renderOriaCoreSettings('projects-workspaces')).toContain('data-default-project-dir');
    expect(renderOriaCoreSettings('environments')).toContain(
      'data-oria-core-env-credentials-settings'
    );
    expect(renderOriaCoreSettings('terminal-execution')).toContain(
      'data-oria-core-runtime-settings'
    );
    expect(renderOriaCoreSettings('diagnostics')).toContain('data-self-check-section');
    expect(renderOriaCoreSettings('diagnostics')).not.toContain(
      'data-oria-core-desktop-parity-settings'
    );
  });

  it('shows Hermes Permissions only when the product and complete Safety pair are available', () => {
    vi.stubGlobal('electronAPI', {
      oriaCore: {
        getSafetyConfig: vi.fn(),
        saveSafetyConfig: vi.fn(),
      },
    });

    const html = renderToStaticMarkup(
      <SettingsPanel
        isOpen
        inline
        settings={settings}
        capabilities={ORIA_CORE_ROUND_1_PRODUCT_SHELL_CAPABILITIES.settings}
        onClose={vi.fn()}
        onUpdate={vi.fn()}
      />
    );

    expect(html).toContain('data-settings-nav-item="permissions"');
  });

  it.each(['getSafetyConfig', 'saveSafetyConfig'] as const)(
    'keeps Hermes Permissions hidden when the %s binding is missing',
    (missingBinding) => {
      const safetyBindings = {
        getSafetyConfig: vi.fn(),
        saveSafetyConfig: vi.fn(),
      };
      safetyBindings[missingBinding] = undefined as never;
      vi.stubGlobal('electronAPI', { oriaCore: safetyBindings });

      const html = renderToStaticMarkup(
        <SettingsPanel
          isOpen
          inline
          settings={settings}
          capabilities={ORIA_CORE_ROUND_1_PRODUCT_SHELL_CAPABILITIES.settings}
          onClose={vi.fn()}
          onUpdate={vi.fn()}
        />
      );

      expect(html).not.toContain('data-settings-nav-item="permissions"');
    }
  );

  it.each([
    'getTerminalBackends',
    'selectTerminalBackend',
    'restartOriaCoreGateway',
    'getHubActionStatus',
  ] as const)('keeps Runtime hidden when the %s binding is missing', (missingBinding) => {
    const runtimeBindings = completeRuntimeBindings();
    runtimeBindings[missingBinding] = undefined as never;
    vi.stubGlobal('electronAPI', { oriaCore: runtimeBindings });

    const html = renderToStaticMarkup(
      <SettingsPanel
        isOpen
        inline
        settings={settings}
        initialSection="terminal-execution"
        onClose={vi.fn()}
        onUpdate={vi.fn()}
      />
    );

    expect(html).not.toContain('data-settings-nav-item="terminal-execution"');
    expect(html).not.toContain('data-settings-tab="terminal-execution"');
    expect(html).not.toContain('data-oria-core-runtime-settings');
    expect(html).toContain('data-settings-nav-item="projects-workspaces"');
  });

  it('never renders the obsolete Hermes Desktop parity overview', () => {
    const html = renderSettings('general');

    expect(html).not.toContain('data-settings-route="hermes-desktop"');
    expect(html).not.toContain('data-oria-core-desktop-parity-settings');
  });

  it.each([
    ['account', 'general'],
    ['appearance', 'general'],
    ['notifications', 'general'],
    ['context-permissions', 'permissions'],
    ['memory', 'memory-context'],
    ['data', 'memory-context'],
  ] as const)('maps the legacy %s deep link to %s', (legacy, parent) => {
    const page = new DOMParser().parseFromString(renderSettings(legacy), 'text/html');
    const navItem = page.querySelector(`[data-settings-nav-item="${parent}"]`);
    expect(navItem).not.toBeNull();
    expect.soft(navItem?.getAttribute('aria-current')).toBe('page');
    if (legacy === 'appearance' || legacy === 'account') {
      const avatar = page.querySelector(
        '[data-settings-view="appearance"] button[aria-label="更换头像"]'
      );
      expect(avatar?.getAttribute('aria-expanded')).toBe('false');
    }
  });

  it('renders primary personal preferences and archives on separate pages', () => {
    const appearance = openAppearance().innerHTML;
    const general = renderSettings('general');
    const notifications = renderSettings('notifications');
    const dataPrivacy = renderOriaCoreSettings('data-privacy');
    const archivedChats = renderSettings('archived-chats');

    expect(general).toContain('data-settings-view="general"');
    expect(general).not.toContain('aria-label="更换头像"');
    expect(general).toContain('data-oria-core-chat-settings');
    expect(appearance).toContain('data-settings-view="appearance"');
    expect(appearance).toContain('aria-label="更换头像"');
    expect(appearance).not.toContain('data-oria-core-chat-settings');
    expect(appearance).not.toContain('<details data-settings-subsection="appearance"');
    expect(general).not.toContain('data-settings-view="shortcuts"');
    expect(general).not.toContain('data-settings-view="artifacts"');
    // 通知页已并入常规页（Codex 26.818）：深链落常规且通知区随迁。
    expect(notifications).toContain('data-settings-view="general"');
    expect(notifications).toContain('data-settings-anchor="notifications"');
    expect(dataPrivacy).toContain('data-settings-view="memory-context"');
    for (const control of [i18n.zh.openDataDirectory, i18n.zh.dataExport, i18n.zh.dataClearCache]) {
      expect(dataPrivacy).toContain(control);
      expect(archivedChats).not.toContain(control);
    }
    expect(dataPrivacy).not.toContain('data-archived-conversation-manager');
    expect(archivedChats).toContain('data-settings-view="archived-chats"');
    expect(archivedChats).toContain('data-archived-conversation-manager');
    expect(archivedChats).not.toContain('data-settings-view="data-privacy"');
  });

  it('keeps data actions reachable through the legacy data link when only their own desktop bindings are available', async () => {
    vi.stubGlobal('electronAPI', {
      openDataDirectory: vi.fn(),
      settingsMaintenance: { exportData: vi.fn(), clearCache: vi.fn() },
    });
    const { container } = mountPanel({ initialSection: 'data-privacy' });
    const detail = container.querySelector('[data-settings-detail]')!;
    await waitFor(() => expect(detail.querySelector('[data-settings-view]')).not.toBeNull());
    expect(detail.querySelector('[data-archived-conversation-manager]')).toBeNull();
    for (const control of [i18n.zh.openDataDirectory, i18n.zh.dataExport, i18n.zh.dataClearCache]) {
      expect.soft(detail.textContent).toContain(control);
    }
  });

  it.each([['maintenance', 'memory-context']] as const)(
    'opens the folded %s section when its legacy deep link is requested',
    (legacy, parent) => {
      const html = renderSettings(legacy, {
        renderMaintenanceSection: () => <p>Maintenance controls</p>,
      });
      const page = new DOMParser().parseFromString(html, 'text/html');
      expect(
        page.querySelector(`[data-settings-nav-item="${parent}"]`)?.getAttribute('aria-current')
      ).toBe('page');
      const details = page.querySelector<HTMLDetailsElement>(
        `details[data-settings-subsection="${legacy}"]`
      );
      expect.soft(details?.open).toBe(true);
      expect.soft(details?.querySelector('summary')?.textContent).toBeTruthy();
      expect(details?.textContent).toContain('Maintenance controls');
    }
  );

  it('opens the shortcut reference as the selected Help & About tab', () => {
    const page = new DOMParser().parseFromString(renderSettings('shortcuts'), 'text/html');
    expect(
      page.querySelector('[data-settings-utility-item="about"]')?.getAttribute('aria-current')
    ).toBe('page');
    expect(
      page.querySelector('[data-settings-tab="shortcuts"]')?.getAttribute('aria-selected')
    ).toBe('true');
    expect(page.querySelector('[data-settings-view="shortcuts"]')).not.toBeNull();
    expect(page.querySelector('[data-settings-view="general"]')).toBeNull();
    expect(page.querySelector('[data-settings-subsection="shortcuts"]')).toBeNull();
  });

  it.each(['environments', 'terminal-execution'] as const)(
    'keeps the %s deep link within Projects and opens its section',
    (legacy) => {
      const page = new DOMParser().parseFromString(renderOriaCoreSettings(legacy), 'text/html');
      expect(
        page
          .querySelector('[data-settings-nav-item="projects-workspaces"]')
          ?.getAttribute('aria-current')
      ).toBe('page');
      expect(
        page.querySelector<HTMLDetailsElement>(`[data-settings-subsection="${legacy}"]`)?.open
      ).toBe(true);
      expect(page.querySelector('[data-default-project-dir]')).not.toBeNull();
      expect(page.querySelector('[data-oria-core-env-credentials-settings]')).not.toBeNull();
      expect(page.querySelector('[data-oria-core-runtime-settings]')).not.toBeNull();
    }
  );

  it('keeps Worktrees in Git and Computer Use in Browser with their streamlined panels', async () => {
    vi.stubGlobal('electronAPI', {
      worktree: { oriaCore: { listAll: vi.fn(async () => ({ ok: true, bindings: [] })) } },
      computerUse: {},
    });
    for (const [legacy, parent] of [
      ['worktrees', 'git'],
      ['computer-use', 'browser'],
    ] as const) {
      const { container: page, unmount } = mountPanel({
        settings: {
          ...settings,
          gitBranchPrefix: 'newcc/',
          worktreeRoot: '',
          worktreeKeepCount: 10,
        },
        initialSection: legacy,
      });
      expect(
        page
          .querySelector(
            `[data-settings-nav-item="${legacy === 'worktrees' ? 'projects-workspaces' : 'voice'}"]`
          )
          ?.getAttribute('aria-current')
      ).toBe('page');
      if (page.querySelector('[role="tablist"]'))
        expect(
          page.querySelector(`[data-settings-tab="${parent}"]`)?.getAttribute('aria-selected')
        ).toBe('true');
      expect(page.querySelector(`[data-settings-nav-item="${legacy}"]`)).toBeNull();
      expect(
        page.querySelector<HTMLDetailsElement>(`[data-settings-subsection="${legacy}"]`)?.open
      ).toBe(true);
      await waitFor(() =>
        expect(page.querySelector(`[data-settings-view="${legacy}"]`)).not.toBeNull()
      );
      unmount();
    }
  });

  it('keeps the SSH tab within development settings and describes its capabilities', () => {
    vi.stubGlobal('electronAPI', { ssh: {} });
    const html = renderToStaticMarkup(
      <SettingsPanel
        isOpen
        inline
        settings={{ ...settings, language: 'en' }}
        initialSection="ssh"
        onClose={vi.fn()}
        onUpdate={vi.fn()}
      />
    );
    const page = new DOMParser().parseFromString(html, 'text/html');
    expect(page.querySelector('[data-settings-nav-item="ssh"]')).toBeNull();
    expect(
      page
        .querySelector('[data-settings-nav-item="projects-workspaces"]')
        ?.getAttribute('aria-current')
    ).toBe('page');
    expect(page.querySelector('[data-settings-tab="ssh"]')?.textContent).toBe(
      'SSH remote host management'
    );
    expect(page.querySelector('[data-settings-page-subtitle]')?.textContent).toBe(
      i18n.en.sshSectionSubtitle
    );
    expect(page.querySelector('[data-settings-view="ssh"]')?.textContent).not.toContain(
      i18n.en.sshSectionSubtitle
    );
  });

  it('scrolls an Appearance search result directly to the visible primary row', () => {
    const { container, getByRole } = mountPanel({ initialSection: 'general' });
    const previous = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollIntoView');
    const scroll = vi.fn<HTMLElement['scrollIntoView']>();
    HTMLElement.prototype.scrollIntoView = scroll;
    try {
      fireEvent.change(getByRole('searchbox'), { target: { value: '主题' } });
      fireEvent.click(container.querySelector('[data-settings-search-result="appearance.theme"]')!);

      expect
        .soft(
          container
            .querySelector('[data-settings-nav-item="general"]')
            ?.getAttribute('aria-current')
        )
        .toBe('page');
      const row = getByRole('main').querySelector(
        '[data-settings-view="appearance"] [data-settings-row-id="appearance.theme"]'
      );
      expect.soft(row).not.toBeNull();
      const rowScrolls = scroll.mock.calls.filter(
        (_, index) => scroll.mock.contexts[index] === row
      );
      expect(rowScrolls).toContainEqual([{ block: 'center' }]);
    } finally {
      if (previous) Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', previous);
      else delete (HTMLElement.prototype as Partial<HTMLElement>).scrollIntoView;
    }
  });

  it('scrolls legacy notification and Appearance deep links to the visible settings', () => {
    const panel = (initialSection: SettingsSection) => (
      <SettingsPanel
        isOpen
        inline
        settings={settings}
        initialSection={initialSection}
        onClose={vi.fn()}
        onUpdate={vi.fn()}
      />
    );
    const { container, rerender } = render(panel('general'));
    const main = container.querySelector('main')!;
    const notifications = main.querySelector<HTMLElement>(
      '[data-settings-anchor="notifications"]'
    )!;
    notifications.scrollIntoView = vi.fn();
    rerender(panel('notifications'));
    expect(notifications.scrollIntoView).toHaveBeenCalledWith({ block: 'start' });

    // Appearance now owns the whole page. A deep link must bring its content back to the top.
    main.scrollTop = 120;
    rerender(panel('appearance'));
    expect.soft(main.scrollTop).toBe(0);
    expect(
      main.querySelector(
        '[data-settings-view="appearance"] [data-settings-row-id="appearance.theme"]'
      )
    ).not.toBeNull();
  });

  it('groups general and appearance preferences into shared setting cards and row stacks', () => {
    const appearance = openAppearance().innerHTML;
    const general = renderSettings('general');

    expect(general).toContain('data-settings-card="default"');
    expect(general).toContain('data-settings-row-stack="true"');
    expect(general).toContain('data-settings-row="default"');
    expect(appearance).toContain('data-settings-card="default"');
    expect(appearance).toContain('data-settings-row-stack="true"');
    expect(appearance).toContain('data-settings-row-id="appearance.language"');
    expect(appearance.match(/data-settings-row="default"/g)?.length).toBeGreaterThanOrEqual(3);
  });

  it('normalizes diagnostic and log boundaries to the shared card radius', async () => {
    const { container } = mountPanel({ initialSection: 'logs' });
    await waitFor(() =>
      expect(container.querySelector('[data-settings-editor="logs"]')).not.toBeNull()
    );
    const logs = container.innerHTML;
    const diagnostics = renderSettings('diagnostics');

    expect(diagnostics).toContain('data-settings-card="default"');
    expect(logs).toContain('data-settings-card="default"');
    expect(diagnostics).toContain('rounded-[var(--settings-card-radius)]');
    expect(logs).toContain('rounded-[var(--settings-card-radius)]');
    expect(diagnostics).not.toMatch(/data-self-check-section[^>]*class="[^"]*py-4/);
    expect(logs).not.toMatch(/data-settings-view="logs"[\s\S]*?<section class="[^"]*py-4/);
  });

  it('uses 40px section rhythm and 16px primary cards on complex Hermes tabs', () => {
    const memory = renderOriaCoreSettings('memory-context');
    const chat = renderSettings('general');
    const permissions = renderOriaCoreSettings('permissions');
    const workspace = renderOriaCoreSettings('projects-workspaces');
    const runtime = renderOriaCoreSettings('terminal-execution');
    const environment = renderOriaCoreSettings('environments');

    expect(memory).toMatch(
      /data-oria-core-memory-settings[^>]*class="[^"]*gap-\[var\(--settings-section-gap\)\]/
    );
    expect(chat).toMatch(
      /data-oria-core-chat-settings[^>]*class="[^"]*gap-\[var\(--settings-section-gap\)\]/
    );
    expect(permissions).toMatch(
      /data-oria-core-safety-settings[^>]*class="[^"]*gap-\[var\(--settings-section-gap\)\]/
    );
    expect(permissions).toMatch(
      /data-settings-view="permissions"[^>]*gap-\[var\(--settings-section-gap\)\]/
    );
    expect(workspace).toMatch(
      /data-settings-view="projects-workspaces"[^>]*gap-\[var\(--settings-section-gap\)\]/
    );
    expect(runtime).toMatch(
      /data-oria-core-runtime-settings[^>]*class="[^"]*gap-\[var\(--settings-section-gap\)\]/
    );
    expect(environment).toMatch(
      /data-oria-core-env-credentials-settings[^>]*class="[^"]*gap-\[var\(--settings-section-gap\)\]/
    );
    expect(workspace).toContain('data-settings-page=');
    for (const html of [memory, runtime, environment]) {
      expect(html).toContain('rounded-[var(--settings-card-radius)]');
    }
  });

  it('keeps avatar presets behind an explicit account action', () => {
    const page = openAppearance();
    const avatarButton = page.querySelector('button[aria-label="更换头像"]');
    expect(avatarButton?.getAttribute('aria-expanded')).toBe('false');
    expect(avatarButton?.getAttribute('aria-haspopup')).toBe('dialog');
    expect(avatarButton?.hasAttribute('aria-controls')).toBe(false);
    expect(page.querySelector('[role="dialog"]')).toBeNull();
    expect(page.querySelector('[data-avatar-preset-grid]')).toBeNull();
  });

  it('associates the display-name input with its visible field label', () => {
    const page = openAppearance();
    const input = page.querySelector<HTMLInputElement>('input[autocomplete="nickname"]');
    const label = page.querySelector('.profile-identity-fields label');
    expect(input?.getAttribute('value')).toBe('User');
    expect(input?.id).toBeTruthy();
    expect(label?.getAttribute('for')).toBe(input?.id);
    expect(label?.textContent).toBe(i18n.zh.displayName);
  });

  it('does not expose shared numeric model parameters on the canonical Models page', () => {
    const html = renderSettings('models');
    const numericInputs = html.match(/<input\b(?=[^>]*type="number")[^>]*>/g) ?? [];

    expect(numericInputs).toHaveLength(0);
  });

  it('omits the Profile pill and renders the Models title once', () => {
    const html = renderSettings('models', { renderAgentSection: () => <div>Agent options</div> });
    const page = new DOMParser().parseFromString(html, 'text/html');
    expect(page.querySelector('[data-model-profile-pill]')).toBeNull();
    expect(page.querySelector('#oria-core-model-profile')).toBeNull();
    expect(page.querySelector('[data-settings-editor="models"] h2')).toBeNull();
    const models = page.querySelector('[data-settings-view="models"]');
    expect(models?.querySelector('[role="tablist"]')?.textContent).toContain('模型路由与库');
    expect(models?.querySelector('[role="tablist"]')?.textContent).toContain('Bot 管理');
    expect(
      models
        ?.querySelector('[role="tabpanel"]:not([hidden]) [data-settings-editor]')
        ?.getAttribute('data-settings-editor')
    ).toBe('models');
    expect(page.querySelector('[data-settings-agent-options]')).toBeNull();
    expect(page.querySelector('[data-settings-view="agents"]')?.hasAttribute('hidden')).toBe(true);
  });

  it('names every provider-scoped numeric control in the provider editor', () => {
    const html = renderToStaticMarkup(
      <ModelManagementSection
        settings={settings}
        t={{ ...i18n.en, ...i18n.zh }}
        providerCards={[]}
        providerForm={{
          providerId: 'custom-provider',
          providerType: 'openai-compatible',
          displayName: 'Custom provider',
          baseUrl: 'http://localhost:4000/v1',
          modelListPath: '',
          chatCompletionPath: '',
          apiKey: '',
          manualModelId: 'custom-model',
          contextWindowOverride: '',
          temperature: '0.7',
          maxTokens: '4096',
        }}
        setProviderForm={vi.fn()}
        editingProviderId={null}
        isProviderFormOpen
        setIsProviderFormOpen={vi.fn()}
        isSavingProvider={false}
        isFetchingModels={false}
        isDiagnosingProviderForm={false}
        providerFormDiagnostic={null}
        providerFormFetchedModels={[]}
        modelFetchError=""
        onUpdate={vi.fn()}
        handleProviderTemplateChange={vi.fn()}
        openProviderForm={vi.fn()}
        saveProviderCard={async () => undefined}
        fetchProviderFormModels={async () => undefined}
        clearProviderFormFetchedModels={vi.fn()}
        deleteProviderCard={async () => undefined}
        pingAllProviders={vi.fn()}
        refreshOllamaModels={async () => []}
      />
    );
    const numericInputs = html.match(/<input\b(?=[^>]*type="number")[^>]*>/g) ?? [];

    expect(numericInputs).toHaveLength(3);
    for (const input of numericInputs) {
      expect(input).toContain('aria-labelledby=');
      expect(input).toContain('aria-describedby=');
    }
  });

  it('renders a consistent desktop-only notice', () => {
    const html = renderToStaticMarkup(
      <DesktopOnlyNotice title="桌面应用专属" description="请在 Electron 中管理此功能。" />
    );

    expect(html).toContain('data-desktop-only-notice');
    expect(html).toContain('桌面应用专属');
    expect(html).toContain('请在 Electron 中管理此功能。');
  });

  it('names the private REST surface without claiming Codex App Server compatibility', () => {
    expect(i18n.en.appServer).toBe('Local Control API');
    expect(i18n.zh.appServer).toBe('本地控制 API');
    expect(i18n.en.appServerDesc).toContain('Oria private');
    expect(i18n.zh.appServerDesc).toContain('Oria 私有');
    expect(`${i18n.en.appServer} ${i18n.zh.appServer}`).not.toContain('App Server');
  });

  it('does not keep retired multi-kernel or Hermes adapter copy in Settings i18n', () => {
    const serializedCopy = JSON.stringify(i18n);

    expect(Object.keys(i18n.en).filter((key) => key.startsWith('agentEngine'))).toEqual([]);
    expect(Object.keys(i18n.zh).filter((key) => key.startsWith('agentEngine'))).toEqual([]);
    expect(serializedCopy).not.toMatch(
      /Agent engines|local agent kernels|Hermes ACP|Hermes 原生 ACP/
    );
  });
});
