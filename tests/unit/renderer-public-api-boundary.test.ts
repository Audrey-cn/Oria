import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const repoRoot = resolve(__dirname, '../..');

function source(relativePath: string): string {
  return readFileSync(join(repoRoot, relativePath), 'utf8');
}

describe('renderer public API ownership', () => {
  it('keeps ChatShell consumers on the Codex shell public entry', () => {
    const consumers = [
      'src/modules/chat-shell/components/ChatShell.tsx',
      'src/modules/chat-shell/components/ChatShell.utils.ts',
      'src/modules/chat-shell/components/ChatShellHeaderLayer.tsx',
      'src/modules/chat-shell/components/ChatShellSidebarPane.tsx',
      'src/modules/chat-shell/components/ChatShellStates.tsx',
      'src/modules/chat-shell/components/workspaceNavigation.ts',
      'src/modules/chat-shell/hooks/useShellLayoutController.ts',
      'src/modules/chat-shell/hooks/useUiPanelState.ts',
      'src/modules/chat-shell/hooks/useWorkspaceController.ts',
    ];

    for (const consumer of consumers) {
      expect(source(consumer), consumer).not.toMatch(/widgets\/codex-shell\/(?:model|ui)\//);
    }
  });

  it('keeps automation and composer off ChatShell private selector modules', () => {
    expect(source('src/features/automation-management/ui/CompactToolbarControls.tsx')).not.toMatch(
      /modules\/chat-shell\/components\/(?:modelSelectorModel|ModelStrategyControls)/
    );
    expect(source('src/widgets/composer/ui/InputToolbar.tsx')).not.toContain(
      'modules/chat-shell/components/ModelSelector'
    );
  });

  it('exposes conversation export through its feature entry', () => {
    const entryPath = join(repoRoot, 'src/features/conversation-export/index.ts');

    expect(existsSync(entryPath)).toBe(true);
    expect(source('src/modules/chat-shell/hooks/useThreadActions.ts')).not.toContain(
      'features/conversation-export/renderConversationMarkdown'
    );
  });
});
