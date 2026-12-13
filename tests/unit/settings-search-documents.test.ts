import { describe, expect, it } from 'vitest';
import { i18n } from '../../src/widgets/settings-shell/model/i18n';
import {
  buildSettingsRowDocuments,
  buildSettingsSearchIndex,
  buildSettingsSubsectionDocuments,
  searchSettingsDocuments,
} from '../../src/widgets/settings-shell/model/search-documents';
import type { SettingsNavGroup } from '../../src/widgets/settings-shell/model/types';

function makeCatalog(overrides: Partial<SettingsNavGroup[]> = {}): SettingsNavGroup[] {
  const item = (id: string, label: string, keywords: string[] = []) => ({
    id,
    label,
    description: label,
    keywords,
    destination: { kind: 'internal' as const, view: id as never },
  });
  return (
    overrides.catalog ?? [
      {
        id: 'personal',
        label: 'Personal',
        items: [item('general', '常规', ['preferences']), item('appearance', '外观', ['theme'])],
      },
      { id: 'integrations', label: '集成', items: [item('mcp', 'MCP 服务器', ['mcp', 'server'])] },
    ]
  );
}

describe('Codex-aligned settings search documents', () => {
  it.each(['灵感模型', '夜间灵感', '深度研报', 'Dream model'])(
    'routes %s to memory settings',
    (query) => {
      const destination = { kind: 'internal', view: 'memory-context' } as const;
      const index = buildSettingsSearchIndex([
        {
          id: 'personal',
          label: 'Personal',
          items: [
            {
              id: 'memory-context',
              label: '记忆与上下文',
              description: '',
              keywords: [],
              destination,
            },
          ],
        },
      ]);
      expect(searchSettingsDocuments(index, query)[0]?.destination).toEqual(destination);
    }
  );

  it.each(['晨间简报', '每日早报', 'morning briefing'])('routes %s to Automations', (query) => {
    const destination = { kind: 'internal', view: 'automations' } as const;
    const index = buildSettingsSearchIndex([
      {
        id: 'personal',
        label: 'Personal',
        items: [{ id: 'automations', label: '自动化', description: '', keywords: [], destination }],
      },
    ]);
    expect(searchSettingsDocuments(index, query)[0]?.destination).toEqual(destination);
  });

  it.each(['本机连接', '搜索服务', 'Claude Code', 'Antigravity', 'Codex', 'X Search'])(
    'routes %s to the connector storefront',
    (query) => {
      const index = buildSettingsSearchIndex(makeCatalog());
      expect(searchSettingsDocuments(index, query)[0]?.destination).toEqual({
        kind: 'internal',
        view: 'mcp',
      });
    }
  );

  it('returns no matches for empty or whitespace queries', () => {
    const index = buildSettingsSearchIndex(makeCatalog());
    expect(searchSettingsDocuments(index, '')).toEqual([]);
    expect(searchSettingsDocuments(index, '   ')).toEqual([]);
  });

  it('requires every whitespace-separated term to match (multi-term AND)', () => {
    const index = buildSettingsSearchIndex(makeCatalog());
    expect(searchSettingsDocuments(index, 'MCP 服务器').map((m) => m.label)).toEqual([
      'MCP 服务器',
    ]);
    expect(searchSettingsDocuments(index, 'MCP 不存在')).toEqual([]);
  });

  it('ranks label hits above content hits and breaks ties by catalog order', () => {
    const index = buildSettingsSearchIndex(makeCatalog());
    // 「主题」同时是 general 与 appearance 的补充检索词：两者都命中，目录序稳定排序。
    const matches = searchSettingsDocuments(index, '主题').map((m) => m.label);
    expect(matches).toContain('外观');
    expect(matches).toContain('常规');
    // 「缩放」仅外观的补充检索词命中。
    expect(searchSettingsDocuments(index, '缩放').map((m) => m.label)).toEqual(['外观']);
    // 「服务器」同时命中 mcp label 与 keywords：label 短路命中优先级 0。
    expect(searchSettingsDocuments(index, '服务器')[0]?.label).toBe('MCP 服务器');
  });

  it('surfaces view terms (zh aliases) so 主题 finds the appearance page', () => {
    const zh = i18n.zh;
    const catalog: SettingsNavGroup[] = [
      {
        id: 'personal',
        label: zh.settingsGroupPersonal,
        items: [
          {
            id: 'appearance',
            label: zh.appearance,
            description: zh.appearance,
            keywords: ['theme'],
            destination: { kind: 'internal', view: 'appearance' },
          },
        ],
      },
    ];
    const index = buildSettingsSearchIndex(catalog);
    expect(searchSettingsDocuments(index, '主题')[0]?.panelLabel).toBe('外观');
    expect(searchSettingsDocuments(index, '缩放')[0]?.panelLabel).toBe('外观');
  });
});

describe('row-level search documents (B2b)', () => {
  it('matches a localized row and carries its panel label and rowId', () => {
    const catalog: SettingsNavGroup[] = [
      {
        id: 'personal',
        label: i18n.zh.settingsGroupPersonal,
        items: [
          {
            id: 'general',
            label: i18n.zh.general,
            description: i18n.zh.general,
            keywords: [],
            destination: { kind: 'internal', view: 'general' },
          },
        ],
      },
    ];
    const index = buildSettingsSearchIndex(catalog, buildSettingsRowDocuments('zh'));
    const matches = searchSettingsDocuments(index, '语言');
    const languageMatch = matches.find((match) => match.rowId === 'appearance.language');
    expect(languageMatch).toBeTruthy();
    expect(languageMatch?.label).toBe('语言');
    expect(languageMatch?.panelLabel).toBe('外观');
  });

  it('finds rows by zh alias terms like 缩放 with the appearance panel label', () => {
    const index = buildSettingsSearchIndex([], buildSettingsRowDocuments('zh'));
    const matches = searchSettingsDocuments(index, '缩放');
    expect(matches[0]?.rowId).toBe('appearance.ui-scale');
    expect(matches[0]?.panelLabel).toBe('外观');
    expect(matches[0]?.destination).toEqual({ kind: 'internal', view: 'appearance' });
  });

  it('keeps English queries working against row labels', () => {
    const index = buildSettingsSearchIndex([], buildSettingsRowDocuments('en'));
    const matches = searchSettingsDocuments(index, 'translucency');
    expect(matches[0]?.rowId).toBe('appearance.translucency');
  });
});

describe('Models & Providers settings terminology and aliases', () => {
  it.each(['zh', 'en'] as const)('uses a provider-focused navigation label in %s', (language) => {
    const labels = i18n[language];
    expect(labels.modelsAgents).toBe(language === 'zh' ? '模型与 Bot' : 'Models & Bots');
    expect(labels.models).toBe(language === 'zh' ? '模型' : 'Models');
    expect(labels.agents).toBe(language === 'zh' ? 'Bot' : 'Bots');
    expect(labels['oriaCoreModel.profile']).toBe('Bot');
    expect(labels['oriaCoreModel.profileDefault']).toContain('Bot');
    expect(labels['oriaCoreModel.copyProfile']).toContain('Bot');
    // Account profiles and the SSH authentication agent are separate concepts.
    expect(labels.profile).toBe(language === 'zh' ? '个人资料' : 'Profile');
    expect(labels.sshAuthAgent.toLowerCase()).toBe('ssh agent');
  });

  it.each(['Bot', 'Bots', 'Bot Management', 'Bot 管理'])(
    'routes %s to the Bot tab control',
    (query) => {
      const catalog: SettingsNavGroup[] = [
        {
          id: 'personal',
          label: 'Personal',
          items: [
            {
              id: 'models',
              label: i18n.en.modelsAgents,
              description: i18n.en.modelsScopeHint,
              keywords: [],
              destination: { kind: 'internal', view: 'models' },
            },
          ],
        },
      ];
      const index = buildSettingsSearchIndex(
        catalog,
        buildSettingsSubsectionDocuments('en', { agents: true })
      );
      const match = searchSettingsDocuments(index, query).find(
        (result) => result.rowId === 'models.bots'
      );
      expect(match?.destination).toEqual({ kind: 'internal', view: 'models' });
      expect(match?.label).toBe('Bot Management');
    }
  );

  it.each(['备用模型', 'Fallback'])('routes %s to model settings', (query) => {
    const index = buildSettingsSearchIndex([
      {
        id: 'personal',
        label: 'Personal',
        items: [
          {
            id: 'models',
            label: i18n.zh.modelsAgents,
            description: i18n.zh.modelsScopeHint,
            keywords: [],
            destination: { kind: 'internal', view: 'models' },
          },
        ],
      },
    ]);
    expect(searchSettingsDocuments(index, query)[0]?.destination).toEqual({
      kind: 'internal',
      view: 'models',
    });
  });

  it.each([
    ['重启网关', 'subsection.terminal-execution'],
    ['restart gateway', 'subsection.terminal-execution'],
    ['凭据', 'subsection.environments'],
  ])('routes %s to its development subsection', (query, rowId) => {
    const index = buildSettingsSearchIndex(
      [],
      buildSettingsSubsectionDocuments('zh', {
        environments: true,
        terminalExecution: true,
      })
    );
    expect(searchSettingsDocuments(index, query)[0]).toMatchObject({
      destination: { kind: 'internal', view: 'projects-workspaces' },
      rowId,
    });
  });

  it('does not advertise Bot management without its renderer binding', () => {
    const documents = buildSettingsSubsectionDocuments('en', { models: true });
    expect(documents.some((document) => document.rowId === 'models.bots')).toBe(false);
  });
});
