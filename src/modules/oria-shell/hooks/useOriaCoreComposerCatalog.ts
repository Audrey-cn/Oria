import { useCallback } from 'react';
import { useAppStore } from '../../../stores/useAppStore';

import {
  useDesktopSlashCommandCatalog,
  type ComposerSlashCommandItem,
  type ComposerWorkspaceFileItem,
} from '../../../widgets/composer';

/**
 * Oria Core composer reference data (read-only, pre-send editing).
 *
 * Slash commands come from the gateway's own `commands.catalog` RPC through
 * the hermes-runtime bridge; workspace files resolve against the active
 * session's native cwd behind an owner-checked service method. Neither needs
 * the REST sidecar — both are pre-send reads on data the session already
 * owns.
 */
export interface OriaCoreComposerCatalog {
  slashCommands: ComposerSlashCommandItem[];
  listWorkspaceFiles: (sessionId: string, prefix: string) => Promise<ComposerWorkspaceFileItem[]>;
}

export function useOriaCoreComposerCatalog(): OriaCoreComposerCatalog {
  const language = useAppStore((s) => s.settings.language);
  const slashCommands = useDesktopSlashCommandCatalog(language === 'zh' ? 'zh' : 'en');

  const listWorkspaceFiles = useCallback(
    async (sessionId: string, prefix: string): Promise<ComposerWorkspaceFileItem[]> => {
      const rows = await window.electronAPI.oriaCore.listWorkspaceFiles({ sessionId, prefix });
      return rows.map((row) => ({ relativePath: row.relativePath, isDirectory: row.isDirectory }));
    },
    []
  );

  return { slashCommands, listWorkspaceFiles };
}
