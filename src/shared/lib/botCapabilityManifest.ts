/**
 * Compact per-Bot capability summary shared by Chief delegation context and the
 * forward/handoff pre-check. Pure functions only: callers own data loading.
 * Only ids and coarse status leave this module - never secrets, accounts, hosts or users.
 */
import { normalizeCapabilityId } from './capabilityLifecycle';

export type BotCapabilityEngine = 'oriaCore' | 'codex-cli' | 'claude-code';

export interface BotCapabilityConnector {
  /** Stable connector or MCP server id. */
  id: string;
  enabled: boolean;
}

export interface BotCapabilityInput {
  slug: string;
  engine: BotCapabilityEngine;
  /** Human model label, e.g. "gpt-5". Omitted when unknown. */
  model?: string;
  connectors?: readonly BotCapabilityConnector[];
  /** Device alias only (terminal.ssh_host alias) - never host, user or port. */
  sshAlias?: string;
  hasWorkspace?: boolean;
}

export const BOT_CAPABILITY_TOTAL_LIMIT = 1500;
const MAX_CONNECTORS_PER_BOT = 6;
const MAX_FIELD = 40;

const ENGINE_LABEL: Record<BotCapabilityEngine, string> = {
  oriaCore: 'Oria Core',
  'codex-cli': 'OpenAI CLI',
  'claude-code': 'Claude Code CLI',
};

function clip(value: string, max: number): string {
  const text = value.replace(/\s+/g, ' ').trim();
  return text.length <= max ? text : `${text.slice(0, Math.max(0, max - 1))}…`;
}

/** One-line summary. `compact` drops model and device detail first. */
export function formatBotCapability(input: BotCapabilityInput, compact = false): string {
  if (input.engine !== 'oriaCore') {
    return `${ENGINE_LABEL[input.engine]} (CLI); no connectors; cannot receive message_agent or forwards; talk to it directly`;
  }
  const parts: string[] = [ENGINE_LABEL.oriaCore];
  if (input.model && !compact) parts.push(`model ${clip(input.model, MAX_FIELD)}`);
  const connectors = (input.connectors ?? []).filter((c) => c.id.trim());
  if (input.connectors === undefined) {
    // Unreadable right now: say nothing rather than claim "none".
  } else if (connectors.length === 0) {
    parts.push('connectors: none');
  } else {
    const shown = connectors
      .slice(0, compact ? 3 : MAX_CONNECTORS_PER_BOT)
      .map((c) => `${clip(c.id, MAX_FIELD)}${c.enabled ? '' : '(off)'}`);
    const rest = connectors.length - shown.length;
    parts.push(`connectors: ${shown.join(',')}${rest > 0 ? `,+${rest}` : ''}`);
  }
  if (input.sshAlias && !compact) parts.push(`terminal on ${clip(input.sshAlias, MAX_FIELD)}`);
  if (input.hasWorkspace !== undefined) {
    parts.push(input.hasWorkspace ? 'workspace: yes' : 'workspace: no');
  }
  return parts.join('; ');
}

/**
 * Summaries keyed by slug, within a total character budget. Degrades in steps:
 * full lines -> compact lines -> uniformly truncated lines. Never throws.
 */
export function buildBotCapabilityManifest(
  inputs: readonly BotCapabilityInput[],
  limit = BOT_CAPABILITY_TOTAL_LIMIT
): Record<string, string> {
  const unique = inputs.filter(
    (input, index) => input.slug && inputs.findIndex((o) => o.slug === input.slug) === index
  );
  const size = (lines: string[]) => lines.reduce((sum, line) => sum + line.length, 0);
  let lines = unique.map((input) => formatBotCapability(input));
  if (size(lines) > limit) lines = unique.map((input) => formatBotCapability(input, true));
  if (size(lines) > limit && unique.length > 0) {
    const each = Math.max(12, Math.floor(limit / unique.length));
    lines = lines.map((line) => clip(line, each));
  }
  return Object.fromEntries(unique.map((input, index) => [input.slug, lines[index]]));
}

const CONNECTOR_PATTERNS: ReadonlyArray<readonly [string, RegExp]> = [
  ['gmail', /\bgmail\b|mcp[_-]gmail/i],
  ['google-drive', /google[\s_-]?drive|mcp[_-]google[_-]?drive/i],
  ['google-calendar', /google[\s_-]?calendar|mcp[_-]google[_-]?calendar/i],
  ['google-docs', /google[\s_-]?docs|mcp[_-]google[_-]?docs/i],
  ['google-sheets', /google[\s_-]?sheets|mcp[_-]google[_-]?sheets/i],
  ['github', /\bgithub\b|mcp[_-]github/i],
  ['notion', /\bnotion\b|mcp[_-]notion/i],
  ['linear', /\blinear\b|mcp[_-]linear/i],
  ['slack', /\bslack\b|mcp[_-]slack/i],
  ['figma', /\bfigma\b|mcp[_-]figma/i],
  ['supabase', /\bsupabase\b|mcp[_-]supabase/i],
];

/** Connector ids that the given texts (tool calls, cards, message text) obviously reference. */
export function detectReferencedConnectors(texts: readonly string[]): string[] {
  const haystack = texts.join('\n').slice(0, 20_000);
  return CONNECTOR_PATTERNS.filter(([, pattern]) => pattern.test(haystack)).map(([id]) => id);
}

/** Required connectors the target does not have enabled. Null target data means unknown: no notice. */
export function missingConnectorIds(
  required: readonly string[],
  target: readonly BotCapabilityConnector[] | null | undefined
): string[] {
  if (!target) return [];
  const have = new Set(target.filter((c) => c.enabled).map((c) => normalizeCapabilityId(c.id)));
  return [...new Set(required)].filter((id) => !have.has(normalizeCapabilityId(id)));
}

export const CONNECTOR_DISPLAY_NAMES: Readonly<Record<string, string>> = {
  gmail: 'Gmail',
  'google-drive': 'Google Drive',
  'google-calendar': 'Google Calendar',
  'google-docs': 'Google Docs',
  'google-sheets': 'Google Sheets',
  github: 'GitHub',
  notion: 'Notion',
  linear: 'Linear',
  slack: 'Slack',
  figma: 'Figma',
  supabase: 'Supabase',
};
