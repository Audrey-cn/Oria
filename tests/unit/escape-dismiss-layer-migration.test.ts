import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const sources = [
  'src/features/permission-settings/ui/RunModeSelector.tsx',
  'src/features/automation-management/model/useAutomationUiState.ts',
  'src/shared/ui/ContextMenu.tsx',
  'src/shared/ui/model-selector/ModelSelector.tsx',
  'src/widgets/codex-shell/ui/CodexHeader.tsx',
  'src/widgets/composer/ui/InputToolbar.tsx',
  'src/widgets/detail-panel/ui/tabs/PreviewTabChrome.tsx',
  'src/widgets/composer/ui/MentionDropdown.tsx',
].map((path) => ({ path, source: readFileSync(path, 'utf8') }));

const topmostOverlayFiles = [
  'src/shared/ui/model-selector/ModelSelector.tsx',
  'src/widgets/codex-shell/ui/CodexHeader.tsx',
  'src/widgets/detail-panel/ui/tabs/PreviewTabChrome.tsx',
];

describe('Escape dismiss layer migration', () => {
  it('routes each migrated overlay through the shared Escape stack', () => {
    for (const { path, source } of sources) {
      expect(source, path).toContain('useEscapeDismissLayer');
    }
  });

  it('does not leave a competing document or window Escape listener behind', () => {
    for (const { path, source } of sources) {
      expect(source, path).not.toMatch(/addEventListener\('keydown'/);
      expect(source, path).not.toMatch(/addEventListener\('key(?:down|up)'/);
      expect(source, path).not.toMatch(/\b(?:event|e)\.key === 'Escape'/);
    }
  });

  it.each(topmostOverlayFiles)('%s outranks the settings and progress layers', (file) => {
    const source = readFileSync(file, 'utf8');

    expect(source).toMatch(/priority:\s*(?:100|10000)/);
  });
});
