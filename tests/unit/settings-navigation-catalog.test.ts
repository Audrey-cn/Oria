import { describe, expect, it } from 'vitest';
import {
  buildSettingsCatalog,
  resolveSettingsDestination,
  searchSettingsCatalog,
} from '../../src/widgets/settings-shell/model/catalog';
import { resolveSettingsTarget } from '../../src/widgets/settings-shell/model/navigation';

const labels = {
  groups: {
    personal: 'Personal',
    integrations: 'Integrations',
    coding: 'Coding',
    archived: 'Archived',
  },
  views: Object.fromEntries(
    [
      'appearance',
      'general',
      'notifications',
      'shortcuts',
      'data-privacy',
      'agents',
      'models',
      'engines-routing',
      'permissions',
      'memory-context',
      'skills-plugins',
      'mcp',
      'browser',
      'computer-use',
      'ssh',
      'agent-channels',
      'automations',
      'git',
      'worktrees',
      'voice',
      'usage',
      'artifacts',
      'maintenance',
      'projects-workspaces',
      'environments',
      'terminal-execution',
      'archived-chats',
      'about',
      'diagnostics',
      'logs',
    ].map((id) => [id, id])
  ),
};

describe('consolidated Settings catalog', () => {
  const allAvailable = {
    general: true,
    models: true,
    enginesRouting: true,
    agents: true,
    permissions: true,
    memoryContext: true,
    capabilityCenter: true,
    agentChannels: true,
    dataPrivacy: true,
    usage: true,
    projectsWorkspaces: true,
    environments: true,
    terminalExecution: true,
    git: true,
    worktrees: true,
    browser: true,
    computerUse: true,
    voice: true,
    ssh: true,
    archivedChats: true,
    maintenance: true,
    artifacts: true,
    shortcuts: true,
  };
  it('places archived chats in General and groups related destinations', () => {
    const catalog = buildSettingsCatalog({ labels, availability: allAvailable });
    expect(catalog.flatMap((group) => group.items).map((item) => item.id)).toEqual([
      'general',
      'archived-chats',
      'models',
      'agent-channels',
      'skills-plugins',
      'permissions',
      'memory-context',
      'projects-workspaces',
      'voice',
      'about',
    ]);
  });
  it('keeps available system destinations without exposing a Bot management binding', () => {
    const catalog = buildSettingsCatalog({
      labels,
      availability: {
        agents: true,
        agentChannels: true,
        usage: true,
        computerUse: true,
      },
    });
    expect(catalog.flatMap((group) => group.items).map((item) => item.id)).toEqual([
      'models',
      'agent-channels',
      'voice',
    ]);
  });
  it('keeps archives independent when no memory or data bindings are available', () => {
    const catalog = buildSettingsCatalog({ labels, availability: { archivedChats: true } });
    expect(catalog.flatMap((group) => group.items).map((item) => item.id)).toEqual([
      'archived-chats',
    ]);
  });
  it('omits unavailable destinations', () => {
    expect(buildSettingsCatalog({ labels, availability: {} })).toEqual([]);
  });
  it.each([
    ['agents', 'models'],
    ['sub-agents', 'models'],
    ['appearance', 'appearance'],
    ['interface', 'appearance'],
    ['shortcuts', 'shortcuts'],
    ['artifacts', 'general'],
    ['worktrees', 'git'],
    ['environments', 'projects-workspaces'],
    ['terminal-execution', 'projects-workspaces'],
    ['archived-chats', 'archived-chats'],
    ['maintenance', 'data-privacy'],
    ['computer-use', 'browser'],
    ['mcp', 'mcp'],
    ['voice', 'voice'],
    ['voice-dictation', 'voice'],
    ['browser', 'browser'],
    ['usage', 'usage'],
    ['data-privacy', 'data-privacy'],
    ['hermes-desktop', 'diagnostics'],
    ['logs', 'diagnostics'],
  ] as const)('keeps %s deep links pointed at the appropriate view %s', (legacy, view) => {
    expect(resolveSettingsDestination(legacy)).toEqual({ kind: 'internal', view });
  });
  it.each([
    ['Appearance', 'general'],
    ['外观', 'general'],
    ['MCP', 'agent-channels'],
    ['Telegram', 'agent-channels'],
    ['用量', 'models'],
    ['Archived Chats', 'archived-chats'],
    ['维护', 'memory-context'],
    ['Git', 'projects-workspaces'],
    ['工作树', 'projects-workspaces'],
    ['Voice', 'voice'],
    ['环境变量', 'projects-workspaces'],
    ['SSH', 'projects-workspaces'],
  ])('finds the consolidated parent for %s', (query, view) => {
    const catalog = buildSettingsCatalog({ labels, availability: allAvailable });
    expect(searchSettingsCatalog(catalog, query)[0]?.destination).toEqual({
      kind: 'internal',
      view,
    });
  });
  it.each(['Artifacts', '产物'])('does not advertise retired %s preferences', (query) => {
    expect(
      searchSettingsCatalog(buildSettingsCatalog({ labels, availability: allAvailable }), query)
    ).toEqual([]);
  });
  it.each([
    [undefined, 'general', 'appearance', undefined],
    ['appearance', 'general', 'appearance', 'appearance'],
    ['shortcuts', 'about', 'shortcuts', undefined],
    ['mcp', 'agent-channels', 'mcp', undefined],
    ['git', 'projects-workspaces', 'git', undefined],
    ['projects-workspaces', 'projects-workspaces', 'projects-workspaces', undefined],
    ['usage', 'models', 'usage', undefined],
    ['engines-routing', 'models', 'engines', undefined],
    ['routing', 'models', 'routing', undefined],
    ['archived-chats', 'archived-chats', 'archived-chats', undefined],
    ['data-privacy', 'memory-context', 'data-privacy', undefined],
    ['self-check', 'about', 'self-check', undefined],
  ] as const)(
    'assigns the legacy %s target to its consolidated page',
    (section, topLevel, view, anchor) => {
      expect(resolveSettingsTarget(section)).toEqual({
        topLevel,
        view,
        ...(anchor ? { anchor } : {}),
      });
    }
  );
});
