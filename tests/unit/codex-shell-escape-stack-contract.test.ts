import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const shellOverlayFiles = [
  'src/widgets/codex-shell/ui/SidebarActionMenu.tsx',
  'src/widgets/codex-shell/ui/ChatsSection.tsx',
  'src/widgets/codex-shell/ui/SidebarContent.tsx',
];

describe('codex shell Escape stack contract', () => {
  it.each(shellOverlayFiles)('%s delegates Escape dismissal to the shared stack', (file) => {
    const source = readFileSync(file, 'utf8');

    expect(source).toContain('useEscapeDismissLayer');
    if (file.endsWith('SidebarActionMenu.tsx')) {
      // The outer menu uses the shared stack; the direct Escape branch only
      // collapses an open submenu before focus returns to its trigger.
      expect(source.match(/event\.key === 'Escape'/g)).toHaveLength(1);
      expect(source).toMatch(/else if \(event\.key === 'Escape'\) \{\s*if \(openSubmenuId\) \{/);
    } else {
      expect(source).not.toContain("event.key === 'Escape'");
    }
  });
});
