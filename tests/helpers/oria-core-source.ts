import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { resolveRepoRoot } from './repo-root';

const repoRoot = resolveRepoRoot(import.meta.url);
const shellPath = 'src/modules/oria-shell/components/OriaCoreChatShell.tsx';
const chatPath = 'src/modules/oria-shell/hooks/useOriaCoreChat.ts';

/** Read the implementation units that compose these formerly single-file contracts. */
export function readOriaCoreSource(relativePath: string): string {
  const files = [relativePath];
  if (relativePath === shellPath) {
    files.push(
      'src/modules/oria-shell/components/renderOriaCoreShellFrame.tsx',
      'src/modules/oria-shell/components/renderOriaCoreConversationSurface.tsx',
      'src/modules/oria-shell/components/renderOriaCoreSettingsOverlay.tsx',
      'src/modules/oria-shell/hooks/useOriaCoreComposerSubmit.ts',
      'src/modules/oria-shell/hooks/useOriaCoreShellActivity.ts',
      'src/modules/oria-shell/hooks/useOriaCoreShellModelSelection.ts',
      'src/modules/oria-shell/hooks/useOriaCoreShellSessions.ts',
      'src/modules/oria-shell/hooks/useOriaCoreShellWorkspace.ts',
      'src/modules/oria-shell/hooks/useOriaCoreWorkspacePanel.ts',
      'src/modules/oria-shell/hooks/useOriaCoreRightPanel.ts',
      'src/modules/oria-shell/hooks/useOriaCoreThreadHeader.tsx'
    );
  }

  const visited = new Set<string>();
  const sources: string[] = [];
  for (const file of files) {
    if (visited.has(file)) continue;
    visited.add(file);
    const source = readFileSync(resolve(repoRoot, file), 'utf8');
    sources.push(source);
    if (relativePath !== chatPath) continue;
    // Follow only the chat hook's extracted domain units, including nested ones.
    for (const match of source.matchAll(
      /from\s+['"](\.\/(?:useOriaCore|oriaCoreChat)[^'"]*)['"]/g
    )) {
      files.push(resolve(dirname(resolve(repoRoot, file)), `${match[1]}.ts`));
    }
  }
  return sources.join('\n');
}
