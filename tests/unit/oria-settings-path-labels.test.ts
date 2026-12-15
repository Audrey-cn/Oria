import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { i18nEn } from '../../src/widgets/settings-shell/model/i18n.en';
import { i18nZh } from '../../src/widgets/settings-shell/model/i18n.zh';
import { settingsTabsFor } from '../../src/widgets/settings-shell/model/settings-pages';
import type {
  SettingsAvailability,
  SettingsTopLevel,
} from '../../src/widgets/settings-shell/model/types';

/**
 * Single source for "Settings → Page → Tab" wording that the Agent/Bot is told to say. The labels are
 * derived from the real IA (SettingsPanel sidebar map + settings-pages tabs + i18n), so a rename or a
 * stale path in a prompt, skill or self-awareness string fails here instead of misleading users.
 */
const ALL_AVAILABLE = Object.fromEntries(
  [
    'about', 'general', 'models', 'agents', 'usage', 'enginesRouting', 'agentChannels',
    'capabilityCenter', 'pocketServer', 'permissions', 'memoryContext', 'dataPrivacy',
    'maintenance', 'projectsWorkspaces', 'environments', 'terminalExecution', 'git', 'worktrees',
    'ssh', 'voice', 'browser', 'computerUse', 'archivedChats', 'developerMode', 'shortcuts',
  ].map((key) => [key, true])
) as unknown as SettingsAvailability;

const PAGES: readonly SettingsTopLevel[] = [
  'general', 'archived-chats', 'models', 'agent-channels', 'skills-plugins', 'permissions',
  'memory-context', 'projects-workspaces', 'voice', 'about',
];

type Lang = 'en' | 'zh';
const packs = { en: i18nEn, zh: i18nZh } as unknown as Record<Lang, Record<string, string>>;

async function read(file: string) {
  return readFile(path.resolve(file), 'utf8');
}

async function sidebarLabelKeys(): Promise<Record<string, string>> {
  const panel = await read('src/widgets/settings-shell/ui/SettingsPanel.tsx');
  const block = panel.slice(panel.indexOf('views: {'), panel.indexOf('},', panel.indexOf('views: {')));
  const keys: Record<string, string> = {};
  for (const m of block.matchAll(/'?([a-z-]+)'?:\s*t\.(\w+)/g)) keys[m[1]] = m[2];
  return keys;
}

interface PageLabels {
  page: SettingsTopLevel;
  label: string;
  tabs: { view: string; label: string }[];
}

async function labelsFor(lang: Lang): Promise<PageLabels[]> {
  const keys = await sidebarLabelKeys();
  return PAGES.map((page) => {
    const label = packs[lang][keys[page]];
    expect(label, `sidebar label for ${page} (${lang})`).toBeTruthy();
    return {
      page,
      label,
      tabs: settingsTabsFor(page, ALL_AVAILABLE).map((tab) => {
        const text = packs[lang][tab.labelKey];
        expect(text, `tab label ${tab.labelKey} (${lang})`).toBeTruthy();
        return { view: tab.view, label: text };
      }),
    };
  });
}

const longestFirst = <T extends { label: string }>(items: T[]) =>
  [...items].sort((a, b) => b.label.length - a.label.length);

interface Mention {
  lang: Lang;
  text: string;
  page?: PageLabels;
  tab?: string;
  error?: string;
  segment: string;
}

function mentions(source: string, labels: Record<Lang, PageLabels[]>): Mention[] {
  const out: Mention[] = [];
  for (const m of source.matchAll(/(Settings|设置)\s*→\s*/g)) {
    const before = source.slice(Math.max(0, m.index! - 8), m.index!);
    if (/(System |系统)$/.test(before)) continue; // macOS System Settings
    const lang: Lang = m[1] === 'Settings' ? 'en' : 'zh';
    const start = m.index! + m[0].length;
    const rest = source.slice(start);
    const segStart = Math.max(...[...'.。;；\n'].map((c) => source.lastIndexOf(c, m.index!)), 0);
    const segEnds = [...'.。;；\n'].map((c) => rest.indexOf(c)).filter((i) => i >= 0);
    const segment = source.slice(segStart, start + (segEnds.length ? Math.min(...segEnds) : rest.length));
    const text = `${m[0]}${rest.slice(0, 48).split('\n')[0]}`;
    const page = longestFirst(labels[lang]).find((p) => rest.startsWith(p.label));
    if (!page) {
      out.push({ lang, text, error: `unknown top-level label`, segment });
      continue;
    }
    const after = rest.slice(page.label.length);
    const arrow = after.match(/^\s*→\s*/);
    if (!arrow) {
      out.push({ lang, text, page, segment });
      continue;
    }
    const tab = longestFirst(page.tabs).find((t) => after.slice(arrow[0].length).startsWith(t.label));
    out.push(
      tab
        ? { lang, text, page, tab: tab.view, segment }
        : { lang, text, page, error: `unknown tab of ${page.label}`, segment }
    );
  }
  return out;
}

/** Python adjacent string literals ("a" "b") -> one line so sentences are not split across quotes. */
const joinPythonLiterals = (src: string) => src.replace(/"\s*\n\s*f?"/g, '');

const SOURCES = [
  'runtime/oria-engine/agent/prompt_builder.py',
  'runtime/oria-engine/agent/inline_tool_executors.py',
  'electron/shared/oria-self-awareness.ts',
  'resources/oria-core-skills/oria-settings-and-surface/SKILL.md',
  'resources/oria-core-skills/oria-ui-cards/SKILL.md',
  'src/modules/oria-shell/model/automationRecipes.ts',
];

describe('Settings path wording matches the real settings IA', () => {
  it('derives the connector destination from the real tabs', async () => {
    const en = (await labelsFor('en')).find((p) => p.page === 'agent-channels')!;
    const zh = (await labelsFor('zh')).find((p) => p.page === 'agent-channels')!;
    expect(en.label).toBe('Connections & Channels');
    expect(zh.label).toBe('连接与频道');
    // Pocket Server is a tab under Connections & Channels, not a top-level page.
    expect(en.tabs.map((t) => t.view)).toEqual(['agent-channels', 'mcp', 'pocket-server']);
  });

  for (const file of SOURCES) {
    it(`${file}: every "Settings → X → Y" names a real page and tab; connectors live in MCP`, async () => {
      const raw = await read(file);
      const labels = { en: await labelsFor('en'), zh: await labelsFor('zh') };
      const found = mentions(file.endsWith('.py') ? joinPythonLiterals(raw) : raw, labels);
      const bad = found.filter((f) => f.error).map((f) => `${f.error}: ${f.text}`);
      expect(bad, `stale settings paths in ${file}`).toEqual([]);

      const connectorMentions = found.filter((f) =>
        /connector|连接器|authorize or reconnect/i.test(f.segment)
      );
      for (const f of connectorMentions) {
        expect(f.page?.page, `connector path in ${file}: ${f.text}`).toBe('agent-channels');
        if (f.tab) expect(f.tab, `connector tab in ${file}: ${f.text}`).toBe('mcp');
      }
    });
  }

  it('the engine boundary prompt sends connector setup to Connections & Channels → MCP servers', async () => {
    const py = joinPythonLiterals(await read('runtime/oria-engine/agent/prompt_builder.py'));
    expect(py).toContain('Settings → Connections & Channels → MCP servers');
    expect(py).not.toMatch(/Settings → Skills & plugins/);
  });

  it('zh self-awareness never points at a top-level Pocket Server or Message channels page', async () => {
    const text = await read('electron/shared/oria-self-awareness.ts');
    expect(text).not.toMatch(/设置\s*→\s*口袋服务器/);
    expect(text).not.toMatch(/设置\s*→\s*消息频道/);
    expect(text).not.toMatch(/Settings → (Pocket Server|Message channels)/);
  });
});
