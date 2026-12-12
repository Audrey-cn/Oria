import { describe, expect, it } from 'vitest';
import { buildSettingsCatalog } from '../../src/widgets/settings-shell/model/catalog';
import {
  settingsPageFor,
  settingsTabsFor,
} from '../../src/widgets/settings-shell/model/settings-pages';

const labels = {
  groups: {
    personal: 'General',
    integrations: 'Intelligence',
    coding: 'Safety',
    archived: 'Workspace',
  },
  views: new Proxy({} as Record<string, string>, { get: (_, key) => String(key) }) as never,
};
const availability = {
  general: true,
  archivedChats: true,
  models: true,
  enginesRouting: true,
  usage: true,
  capabilityCenter: true,
  agentChannels: true,
  pocketServer: true,
  permissions: true,
  memoryContext: true,
  projectsWorkspaces: true,
  git: true,
  worktrees: true,
  environments: true,
  terminalExecution: true,
  ssh: true,
  voice: true,
  browser: true,
  computerUse: true,
  developerMode: true,
};

describe('settings consolidation', () => {
  it('groups all settings under the requested semantic destinations', () => {
    const groups = buildSettingsCatalog({ labels, availability });
    expect(groups.map((group) => group.items.map((item) => item.id))).toEqual([
      ['general', 'archived-chats'],
      ['models', 'agent-channels', 'skills-plugins'],
      ['permissions', 'memory-context'],
      ['projects-workspaces', 'voice', 'about'],
    ]);
  });
  it.each([
    ['appearance', 'general'],
    ['engines', 'models'],
    ['routing', 'models'],
    ['mcp', 'agent-channels'],
    ['pocket-server', 'agent-channels'],
    ['automations', 'skills-plugins'],
    ['browser', 'voice'],
    ['ssh', 'projects-workspaces'],
  ] as const)('keeps %s reachable in %s', (view, page) => {
    expect(settingsPageFor(view)).toBe(page);
    expect(settingsTabsFor(page, availability).map((tab) => tab.view)).toContain(view);
  });
  it('exposes Pocket Server in only one page', () => {
    expect(
      settingsTabsFor('projects-workspaces', availability).map((tab) => tab.view)
    ).not.toContain('pocket-server');
  });
});
