/** Discovery is opt-in. Only known service keys and availability leave the main process. */
export const LOCAL_CONNECTOR_SOURCES = [
  'codex',
  'claude-code',
  'claude-desktop',
  'antigravity',
  'cursor',
  'hermes',
] as const;

export type LocalConnectorSourceId = (typeof LOCAL_CONNECTOR_SOURCES)[number];

export interface LocalSourceItem {
  service: string;
  kind: 'mcp' | 'host';
  disabled: boolean;
}

export interface LocalSourceResult {
  source: LocalConnectorSourceId;
  status: 'ok' | 'missing' | 'invalid';
  items: LocalSourceItem[];
  skipped: number;
}

export interface CodexAppCheck {
  status: 'ok' | 'unavailable' | 'timeout' | 'unsupported';
  apps: { service: string; enabled: boolean; callable: boolean }[];
}

export type ConnectorToolTarget = string | { connectorId: string; profile: string | null };
export type ConnectorOAuthTarget = string | { flowId: string; profile: string };
