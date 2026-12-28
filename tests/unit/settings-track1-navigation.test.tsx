import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SettingsPanel } from '../../src/widgets/settings-shell/ui/SettingsPanel';
import { useConfirmStore } from '../../src/shared/ui';
import { FULL_PRODUCT_SHELL_CAPABILITIES } from '../../src/shared/types/product-shell-capabilities';
import type { AppSettings } from '../../src/types';
import type {
  SettingsPanelProps,
  SettingsSection,
} from '../../src/widgets/settings-shell/model/types';

const settings = {
  language: 'en',
  theme: 'auto',
  modelProvider: 'anthropic',
  modelName: 'claude-sonnet-4-20250514',
  userName: 'Avery',
  userAvatar: 'default',
  gitBranchPrefix: 'newcc/',
  allowedOrigins: [],
  inAppNotifications: true,
  systemNotifications: false,
} as AppSettings;

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  delete window.electronAPI;
});

function installMemoryBindings() {
  const values = {
    memoryEnabled: true,
    memoryCharLimit: 2200,
    contextEngine: 'compressor',
    compressionEnabled: true,
    compressionThreshold: 0.5,
    compressionTargetRatio: 0.2,
    compressionProtectLastN: 20,
  } as const;
  const openDataDirectory = vi.fn().mockResolvedValue({ ok: true });
  window.electronAPI = {
    oriaCore: {
      getMemoryConfig: vi.fn().mockResolvedValue({ profile: null, values }),
      saveMemoryConfig: vi.fn().mockResolvedValue({ ok: true, values }),
    },
    openDataDirectory,
  } as unknown as typeof window.electronAPI;
  return openDataDirectory;
}

async function waitForConnectorModule() {
  // Let the lazy route finish its cold import before timing the DOM update.
  await act(async () => {
    await import('../../src/widgets/settings-shell/ui/ConnectorStorefrontSection');
  });
}

function mount(section: SettingsSection, options: Partial<SettingsPanelProps> = {}) {
  return render(
    <SettingsPanel
      isOpen
      inline
      settings={settings}
      initialSection={section}
      onClose={vi.fn()}
      onUpdate={vi.fn()}
      {...options}
      renderCapabilitySection={(page, lifecycle) => (
        <button onClick={() => lifecycle.onDirtyChange(true)}>Edit {page}</button>
      )}
    />
  );
}

describe('Track 1 consolidated settings navigation', () => {
  it('opens the engines and routing tabs and syncs the selected Oria auxiliary model', async () => {
    const defaultRoute = { engine: 'oria-core', model: 'default' };
    let policy = {
      routingEnabled: true,
      engines: {},
      slots: {
        architecture: defaultRoute,
        frontend: defaultRoute,
        coding: defaultRoute,
        docs: defaultRoute,
        fast_utility: defaultRoute,
      },
    };
    const saveRoutingPolicy = vi.fn(async (next: typeof policy) => (policy = next));
    const listModelOptions = vi.fn(async () => ({
      providers: [
        {
          slug: 'mimo',
          name: 'Xiaomi MiMo',
          configured: true,
          models: [{ provider: 'mimo', model: 'mimo-v2.6-pro', name: 'MiMo V2.6 Pro' }],
        },
      ],
    }));
    const staticModelSettings = vi.fn(async () => ({ providers: {} }));
    const saveAuxiliaryModel = vi.fn().mockRejectedValueOnce(new Error('Oria Core unavailable'));
    window.electronAPI = {
      cliAgentBot: {
        detect: vi.fn(async () => [{ engine: 'claude-code', available: true, version: '2.1' }]),
        getRoutingPolicy: vi.fn(async () => policy),
        saveRoutingPolicy,
        testEngine: vi.fn(async () => ({ ok: true, latencyMs: 38 })),
      },
      oriaCore: { listModelOptions, saveAuxiliaryModel },
      modelSettings: { get: staticModelSettings },
    } as unknown as typeof window.electronAPI;
    const { container } = mount('engines-routing');
    expect(
      [...container.querySelectorAll('[data-settings-tab]')].map((tab) => tab.textContent?.trim())
    ).toEqual(['Providers & Models', 'Usage & Analytics', 'Engines', 'Task Routing']);
    expect(
      container.querySelector('[data-settings-nav-item="models"]')?.getAttribute('aria-current')
    ).toBe('page');
    expect(screen.getByRole('tab', { name: 'Engines' }).getAttribute('aria-selected')).toBe('true');
    fireEvent.click(await screen.findByRole('button', { name: 'Test Claude Code' }));
    await screen.findByText('Version check passed');
    expect(listModelOptions).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('tab', { name: 'Task Routing' }));
    const utility = await screen.findByRole('combobox', { name: 'Fast background utility Model' });
    await within(utility).findByRole('option', { name: 'Xiaomi MiMo · MiMo V2.6 Pro' });
    expect(listModelOptions).toHaveBeenCalledExactlyOnceWith({ profile: null, explicitOnly: true });
    expect(staticModelSettings).not.toHaveBeenCalled();
    fireEvent.change(utility, { target: { value: 'api:mimo/mimo-v2.6-pro' } });

    await screen.findByText('Routing was saved, but auxiliary model sync is incomplete.');
    expect(saveRoutingPolicy.mock.lastCall?.[0].slots.fast_utility).toEqual({
      engine: 'oria-core',
      model: 'api:mimo/mimo-v2.6-pro',
    });
    const tasks = ['title_generation', 'compression', 'curator'];
    const identity = { profile: null, provider: 'mimo', model: 'mimo-v2.6-pro' };
    expect(saveAuxiliaryModel.mock.calls).toEqual(tasks.map((task) => [{ ...identity, task }]));
    saveAuxiliaryModel.mockClear();
    fireEvent.click(screen.getByRole('button', { name: 'Retry sync' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Retry sync' })).toBeNull());
    expect(saveAuxiliaryModel.mock.calls).toEqual(tasks.map((task) => [{ ...identity, task }]));

    await act(async () =>
      fireEvent.click(container.querySelector('[data-settings-nav-item="models"]')!)
    );
    expect(
      [...container.querySelectorAll('[data-settings-tab]')].map((tab) => tab.textContent?.trim())
    ).toEqual(['Providers & Models', 'Usage & Analytics', 'Engines', 'Task Routing']);
    expect(screen.getByText('Anthropic')).toBeTruthy();
    expect(screen.getByText(`Model: ${settings.modelName}`)).toBeTruthy();
  });

  it('falls back to the available catalog when the explicit model pool is empty', async () => {
    const listModelOptions = vi
      .fn()
      .mockResolvedValueOnce({ providers: [] })
      .mockResolvedValueOnce({ providers: [] });
    window.electronAPI = {
      cliAgentBot: {
        detect: vi.fn(async () => []),
        getRoutingPolicy: vi.fn(async () => ({
          routingEnabled: true,
          engines: {},
          slots: {
            architecture: { engine: 'oria-core', model: 'default' },
            frontend: { engine: 'oria-core', model: 'default' },
            coding: { engine: 'oria-core', model: 'default' },
            docs: { engine: 'oria-core', model: 'default' },
            fast_utility: { engine: 'oria-core', model: 'default' },
          },
        })),
        saveRoutingPolicy: vi.fn(),
        testEngine: vi.fn(),
      },
      oriaCore: { listModelOptions },
    } as unknown as typeof window.electronAPI;
    mount('routing');
    await waitFor(() =>
      expect(listModelOptions.mock.calls).toEqual([
        [{ profile: null, explicitOnly: true }],
        [{ profile: null, explicitOnly: false }],
      ])
    );
  });

  it.each(['Notification history', 'Telemetry'])(
    'omits removed controls from settings search: %s',
    (query) => {
      const { container } = mount('general');
      fireEvent.change(screen.getByRole('searchbox', { name: 'Search settings' }), {
        target: { value: query },
      });
      expect(container.querySelector('[data-settings-search-result]')).toBeNull();
    }
  );

  it('finds the restored Tab rewrite preference on General', () => {
    const onUpdate = vi.fn();
    const { container } = mount('general', { onUpdate });
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search settings' }), {
      target: { value: 'Tab rewrite' },
    });
    fireEvent.click(container.querySelector('[data-settings-search-result="general"]')!);
    const row = container.querySelector<HTMLElement>(
      '[data-settings-view="general"] [data-settings-row-id="composer.tab-rewrite"]'
    )!;
    const toggle = within(row).getByRole('switch');
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    fireEvent.click(toggle);
    expect(onUpdate).toHaveBeenCalledWith({ composerTabRewriteEnabled: true });
  });

  it.each([
    ['skills-plugins', 'discover'],
    ['automations', 'automations'],
  ] as const)(
    'preserves the selected %s page when parent renderer references change',
    (section, page) => {
      const parentRender = () => (
        <SettingsPanel
          isOpen
          inline
          settings={settings}
          initialSection="general"
          onClose={vi.fn()}
          onUpdate={vi.fn()}
          capabilities={{
            ...FULL_PRODUCT_SHELL_CAPABILITIES.settings,
            sections: { ...FULL_PRODUCT_SHELL_CAPABILITIES.settings.sections },
            advancedSections: { ...FULL_PRODUCT_SHELL_CAPABILITIES.settings.advancedSections },
          }}
          renderCapabilitySection={(currentPage) => <p>Capability {currentPage}</p>}
          renderMaintenanceSection={() => <p>Maintenance controls</p>}
        />
      );
      const { container, rerender } = render(parentRender());
      fireEvent.click(container.querySelector('[data-settings-nav-item="skills-plugins"]')!);
      if (section === 'automations')
        fireEvent.click(container.querySelector('[data-settings-tab="automations"]')!);
      expect(screen.getByText(`Capability ${page}`)).toBeTruthy();

      rerender(parentRender());

      expect(
        container
          .querySelector('[data-settings-nav-item="skills-plugins"]')
          ?.getAttribute('aria-current')
      ).toBe('page');
      expect(screen.getByText(`Capability ${page}`)).toBeTruthy();
    }
  );

  it('preserves the current page when another settings destination becomes unavailable', () => {
    const props: SettingsPanelProps = {
      isOpen: true,
      inline: true,
      settings,
      initialSection: 'general',
      onClose: vi.fn(),
      onUpdate: vi.fn(),
      renderCapabilitySection: (page) => <p>Capability {page}</p>,
    };
    const { container, rerender } = render(<SettingsPanel {...props} />);
    fireEvent.click(container.querySelector('[data-settings-nav-item="skills-plugins"]')!);
    fireEvent.click(container.querySelector('[data-settings-tab="automations"]')!);

    rerender(
      <SettingsPanel
        {...props}
        capabilities={{
          ...FULL_PRODUCT_SHELL_CAPABILITIES.settings,
          sections: { ...FULL_PRODUCT_SHELL_CAPABILITIES.settings.sections, models: false },
        }}
      />
    );

    expect(screen.getByText('Capability automations')).toBeTruthy();
    expect(container.querySelector('[data-settings-nav-item="models"]')).toBeNull();
  });

  it('falls back when the selected capability destination becomes unavailable', () => {
    const props: SettingsPanelProps = {
      isOpen: true,
      inline: true,
      settings,
      initialSection: 'general',
      onClose: vi.fn(),
      onUpdate: vi.fn(),
    };
    const { container, rerender } = render(
      <SettingsPanel {...props} renderCapabilitySection={(page) => <p>Capability {page}</p>} />
    );
    fireEvent.click(container.querySelector('[data-settings-nav-item="skills-plugins"]')!);
    expect(screen.getByText('Capability discover')).toBeTruthy();

    rerender(<SettingsPanel {...props} />);

    expect(container.querySelector('[data-settings-nav-item="skills-plugins"]')).toBeNull();
    expect(
      container.querySelector('[data-settings-nav-item="general"]')?.getAttribute('aria-current')
    ).toBe('page');
    expect(container.querySelector('[data-settings-view="general"]')).not.toBeNull();
  });

  it('honors intentional initialSection changes after navigating within settings', async () => {
    const props: SettingsPanelProps = {
      isOpen: true,
      inline: true,
      settings,
      initialSection: 'general',
      onClose: vi.fn(),
      onUpdate: vi.fn(),
      renderCapabilitySection: (page) => <p>Capability {page}</p>,
    };
    const { container, rerender } = render(<SettingsPanel {...props} />);
    fireEvent.click(container.querySelector('[data-settings-nav-item="skills-plugins"]')!);
    fireEvent.click(container.querySelector('[data-settings-tab="automations"]')!);

    rerender(<SettingsPanel {...props} initialSection="mcp" />);
    expect(screen.getByRole('tab', { name: 'MCP servers' }).getAttribute('aria-selected')).toBe(
      'true'
    );
    const mcpPanel = screen.getByRole('tabpanel', { name: 'MCP servers' });
    await waitForConnectorModule();
    await within(mcpPanel).findByPlaceholderText('Search all connectors…');
    expect(mcpPanel.querySelector('[data-connector-storefront]')).not.toBeNull();

    rerender(<SettingsPanel {...props} initialSection="general" />);
    expect(container.querySelector('[data-settings-view="general"]')).not.toBeNull();
  });

  it.each([
    ['mcp', 'agent-channels', 'mcp'],
    ['usage', 'models', 'usage'],
    ['data-privacy', 'memory-context', 'memory-context'],
    ['git', 'projects-workspaces', 'git'],
    ['browser', 'voice', 'browser'],
    ['shortcuts', 'about', 'shortcuts'],
  ] as const)(
    'selects the correct parent and tab for %s deep links',
    async (legacy, parent, tab) => {
      const openDataDirectory = installMemoryBindings();
      const { container } = mount(legacy);
      const nav = container.querySelector(
        `[data-settings-${parent === 'about' ? 'utility' : 'nav'}-item="${parent}"]`
      );
      expect(nav?.getAttribute('aria-current')).toBe('page');
      if (legacy === 'data-privacy') {
        await waitFor(() =>
          expect(container.querySelector('[data-settings-view="memory-context"]')).not.toBeNull()
        );
        expect(screen.getByText('Open data directory')).toBeTruthy();
        fireEvent.click(screen.getByRole('button', { name: 'Open' }));
        expect(openDataDirectory).toHaveBeenCalledTimes(1);
        return;
      }
      if (container.querySelector('[role="tablist"]')) {
        expect(
          container.querySelector(`[data-settings-tab="${tab}"]`)?.getAttribute('aria-selected')
        ).toBe('true');
      }
      if (tab === 'mcp') await waitForConnectorModule();
      const content =
        tab === 'mcp' ? '[data-connector-storefront]' : `[data-settings-view="${tab}"]`;
      await waitFor(() =>
        expect(container.querySelector(`#settings-tab-panel ${content}`)).not.toBeNull()
      );
    }
  );

  it('opens the channels page on channel-only hosts', async () => {
    const onClose = vi.fn();
    window.electronAPI = {
      oriaCore: {
        listMessagingPlatforms: vi.fn(async () => ({ profile: null, platforms: [] })),
        listMessagingPairings: vi.fn(async () => ({ profile: null, pending: [], approved: [] })),
        updateMessagingPlatform: vi.fn(),
        restartMessagingPlatform: vi.fn(),
        testMessagingPlatform: vi.fn(),
        approveMessagingPairing: vi.fn(),
        revokeMessagingPairing: vi.fn(),
      },
    } as unknown as typeof window.electronAPI;
    const { container } = render(
      <SettingsPanel
        isOpen
        inline
        settings={settings}
        initialSection="general"
        onClose={onClose}
        onUpdate={vi.fn()}
      />
    );
    fireEvent.click(container.querySelector('[data-settings-nav-item="agent-channels"]')!);
    await screen.findByText('0 pending pairing requests');
    expect(container.querySelector('[data-settings-view="agent-channels"]')).not.toBeNull();
    expect(onClose).not.toHaveBeenCalled();
  });

  it.each([
    ['Language', 'appearance.language'],
    ['system notification', 'general.notifications'],
  ])('opens the visible settings row for %s', async (query, rowId) => {
    const { container } = mount('models');
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: query } });
    fireEvent.click(container.querySelector(`[data-settings-search-result="${rowId}"]`)!);
    await waitFor(() => {
      const row = container.querySelector(`[data-settings-row-id="${rowId}"]`);
      expect(row).not.toBeNull();
      expect(row!.closest('details:not([open])')).toBeNull();
    });
  });

  it('protects a capability draft from a new deep link until discard is confirmed', async () => {
    const confirm = vi.spyOn(useConfirmStore.getState(), 'showConfirm').mockResolvedValue(false);
    const props: SettingsPanelProps = {
      isOpen: true,
      inline: true,
      settings,
      onClose: vi.fn(),
      onUpdate: vi.fn(),
      renderCapabilitySection: (page, lifecycle) => (
        <button onClick={() => lifecycle.onDirtyChange(true)}>Edit {page}</button>
      ),
    };
    const { rerender, container } = render(
      <SettingsPanel {...props} initialSection="automations" />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Edit automations' }));
    rerender(<SettingsPanel {...props} initialSection="appearance" />);
    await waitFor(() => expect(confirm).toHaveBeenCalledOnce());
    expect(screen.getByRole('button', { name: 'Edit automations' })).toBeTruthy();
    confirm.mockResolvedValue(true);
    rerender(<SettingsPanel {...props} initialSection="general" />);
    await waitFor(() =>
      expect(container.querySelector('[data-settings-view="general"]')).not.toBeNull()
    );
  });

  it('opens chat preferences and avatar targets from settings search', () => {
    const { container } = mount('general');
    const search = screen.getByRole('searchbox', { name: 'Search settings' });
    fireEvent.change(search, { target: { value: 'Chat behavior' } });
    fireEvent.click(
      container.querySelector('[data-settings-search-result="general.chat-behavior"]')!
    );
    const chat = container.querySelector(
      '[data-settings-more-preferences] [data-settings-row-id="general.chat-behavior"]'
    );
    expect(chat).not.toBeNull();
    expect(chat!.closest('details:not([open])')).toBeNull();
    fireEvent.change(search, { target: { value: 'avatar' } });
    fireEvent.click(screen.getByRole('button', { name: 'Local avatar' }));
    expect(
      container.querySelector(
        '[data-settings-view="appearance"] [data-settings-row-id="appearance.avatar"]'
      )
    ).not.toBeNull();
  });

  it('finds Data migration directly and expands its section in Memory & Data', async () => {
    installMemoryBindings();
    const { container } = mount('general', {
      renderMaintenanceSection: () => <p>Maintenance controls</p>,
    });
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search settings' }), {
      target: { value: 'Data migration' },
    });
    fireEvent.click(
      container.querySelector('[data-settings-search-result="subsection.maintenance"]')!
    );
    expect(
      container
        .querySelector('[data-settings-nav-item="memory-context"]')
        ?.getAttribute('aria-current')
    ).toBe('page');
    await waitFor(() => {
      const maintenance = container.querySelector<HTMLDetailsElement>(
        '[data-settings-subsection="maintenance"]'
      );
      expect(maintenance?.open).toBe(true);
      expect(within(maintenance!).getByText('Maintenance controls')).toBeTruthy();
    });
  });

  it('opens Appearance deep links at the top of the page containing its primary controls', () => {
    const props: SettingsPanelProps = {
      isOpen: true,
      inline: true,
      settings,
      onClose: vi.fn(),
      onUpdate: vi.fn(),
    };
    const { container, rerender } = render(<SettingsPanel {...props} initialSection="general" />);
    const detail = screen.getByRole('main');
    detail.scrollTop = 240;
    expect(detail.scrollTop).toBe(240);

    rerender(<SettingsPanel {...props} initialSection="appearance" />);

    expect
      .soft(
        container.querySelector('[data-settings-nav-item="general"]')?.getAttribute('aria-current')
      )
      .toBe('page');
    expect
      .soft(
        detail.querySelector(
          '[data-settings-view="appearance"] [data-settings-row-id="appearance.theme"]'
        )
      )
      .not.toBeNull();
    expect(detail.scrollTop).toBe(0);
  });

  it('keeps the core directory reachable by keyboard while Help & About is active', () => {
    const { container } = mount('shortcuts');
    expect(container.querySelector('[data-settings-nav-item]')?.getAttribute('tabindex')).toBe('0');
    expect(screen.getByRole('tab', { name: 'Version' })).toBeTruthy();
  });

  it('keeps a dirty capability draft protected while changing tabs on the same page', async () => {
    const confirm = vi.spyOn(useConfirmStore.getState(), 'showConfirm').mockResolvedValue(false);
    const { container } = mount('general');
    fireEvent.click(container.querySelector('[data-settings-nav-item="skills-plugins"]')!);
    fireEvent.click(screen.getByRole('button', { name: 'Edit discover' }));
    fireEvent.click(screen.getByRole('tab', { name: 'Scheduled' }));
    await waitFor(() => expect(confirm).toHaveBeenCalledOnce());
    expect(
      screen.getByRole('tab', { name: 'Skills & plugins' }).getAttribute('aria-selected')
    ).toBe('true');
    confirm.mockResolvedValue(true);
    fireEvent.click(screen.getByRole('tab', { name: 'Scheduled' }));
    await waitFor(() =>
      expect(screen.getByRole('tab', { name: 'Scheduled' }).getAttribute('aria-selected')).toBe(
        'true'
      )
    );
    expect(
      within(screen.getByRole('tabpanel', { name: 'Scheduled' })).getByText('Edit automations')
    ).toBeTruthy();
  });

  it('finds Shortcuts through settings search and opens the searchable About cheat sheet', () => {
    const { container } = mount('general');
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search settings' }), {
      target: { value: 'Shortcuts' },
    });
    fireEvent.click(container.querySelector('[data-settings-search-result="shortcuts"]')!);
    const panel = container.querySelector('#settings-tab-panel')!;
    expect(within(panel as HTMLElement).getByRole('searchbox')).toBeTruthy();
    expect(
      container.querySelector('[data-settings-utility-item="about"]')?.getAttribute('aria-current')
    ).toBe('page');
    expect(container.querySelector('[data-settings-view="general"]')).toBeNull();
  });
});
