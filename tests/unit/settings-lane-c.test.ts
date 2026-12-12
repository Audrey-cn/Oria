import { describe, expect, it } from 'vitest';
import {
  settingsPageFor,
  settingsTabsFor,
} from '../../src/widgets/settings-shell/model/settings-pages';

describe('settings automation and channels', () => {
  it('gives channels its own page and keeps automation separate', () => {
    expect(settingsPageFor('agent-channels')).toBe('agent-channels');
    expect(
      settingsTabsFor('automations', { capabilityCenter: true, agentChannels: true }).map(
        (tab) => tab.view
      )
    ).toEqual(['automations']);
    expect(
      settingsTabsFor('agent-channels', { agentChannels: true }).map((tab) => tab.view)
    ).toEqual(['agent-channels']);
  });
});
