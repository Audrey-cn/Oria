import { describe, expect, it } from 'vitest';
import { buildSettingsPaletteCommands } from '../../src/widgets/settings-shell';

describe('settings palette commands (Codex settings-command-menu-section-items)', () => {
  it('builds one command per catalog section with the settings category', () => {
    const commands = buildSettingsPaletteCommands('zh', () => {});
    const ids = commands.map((command) => command.id);
    expect(ids).toContain('settings:general');
    expect(ids).toContain('settings:appearance');
    expect(ids).toContain('settings:archived-chats');
    expect(ids).toEqual([
      'settings:appearance',
      'settings:general',
      'settings:models',
      'settings:skills-plugins',
      'settings:automations',
      'settings:permissions',
      'settings:memory-context',
      'settings:projects-workspaces',
      'settings:archived-chats',
    ]);
    expect(commands.every((command) => command.category === '设置')).toBe(true);
    const general = commands.find((command) => command.id === 'settings:general');
    expect(general?.label).toBe('设置 · 常规');
    const appearance = commands.find((command) => command.id === 'settings:appearance');
    expect(appearance?.label).toBe('设置 · 外观');
    expect(appearance?.keywords).toContain('appearance');
    expect(appearance?.keywords).toContain('theme');
    expect(
      commands.find((command) => command.id === 'settings:archived-chats')?.keywords
    ).toContain('archived chats');
  });

  it('routes clicks to the requested view', () => {
    const opened: string[] = [];
    const commands = buildSettingsPaletteCommands('en', (view) => opened.push(view));
    const workspace = commands.find((command) => command.id === 'settings:projects-workspaces');
    expect(workspace?.keywords).toContain('terminal');
    workspace?.handler();
    const archive = commands.find((command) => command.id === 'settings:archived-chats');
    archive?.handler();
    expect(opened).toEqual(['projects-workspaces', 'archived-chats']);
  });
});
