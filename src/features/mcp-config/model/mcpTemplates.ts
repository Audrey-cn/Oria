/**
 * MCP source template library (deterministic core for C-2).
 *
 * Pure data + builders that turn a chosen template (+ optional argument) into a
 * draft MCP server config. Sensitive fields (tokens, keys) are declared as
 * `secrets` and are NEVER produced here — they're collected via the settings UI
 * or an OAuth flow, so the agent never sees plaintext credentials.
 *
 * Local types mirror the electron MCP config shape (stdio / sse / streamableHttp)
 * to keep this module free of cross-layer imports.
 */

export type McpTransport = 'stdio' | 'sse' | 'streamableHttp';

export interface McpServerConfigDraft {
  type: McpTransport;
  command?: string;
  args?: string[];
  url?: string;
  headers?: Record<string, string>;
  env?: Record<string, string>;
  auth?: { kind: 'oauth' };
}

export interface McpSecretField {
  /** Storage key, e.g. env var name or header name. */
  key: string;
  label: string;
  placeholder?: string;
  /** Where the secret is injected once the user provides it. */
  target: 'env' | 'header';
}

export interface McpTemplateArg {
  label: string;
  example: string;
  required: boolean;
}

export interface McpSourceTemplate {
  id: string;
  label: string;
  /** Lowercase match terms for natural-language / `/source` resolution. */
  aliases: string[];
  transport: McpTransport;
  description: string;
  /** Build a draft config from an optional positional argument (path/url/etc.). */
  build: (input: { arg?: string }) => McpServerConfigDraft;
  /** Sensitive fields to collect outside the agent (UI/OAuth). */
  secrets?: McpSecretField[];
  /** A positional argument the template needs (e.g. filesystem root). */
  arg?: McpTemplateArg;
  /** Whether connecting should prefer an OAuth flow over a manual token. */
  oauth?: boolean;
}

const npx = (pkg: string, ...rest: string[]): McpServerConfigDraft => ({
  type: 'stdio',
  command: 'npx',
  args: ['-y', pkg, ...rest],
});

export const MCP_SOURCE_TEMPLATES: McpSourceTemplate[] = [
  {
    id: 'filesystem',
    label: 'Filesystem',
    aliases: ['filesystem', 'files', 'fs', 'folder', 'directory', '文件', '文件系统', '目录'],
    transport: 'stdio',
    description: 'Expose a local folder as a read/write source.',
    arg: { label: 'Folder path', example: '~/项目', required: true },
    build: ({ arg }) => npx('@modelcontextprotocol/server-filesystem', arg ?? ''),
  },
  {
    id: 'github',
    label: 'GitHub',
    aliases: ['github', 'gh', 'git', '仓库', '代码仓库'],
    transport: 'streamableHttp',
    description: 'Connect repositories, issues and pull requests.',
    secrets: [
      {
        key: 'Authorization',
        label: 'GitHub personal access token',
        placeholder: 'Bearer github_pat_…',
        target: 'header',
      },
    ],
    build: () => ({ type: 'streamableHttp', url: 'https://api.githubcopilot.com/mcp/' }),
  },
  {
    id: 'linear',
    label: 'Linear',
    aliases: ['linear', 'linear mcp', '线性任务'],
    transport: 'streamableHttp',
    description: 'Connect Linear issues, projects and team workflows with OAuth.',
    oauth: true,
    build: () => ({
      type: 'streamableHttp',
      url: 'https://mcp.linear.app/mcp',
      auth: { kind: 'oauth' },
    }),
  },
  {
    id: 'notion',
    label: 'Notion',
    aliases: ['notion', '笔记', '文档库'],
    transport: 'stdio',
    description: 'Connect Notion pages and databases.',
    secrets: [
      {
        key: 'NOTION_API_KEY',
        label: 'Notion integration token',
        placeholder: 'secret_…',
        target: 'env',
      },
    ],
    build: () => npx('@notionhq/notion-mcp-server'),
  },
  {
    id: 'browser',
    label: 'Browser',
    aliases: ['browser', 'web', 'playwright', '浏览器', '网页'],
    transport: 'stdio',
    description: 'Drive a headless browser for web tasks.',
    build: () => npx('@playwright/mcp@latest'),
  },
  {
    id: 'custom',
    label: 'Custom HTTP',
    aliases: ['custom', 'http', 'https', 'url', 'sse', 'endpoint', '自定义'],
    transport: 'streamableHttp',
    description: 'Connect any MCP server by URL.',
    arg: { label: 'Server URL', example: 'https://example.com/mcp', required: true },
    build: ({ arg }) => ({ type: 'streamableHttp', url: arg ?? '' }),
  },
];

export function findMcpTemplate(idOrAlias: string): McpSourceTemplate | undefined {
  const needle = idOrAlias.trim().toLowerCase();
  if (!needle) return undefined;
  return MCP_SOURCE_TEMPLATES.find(
    (template) => template.id === needle || template.aliases.includes(needle)
  );
}

function slugifyServerName(template: McpSourceTemplate, arg?: string): string {
  if (template.id === 'filesystem' && arg) {
    const leaf = arg
      .replace(/[\\/]+$/, '')
      .split(/[\\/]/)
      .pop();
    if (leaf) return `filesystem-${leaf.toLowerCase().replace(/[^a-z0-9_-]+/g, '-')}`;
  }
  return template.id;
}

export interface McpServerEntryDraft {
  name: string;
  config: McpServerConfigDraft;
  /** Secrets the UI must still collect before the source is usable. */
  pendingSecrets: McpSecretField[];
  oauth: boolean;
}

/**
 * Inject user-collected secret values into a config's `env` / `headers`,
 * returning a NEW config (the input is not mutated). Empty/whitespace values
 * are skipped. This is the only place plaintext secrets enter a config, and it
 * runs in the renderer right before the IPC write — never reaching the model.
 */
export function applyMcpSecrets(
  config: McpServerConfigDraft,
  secrets: McpSecretField[],
  values: Record<string, string>
): McpServerConfigDraft {
  const next: McpServerConfigDraft = {
    ...config,
    args: config.args ? [...config.args] : undefined,
    env: config.env ? { ...config.env } : undefined,
    headers: config.headers ? { ...config.headers } : undefined,
  };
  for (const secret of secrets) {
    const value = values[secret.key]?.trim();
    if (!value) continue;
    if (secret.target === 'env') next.env = { ...(next.env ?? {}), [secret.key]: value };
    else next.headers = { ...(next.headers ?? {}), [secret.key]: value };
  }
  return next;
}

/**
 * Build a ready-to-confirm server entry. Secrets are NOT filled in — they are
 * returned in `pendingSecrets` for the UI/OAuth layer to collect securely.
 */
export function buildMcpServerEntry(
  template: McpSourceTemplate,
  options: { arg?: string; name?: string } = {}
): McpServerEntryDraft {
  return {
    name: options.name?.trim() || slugifyServerName(template, options.arg),
    config: template.build({ arg: options.arg }),
    pendingSecrets: template.secrets ?? [],
    oauth: Boolean(template.oauth),
  };
}
