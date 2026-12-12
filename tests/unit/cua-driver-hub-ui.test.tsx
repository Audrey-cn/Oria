import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { BuiltinPluginInfo } from '../../src/features/plugin-management';
import { PluginDiscoverPage } from '../../src/widgets/codex-shell/ui/plugins/PluginDiscoverPage';
import type { CodexPluginCardView } from '../../src/widgets/codex-shell/ui/plugins/plugin-page-types';
import * as pluginCardPresenters from '../../src/widgets/codex-shell/ui/plugins/presenters/plugin-card-presenters';

const CUA_DESCRIPTION =
  'Third-party Computer Use runtime with a tool catalog discovered at connection time.';

function cuaPlugin(
  runtimeHealth: NonNullable<BuiltinPluginInfo['runtimeHealth']>,
  enabled = true
): BuiltinPluginInfo {
  return {
    id: 'cua-driver',
    name: 'CUA Driver',
    description: 'Legacy third-party Computer Use integration with 38+ tools.',
    kind: 'external-mcp',
    enabled,
    status: 'available',
    installed: true,
    installable: true,
    canUninstall: true,
    installationSource: 'verified-release',
    version: '0.12.6',
    approvedVersion: '0.12.6',
    releaseChannel: 'prerelease',
    repository: 'https://github.com/trycua/cua',
    canUpdate: false,
    runtimeHealth,
  };
}

function cuaCard(
  runtimeHealth: NonNullable<BuiltinPluginInfo['runtimeHealth']>,
  enabled = true
): CodexPluginCardView {
  return pluginCardPresenters.buildBuiltinPluginCard(cuaPlugin(runtimeHealth, enabled), {
    builtinDescCuaDriver: CUA_DESCRIPTION,
  });
}

function renderCards(cards: CodexPluginCardView[], language = 'en'): string {
  return renderToStaticMarkup(
    <PluginDiscoverPage
      query=""
      cards={cards}
      error=""
      installingPluginId={null}
      onQueryChange={vi.fn()}
      onOpenSkills={vi.fn()}
      onOpenMcp={vi.fn()}
      onOpenAutomations={vi.fn()}
      onCreatePlugin={vi.fn()}
      onAddLocalPlugin={vi.fn()}
      onInstallLocalPluginPath={vi.fn()}
      onTryInChat={vi.fn()}
      onPluginAction={vi.fn()}
      onSelectCard={vi.fn()}
      onInstall={vi.fn()}
      onClose={vi.fn()}
      browseCategoryId="all"
      onBrowseCategoryChange={vi.fn()}
      language={language}
    />
  );
}

describe('CUA Driver in the real Plugins hub', () => {
  it('preserves runtime health and uses the current CUA description mapping', () => {
    const health: NonNullable<BuiltinPluginInfo['runtimeHealth']> = {
      status: 'ready',
      toolCount: 49,
      accessibility: true,
      screenRecording: true,
    };

    const card = cuaCard(health) as CodexPluginCardView & {
      runtimeHealth?: BuiltinPluginInfo['runtimeHealth'];
    };

    expect(card.runtimeHealth).toEqual(health);
    expect(card.description).toBe(CUA_DESCRIPTION);
    expect(card.description).not.toContain('38+');
    expect(card.category).toBe('MCP Tool');
    expect(card).toMatchObject({
      approvedVersion: '0.12.6',
      releaseChannel: 'prerelease',
    });
  });

  it.each([
    {
      language: 'en',
      approvedLabel: 'Oria approved pre-release v0.12.6',
      updateLabel: 'Update to approved version',
    },
    {
      language: 'zh-CN',
      approvedLabel: 'Oria 已审核预发布版 v0.12.6',
      updateLabel: '更新至审核版本',
    },
  ])(
    'renders approved pre-release provenance and an explicit update target in $language',
    ({ language, approvedLabel, updateLabel }) => {
      const health: NonNullable<BuiltinPluginInfo['runtimeHealth']> = {
        status: 'available',
        toolCount: 0,
      };
      const updateCard = pluginCardPresenters.buildBuiltinPluginCard({
        ...cuaPlugin(health),
        version: '0.12.5',
        updateAvailable: true,
        canUpdate: true,
      });
      const repairCard = pluginCardPresenters.buildBuiltinPluginCard({
        ...cuaPlugin(health),
        canRepair: true,
      });
      const notInstalledCard = pluginCardPresenters.buildBuiltinPluginCard({
        ...cuaPlugin({ status: 'missing', toolCount: 0 }, false),
        status: 'not-installed',
        installed: false,
        canUninstall: false,
        version: undefined,
      });

      for (const card of [updateCard, repairCard, notInstalledCard]) {
        const html = renderCards([card], language);
        expect(html).toContain(approvedLabel);
        expect(html).not.toMatch(/>[^<]*(?:latest|stable)[^<]*</i);
      }

      expect(renderCards([updateCard], language)).toContain(updateLabel);
    }
  );

  it('renders the discovered tool count and both granted desktop permissions', () => {
    const html = renderCards([
      cuaCard({
        status: 'ready',
        toolCount: 49,
        accessibility: true,
        screenRecording: true,
      }),
    ]);

    expect(html).toContain('data-codex-runtime-health="ready"');
    expect(html).toContain('data-codex-catalog-state="ready"');
    expect(html).toContain('Ready · 49 tools');
    expect(html).toContain('Accessibility ready');
    expect(html).toContain('Screen Recording ready');
  });

  it.each([
    {
      name: 'disabled',
      health: { status: 'missing', toolCount: 0 } as const,
      enabled: false,
      state: 'disabled',
      en: 'Disabled',
      zh: '已停用',
    },
    {
      name: 'connecting',
      health: { status: 'connecting', toolCount: 0 } as const,
      enabled: true,
      state: 'connecting',
      en: 'Connecting',
      zh: '连接中',
    },
    {
      name: 'connected',
      health: { status: 'degraded', toolCount: 12 } as const,
      enabled: true,
      state: 'connected',
      en: 'Connected · 12 tools',
      zh: '已连接 · 12 个工具',
    },
    {
      name: 'ready',
      health: { status: 'ready', toolCount: 49 } as const,
      enabled: true,
      state: 'ready',
      en: 'Ready · 49 tools',
      zh: '已就绪 · 49 个工具',
    },
    {
      name: 'permission required',
      health: { status: 'degraded', toolCount: 49, permissionStatus: 'required' } as const,
      enabled: true,
      state: 'needs-setup',
      en: 'Needs setup',
      zh: '需要设置',
    },
    {
      name: 'offline',
      health: { status: 'error', toolCount: 49 } as const,
      enabled: true,
      state: 'offline',
      en: 'Offline',
      zh: '离线',
    },
    {
      name: 'missing runtime',
      health: { status: 'missing', toolCount: 0 } as const,
      enabled: true,
      state: 'offline',
      en: 'Offline',
      zh: '离线',
    },
  ])('projects $name runtime evidence into one bilingual catalog state', (entry) => {
    const card = cuaCard(entry.health, entry.enabled);
    expect(card.catalogState).toBe(entry.state);

    for (const [language, label] of [
      ['en', entry.en],
      ['zh-CN', entry.zh],
    ] as const) {
      const html = renderCards([card], language);
      expect(html).toContain(`data-codex-catalog-state="${entry.state}"`);
      expect(html).toContain(label);
    }

    if (entry.state !== 'connected' && entry.state !== 'ready') {
      expect(renderCards([card])).not.toContain('49 tools');
    }
  });

  it('renders permission degradation and its recovery-relevant message', () => {
    const html = renderCards([
      cuaCard({
        status: 'degraded',
        toolCount: 49,
        accessibility: false,
        screenRecording: true,
        message: 'CUA Driver needs Accessibility and Screen Recording permissions.',
      }),
    ]);

    expect(html).toContain('data-codex-runtime-health="degraded"');
    expect(html).toContain('Needs setup');
    expect(html).toContain('Accessibility required');
    expect(html).toContain('Screen Recording ready');
    expect(html).toContain('CUA Driver needs Accessibility and Screen Recording permissions.');
    expect(html).toContain('data-codex-plugin-grant-permissions="builtin:cua-driver"');
    expect(html).toContain('Grant permissions');
  });

  it('does not offer a permission grant when CUA Driver permissions are already ready', () => {
    const html = renderCards([
      cuaCard({
        status: 'ready',
        toolCount: 49,
        accessibility: true,
        screenRecording: true,
      }),
    ]);

    expect(html).not.toContain('data-codex-plugin-grant-permissions');
  });

  it('renders repair and managed-install actions separately from Update', () => {
    const health: NonNullable<BuiltinPluginInfo['runtimeHealth']> = {
      status: 'ready',
      toolCount: 49,
    };
    const repairCard = pluginCardPresenters.buildBuiltinPluginCard({
      ...cuaPlugin(health),
      canRepair: true,
      canInstallManaged: false,
      updateAvailable: false,
    });
    const managedInstallCard = pluginCardPresenters.buildBuiltinPluginCard({
      ...cuaPlugin(health, false),
      installationSource: 'system',
      canUninstall: false,
      canRepair: false,
      canInstallManaged: true,
      updateAvailable: false,
    });

    const repairHtml = renderCards([repairCard]);
    expect(repairHtml).toContain('data-codex-plugin-repair="builtin:cua-driver"');
    expect(repairHtml).not.toContain('data-codex-plugin-update');
    const managedInstallHtml = renderCards([managedInstallCard]);
    expect(managedInstallHtml).toContain('data-codex-plugin-install-managed="builtin:cua-driver"');
    expect(managedInstallHtml).not.toContain('data-codex-plugin-update');
    expect(managedInstallHtml).not.toContain('data-codex-plugin-uninstall');
  });

  it('shows an external CUA connection with an explicit integration repair action', () => {
    const card = pluginCardPresenters.buildBuiltinPluginCard({
      ...cuaPlugin({ status: 'external', toolCount: 49 }),
      canRepairIntegration: true,
      updatePolicy: 'application',
    });
    const html = renderCards([card], 'zh-CN');

    expect(card.catalogState).toBe('external');
    expect(html).toContain('已连接（外部配置）');
    expect(html).toContain('data-codex-plugin-repair-integration="builtin:cua-driver"');
    expect(html).toContain('修复集成');
    expect(html).toContain('随 Oria 更新');
    expect(html).not.toContain('data-codex-plugin-update');
  });

  it('explains that Superpowers updates with New CC and has no independent updater', () => {
    const card = pluginCardPresenters.buildBuiltinPluginCard({
      id: 'superpowers',
      name: 'Superpowers',
      description: 'Bundled skills package.',
      kind: 'skills-package',
      enabled: true,
      status: 'available',
      installed: true,
      installable: true,
      canUninstall: true,
      installationSource: 'bundled',
      version: '6.2.0',
      canUpdate: false,
      updatePolicy: 'application',
    });
    const html = renderCards([card], 'zh-CN');

    expect(html).toContain('随 Oria 更新');
    expect(html).not.toContain('data-codex-plugin-update');
  });

  it('keeps a disabled system-owned CUA installation non-uninstallable and truthful', () => {
    const card = pluginCardPresenters.buildBuiltinPluginCard({
      ...cuaPlugin({ status: 'missing', toolCount: 0 }, false),
      installationSource: 'system',
      canUninstall: false,
    });
    const html = renderCards([card]);

    expect(card.catalogState).toBe('disabled');
    expect(html).toContain('data-codex-catalog-state="disabled"');
    expect(html).toContain('Disabled');
    expect(html).not.toContain('Offline');
    expect(html).not.toContain('data-codex-plugin-uninstall');
  });

  it('offers a diagnostic recovery action when macOS permission status is unknown', () => {
    const html = renderCards([
      cuaCard({
        status: 'error',
        toolCount: 0,
        permissionStatus: 'unknown',
        message: 'MCP handshake failed.',
      }),
    ]);

    expect(html).toContain('data-codex-plugin-diagnose-permissions="builtin:cua-driver"');
    expect(html).toContain('data-codex-catalog-state="needs-setup"');
    expect(html).toContain('Diagnose permissions');
  });

  it('renders a connection error instead of reporting the plugin as enabled', () => {
    const html = renderCards([
      cuaCard({
        status: 'error',
        toolCount: 0,
        message: 'MCP handshake failed.',
      }),
    ]);

    expect(html).toContain('data-codex-runtime-health="error"');
    expect(html).toContain('Offline');
    expect(html).toContain('MCP handshake failed.');
  });

  it.each([
    { enabled: true, expected: 'Disable' as const },
    { enabled: false, expected: 'Enable' as const },
  ])(
    'resolves the installed-card action to $expected when enabled=$enabled',
    ({ enabled, expected }) => {
      const resolveToggleAction = (
        pluginCardPresenters as unknown as {
          resolvePluginToggleAction?: (
            card: Pick<CodexPluginCardView, 'enabled'>
          ) => 'Enable' | 'Disable';
        }
      ).resolvePluginToggleAction;

      expect(resolveToggleAction).toBeTypeOf('function');
      expect(resolveToggleAction?.({ enabled })).toBe(expected);

      const html = renderCards([
        cuaCard(
          {
            status: enabled ? 'ready' : 'available',
            toolCount: enabled ? 49 : 0,
          },
          enabled
        ),
      ]);
      expect(html).toContain(`data-codex-plugin-toggle-action="${expected}"`);
    }
  );
});
