import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { SkillsInstalledTab } from '../../src/widgets/codex-shell/ui/plugins/skills/SkillsInstalledTab';
import { SkillsMarketplaceTab } from '../../src/widgets/codex-shell/ui/plugins/skills/SkillsMarketplaceTab';
import { skillsPageCopy } from '../../src/widgets/codex-shell/ui/plugins/skill-card-utils';
import { confirmSkillRemoval } from '../../src/widgets/codex-shell/ui/plugins/useSkillsData';

const copy = skillsPageCopy('zh');

describe('standalone Skill lifecycle UI', () => {
  it('keeps skill identity separate from wrapping status and lifecycle controls', () => {
    const html = renderToStaticMarkup(
      <SkillsInstalledTab
        copy={copy}
        language="zh"
        filteredSkills={[
          {
            id: 'responsive-helper',
            name: 'Responsive Helper With A Long Visible Name',
            description: 'A visible description that must not collapse behind status badges.',
            filePath: '/tmp/newcc/skills/responsive-helper/SKILL.md',
            enabled: true,
            tags: [],
          },
        ]}
        filteredPluginSkills={[]}
        installedRecords={[
          {
            id: 'responsive-helper',
            slug: 'responsive-helper',
            name: 'Responsive Helper With A Long Visible Name',
            version: '1.0.0',
            sourceId: 'local',
            source: 'local',
            scope: 'global',
            path: '/tmp/newcc/skills/responsive-helper',
            installedAt: '2026-07-29T00:00:00.000Z',
            updatedAt: '2026-07-29T00:00:00.000Z',
            fileCount: 1,
            requiresApiKey: false,
            enabled: true,
            sourcePath: '/tmp/source/responsive-helper',
            securityStatus: 'Review required before use',
          },
        ]}
        hasQuery={false}
        onSetEnabled={vi.fn()}
        onUninstall={vi.fn()}
        onUpdate={vi.fn()}
      />
    );

    const primaryRow = html.match(/<div[^>]*data-skill-card-primary="true"[^>]*>/)?.[0];
    const controlsRow = html.match(/<div[^>]*data-skill-card-controls="true"[^>]*>/)?.[0];
    expect(primaryRow).toContain('min-w-0');
    expect(controlsRow).toContain('flex-wrap');
    expect(controlsRow).not.toContain('shrink-0');

    const primaryIndex = html.indexOf('data-skill-card-primary="true"');
    const nameIndex = html.indexOf('Responsive Helper With A Long Visible Name');
    const descriptionIndex = html.indexOf('A visible description');
    const controlsIndex = html.indexOf('data-skill-card-controls="true"');
    const toggleIndex = html.indexOf('data-skill-toggle="responsive-helper"');
    expect(primaryIndex).toBeGreaterThan(-1);
    expect(nameIndex).toBeGreaterThan(primaryIndex);
    expect(descriptionIndex).toBeGreaterThan(nameIndex);
    expect(controlsIndex).toBeGreaterThan(descriptionIndex);
    expect(toggleIndex).toBeGreaterThan(controlsIndex);
  });

  it('offers enable/disable and remove only for independently installed skills', () => {
    const html = renderToStaticMarkup(
      <SkillsInstalledTab
        copy={copy}
        language="zh"
        filteredSkills={[
          {
            id: 'local-helper',
            name: 'Local Helper',
            description: 'Local standalone skill',
            filePath: '/tmp/newcc/skills/local-helper/SKILL.md',
            enabled: true,
            tags: [],
          },
        ]}
        filteredPluginSkills={[
          {
            id: 'plugin-a:skill:plugin-helper',
            pluginId: 'plugin-a',
            name: 'Plugin Helper',
            description: 'Owned by plugin',
            pluginName: 'Plugin A',
            pluginEnabled: true,
            pluginSource: 'bundled',
          },
        ]}
        installedRecords={[
          {
            id: 'local-helper',
            slug: 'local-helper',
            name: 'Local Helper',
            version: '1.0.0',
            sourceId: 'local',
            source: 'local',
            scope: 'global',
            path: '/tmp/newcc/skills/local-helper',
            installedAt: '2026-07-29T00:00:00.000Z',
            updatedAt: '2026-07-29T00:00:00.000Z',
            fileCount: 1,
            requiresApiKey: false,
            enabled: true,
          },
        ]}
        hasQuery={false}
        onSetEnabled={vi.fn()}
        onUninstall={vi.fn()}
        onUpdate={vi.fn()}
      />
    );

    expect(html).toContain('data-skill-toggle="local-helper"');
    expect(html).toContain('data-skill-remove="local-helper"');
    expect(html).not.toContain('data-skill-toggle="plugin-helper"');
    expect(html).not.toContain('data-skill-remove="plugin-helper"');
    expect(html).toContain('由 Plugin A 控制');
  });

  it('offers an explicit update button when SkillHub reports a different version', () => {
    const html = renderToStaticMarkup(
      <SkillsMarketplaceTab
        copy={copy}
        marketplaceSkills={[
          {
            id: 'weather',
            slug: 'weather',
            name: 'Weather',
            description: 'Weather helper',
            category: 'productivity',
            source: 'skillhub',
            author: 'SkillHub',
            version: '2.0.0',
            installedVersion: '1.0.0',
            updateAvailable: true,
            downloads: 1,
            installs: 1,
            stars: 1,
            score: 1,
            requiresApiKey: false,
            installed: true,
          },
        ]}
        installingSlug={null}
        hasQuery={false}
        onInstall={vi.fn()}
        onUpdate={vi.fn()}
      />
    );

    expect(html).toContain('data-skill-update="weather"');
    expect(html).toContain('更新');
    expect(html).toContain('v1.0.0');
    expect(html).toContain('v2.0.0');
  });

  it('requires confirmation before deleting a standalone skill in both languages', () => {
    const confirm = vi.fn(() => false);

    expect(confirmSkillRemoval('weather', skillsPageCopy('en'), confirm)).toBe(false);
    expect(confirm).toHaveBeenCalledWith('Delete skill "weather"?');
    expect(confirmSkillRemoval('weather', skillsPageCopy('zh'), () => true)).toBe(true);
  });

  it('renders standalone lifecycle actions in English without Chinese action labels', () => {
    const html = renderToStaticMarkup(
      <SkillsInstalledTab
        copy={skillsPageCopy('en')}
        language="en"
        filteredSkills={[
          {
            id: 'english-helper',
            name: 'english-helper',
            filePath: '/tmp/skills/english-helper/SKILL.md',
            enabled: false,
            tags: [],
          },
        ]}
        filteredPluginSkills={[]}
        installedRecords={[
          {
            id: 'english-helper',
            slug: 'english-helper',
            name: 'english-helper',
            version: '1.0.0',
            sourceId: 'local',
            source: 'local',
            scope: 'global',
            path: '/tmp/skills/english-helper',
            installedAt: '2026-07-29T00:00:00.000Z',
            updatedAt: '2026-07-29T00:00:00.000Z',
            fileCount: 1,
            requiresApiKey: false,
            enabled: false,
            sourcePath: '/tmp/source/english-helper',
          },
        ]}
        hasQuery={false}
        onSetEnabled={vi.fn()}
        onUninstall={vi.fn()}
        onUpdate={vi.fn()}
      />
    );

    expect(html).toContain('>Enable<');
    expect(html).toContain('>Update<');
    expect(html).toContain('>Delete<');
    expect(html).toContain('>Local<');
    expect(html).toContain('>Global<');
    expect(html).not.toContain('移除');
  });
});
