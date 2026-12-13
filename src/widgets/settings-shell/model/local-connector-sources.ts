import {
  LOCAL_CONNECTOR_SOURCES,
  type LocalConnectorSourceId,
} from '../../../../electron/shared/local-connectors';

export const localConnectorLabels: Record<LocalConnectorSourceId, string> = {
  codex: 'Codex',
  'claude-code': 'Claude Code',
  'claude-desktop': 'Claude Desktop',
  antigravity: 'Antigravity',
  cursor: 'Cursor',
  hermes: 'Hermes',
};

// Only source IDs are preferences. Discovery results and host status are ephemeral.
export function localSourceSelectionKey(profile: string | null) {
  return 'oria:connector-sources:v1:' + (profile || 'default');
}

export function readLocalSourceSelection(key: string): readonly LocalConnectorSourceId[] {
  try {
    const stored = window.localStorage.getItem(key);
    if (stored === null) return LOCAL_CONNECTOR_SOURCES;
    const ids: unknown = JSON.parse(stored);
    if (Array.isArray(ids)) return LOCAL_CONNECTOR_SOURCES.filter((id) => ids.includes(id));
  } catch {
    // An unreadable preference must not silently reselect every application.
  }
  return [];
}
