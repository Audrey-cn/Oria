import type { SettingsAvailability, SettingsTopLevel, SettingsView } from './types';

/** Sidebar ownership is separate from the retained view IDs used by deep links. */
export function settingsPageFor(view: SettingsView): SettingsTopLevel {
  switch (view) {
    case 'appearance':
    case 'artifacts':
    case 'general':
      return 'general';
    case 'agents':
    case 'usage':
    case 'models':
      return 'models';
    case 'engines-routing':
    case 'engines':
    case 'routing':
      return 'models';
    case 'mcp':
    case 'pocket-server':
    case 'agent-channels':
      return 'agent-channels';
    case 'skills-plugins':
    case 'automations':
      return 'skills-plugins';
    case 'permissions':
      return 'permissions';
    case 'data-privacy':
    case 'maintenance':
    case 'memory-context':
      return 'memory-context';
    case 'browser':
    case 'computer-use':
    case 'voice':
      return 'voice';
    case 'ssh':
    case 'git':
    case 'worktrees':
    case 'environments':
    case 'terminal-execution':
    case 'projects-workspaces':
      return 'projects-workspaces';
    case 'archived-chats':
      return 'archived-chats';
    case 'about':
    case 'shortcuts':
    case 'diagnostics':
      return 'about';
  }
}

export interface SettingsPageTab {
  view: SettingsView;
  labelKey: string;
}

export function settingsTabsFor(
  page: SettingsTopLevel,
  availability: SettingsAvailability
): SettingsPageTab[] {
  const tab = (view: SettingsView, labelKey: string, available: boolean | undefined) =>
    available ? [{ view, labelKey }] : [];
  switch (page) {
    case 'pocket-server':
      return tab('pocket-server', 'pocketServer', availability.pocketServer);
    case 'general':
      return [
        ...tab('general', 'general', availability.general),
        ...tab('appearance', 'appearance', availability.general),
      ];
    case 'appearance':
      return tab('appearance', 'appearance', availability.general);
    case 'models':
      return [
        ...tab('models', 'providersModelsTab', availability.models || availability.agents),
        ...tab('usage', 'usage', availability.usage),
        ...tab('engines', 'enginesTab', availability.enginesRouting),
        ...tab('routing', 'taskRoutingTab', availability.enginesRouting),
      ];
    case 'engines-routing':
      return [
        ...tab('engines', 'enginesTab', availability.enginesRouting),
        ...tab('routing', 'taskRoutingTab', availability.enginesRouting),
      ];
    case 'permissions':
      return tab('permissions', 'permissions', availability.permissions);
    case 'skills-plugins':
      return [
        ...tab('skills-plugins', 'skillsPlugins', availability.capabilityCenter),
        ...tab('automations', 'scheduledTasks', availability.capabilityCenter),
      ];
    case 'automations':
      return tab('automations', 'scheduledTasks', availability.capabilityCenter);
    case 'agent-channels':
      return [
        ...tab('agent-channels', 'agentChannels', availability.agentChannels),
        ...tab('mcp', 'mcpServers', availability.capabilityCenter),
        ...tab('pocket-server', 'pocketServer', availability.pocketServer),
      ];
    case 'memory-context':
      return [
        ...tab('memory-context', 'memoryContext', availability.memoryContext),
        ...tab(
          'data-privacy',
          availability.dataPrivacy ? 'dataPrivacy' : 'maintenance',
          !availability.memoryContext && (availability.dataPrivacy || availability.maintenance)
        ),
      ];
    case 'projects-workspaces':
      return [
        ...tab(
          'projects-workspaces',
          'projectsWorkspaces',
          availability.projectsWorkspaces ||
            availability.environments ||
            availability.terminalExecution
        ),
        ...tab('git', 'git', availability.git || availability.worktrees),
        ...tab('ssh', 'sshConnections', availability.ssh),
      ];
    case 'voice':
      return [
        ...tab('voice', 'voice', availability.voice),
        ...tab('browser', 'browser', availability.browser || availability.computerUse),
      ];
    case 'archived-chats':
      return tab('archived-chats', 'archivedThreadsTitle', availability.archivedChats);
    case 'about':
      return [
        { view: 'about', labelKey: 'version' },
        ...tab('shortcuts', 'shortcuts', availability.shortcuts),
        ...tab('diagnostics', 'diagnostics', availability.developerMode),
      ];
  }
}
