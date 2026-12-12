import { findMcpTemplate, MCP_SOURCE_TEMPLATES, type McpSourceTemplate } from './mcpTemplates';

/**
 * Deterministic parser for adding an MCP source, from either the `/source`
 * composer command or a natural-language phrase like "add GitHub as a source"
 * / "connect filesystem ~/项目". No model call — pure string analysis.
 */

export type McpSourceParseResult =
  | { kind: 'template'; template: McpSourceTemplate; arg?: string }
  | { kind: 'custom-url'; url: string }
  | { kind: 'ambiguous'; suggestions: McpSourceTemplate[] }
  | { kind: 'none' };

const URL_RE = /\bhttps?:\/\/[^\s]+/i;

/** True if the text is an MCP-source intent (a `/source …` command or NL add-source phrase). */
export function isMcpSourceIntent(input: string): boolean {
  const text = input.trim().toLowerCase();
  if (!text) return false;
  if (text.startsWith('/source')) return true;
  const mentionsSource = /\b(source|mcp|connector)\b/.test(text) || /数据源|连接器|接入/.test(text);
  const mentionsAdd =
    /\b(add|connect|use|setup|set up)\b/.test(text) || /添加|连接|接入|配置/.test(text);
  return mentionsSource && mentionsAdd;
}

function firstUrl(text: string): string | undefined {
  return text.match(URL_RE)?.[0];
}

function resolveTemplateToken(token: string, rest: string): McpSourceParseResult {
  const template = findMcpTemplate(token);
  if (!template) {
    const url = firstUrl(`${token} ${rest}`);
    if (url) return { kind: 'custom-url', url };
    return { kind: 'none' };
  }

  // A bare URL anywhere routes to the custom template regardless of token.
  const url = firstUrl(rest);
  if (template.id === 'custom') {
    return url ? { kind: 'custom-url', url } : { kind: 'template', template };
  }

  const arg = template.arg ? extractArg(rest, template) : undefined;
  return { kind: 'template', template, arg };
}

function extractArg(rest: string, template: McpSourceTemplate): string | undefined {
  const trimmed = rest.trim();
  if (!trimmed) return undefined;
  if (template.id === 'custom') return firstUrl(trimmed) ?? trimmed;
  // For filesystem etc., take the first whitespace-delimited token (a path).
  return trimmed.split(/\s+/)[0];
}

export function parseMcpSourceCommand(input: string): McpSourceParseResult {
  const raw = input.trim();
  if (!raw) return { kind: 'none' };

  // 1) Explicit slash command: /source <template> [arg]
  const slash = raw.match(/^\/source\b\s*(.*)$/i);
  if (slash) {
    const body = slash[1].trim();
    if (!body) return { kind: 'ambiguous', suggestions: MCP_SOURCE_TEMPLATES };
    const [token, ...restParts] = body.split(/\s+/);
    return resolveTemplateToken(token, restParts.join(' '));
  }

  // 2) A bare URL → custom HTTP source.
  const url = firstUrl(raw);

  // 3) Natural language: find any template alias mentioned in the text.
  const lower = raw.toLowerCase();
  const matched = MCP_SOURCE_TEMPLATES.filter(
    (template) =>
      template.id !== 'custom' && template.aliases.some((alias) => lower.includes(alias))
  );

  if (matched.length === 1) {
    const template = matched[0];
    const arg = template.arg ? extractArg(stripAlias(raw, template), template) : undefined;
    return {
      kind: 'template',
      template,
      arg: arg ?? (template.id === 'filesystem' ? undefined : arg),
    };
  }
  if (matched.length > 1) {
    return { kind: 'ambiguous', suggestions: matched };
  }

  if (url) return { kind: 'custom-url', url };
  if (isMcpSourceIntent(raw)) return { kind: 'ambiguous', suggestions: MCP_SOURCE_TEMPLATES };
  return { kind: 'none' };
}

function stripAlias(text: string, template: McpSourceTemplate): string {
  let out = text;
  for (const alias of template.aliases) {
    out = out.replace(new RegExp(alias, 'ig'), ' ');
  }
  return out;
}
