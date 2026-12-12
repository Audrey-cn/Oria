import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const pluginSource = (fileName: string) =>
  readFileSync(`src/widgets/codex-shell/ui/plugins/${fileName}`, 'utf8');

describe('plugin and skill Escape stack contract', () => {
  it('registers plugin dialogs with the shared dialog layer', () => {
    for (const fileName of [
      'PluginInstallDialog.tsx',
      'AddMarketplaceDialog.tsx',
      'MarketplaceRemoveDialog.tsx',
      'PluginUninstallDialog.tsx',
      'SkillDetail.tsx',
    ]) {
      const source = pluginSource(fileName);

      expect(source).toContain('useEscapeDismissLayer');
      expect(source).toContain('priority: 300');
      expect(source).not.toContain("document.addEventListener('keydown'");
    }
  });

  it('keeps menus above dialogs and page back navigation below them', () => {
    for (const fileName of ['plugin-layout.tsx', 'skills/SkillsMoreMenu.tsx']) {
      const source = pluginSource(fileName);

      expect(source).toContain('useEscapeDismissLayer');
      expect(source).toContain('priority: 400');
      expect(source).not.toContain("document.addEventListener('keydown'");
    }

    for (const fileName of ['PluginDetailPage.tsx', 'PluginManageItemDetailPage.tsx']) {
      const source = pluginSource(fileName);

      expect(source).toContain('useEscapeDismissLayer');
      expect(source).toContain('priority: 100');
      expect(source).not.toContain("document.addEventListener('keydown'");
    }
  });
});
