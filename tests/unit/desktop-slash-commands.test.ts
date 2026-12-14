import { describe, expect, it } from 'vitest';
import {
  curateDesktopSlashCommands,
  DESKTOP_FEATURED_SLASH_COMMANDS,
} from '../../src/shared/lib/desktopSlashCommands';
import type { ComposerSlashCommandItem } from '../../src/widgets/composer/model/composerReferences';

function command(name: string, description = '', category = 'Session'): ComposerSlashCommandItem {
  return { command: name, description, category, kind: 'command' };
}

const featured = ['/plan', '/review', '/compress', '/diff', '/goal', '/memory', '/init', '/skills'];

describe('desktop slash commands', () => {
  it('filters CLI, TUI, and messaging entries without hiding desktop commands and extensions', () => {
    const hidden = [
      '/redraw',
      '/prompt',
      '/topic',
      '/statusbar',
      '/battery',
      '/indicator',
      '/pet',
      '/hatch',
      '/wake',
      '/start',
      '/sethome',
      '/egress',
      '/codex-runtime',
      '/footer',
      '/timestamps',
      '/skin',
      '/update',
      '/subscription',
      '/upgrade',
      '/login',
      '/topup',
      '/debug',
      '/platforms',
      '/platform',
      '/gateway',
    ];
    const plugin = command('/daily', 'Summarize today', 'Plugin commands');
    expect(
      curateDesktopSlashCommands(
        [...hidden.map((name) => command(name)), command('/new'), plugin],
        'en'
      )
    ).toEqual([command('/new'), plugin]);
  });

  it('promotes available featured commands in order and preserves the remaining catalog order', () => {
    expect(DESKTOP_FEATURED_SLASH_COMMANDS.map((item) => item.command)).toEqual(featured);
    const catalog = [
      command('/new'),
      ...[...featured].reverse().map((name) => command(name)),
      command('/help'),
    ];
    expect(curateDesktopSlashCommands(catalog, 'en').map((item) => item.command)).toEqual([
      ...featured,
      '/new',
      '/help',
    ]);
    expect(catalog[0].command).toBe('/new');
  });

  it('localizes featured descriptions, common descriptions, and all named categories', () => {
    const plugin = command('/daily', 'Summarize today', 'Plugin commands');
    const catalog = [
      command('/plan'),
      command('/new', 'Start a new session'),
      command('/voice', 'Toggle voice mode', 'Configuration'),
      command('/tools', '', 'Tools & Skills'),
      command('/help', '', 'Info'),
      command('/shortcut', '', 'User commands'),
      plugin,
      { ...command('/skill', 'Custom skill description', 'Skill'), kind: 'skill' as const },
    ];
    const zh = curateDesktopSlashCommands(catalog, 'zh');
    expect(zh.map((item) => item.category)).toEqual([
      '常用',
      '会话',
      '配置',
      '工具与技能',
      '信息',
      '自定义命令',
      '插件命令',
      '技能',
    ]);
    expect(zh[0].description).toBe('先生成实现计划，不直接改动代码');
    expect(zh[1].description).toBe('开始一个新会话');
    expect(zh[6]).toEqual({ ...plugin, category: '插件命令' });
    const en = curateDesktopSlashCommands(catalog, 'en');
    expect(en[0]).toEqual(
      command('/plan', 'Draft an implementation plan before making changes', 'Featured')
    );
    expect(en.slice(1)).toEqual(catalog.slice(1));
  });
});
