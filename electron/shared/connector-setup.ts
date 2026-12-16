import type { ConnectorStorefrontItem, ConnectorTemplate } from './connector-storefront-catalog';

export const setupLabels = {
  browser: ['网页授权', 'Browser sign-in'],
  direct: ['直接使用', 'No account'],
  local: ['本机应用', 'Local app'],
  key: ['API 密钥', 'API key'],
  token: ['访问令牌', 'Access token'],
  bot: ['机器人令牌', 'Bot token'],
  password: ['应用专用密码', 'App password'],
  server: ['服务器地址', 'Server address'],
  custom: ['自定义配置', 'Custom setup'],
  app: ['自建应用', 'Developer app'],
} as const;
export type SetupKind = keyof typeof setupLabels;

type Entry = {
  browserSignIn?: 'google' | 'microsoft' | 'github' | 'x';
  authType: string;
  transport: string;
  requiredEnv: { name: string }[];
};

// Order alternatives by what the person has to supply. A catalog OAuth
// entry that needs a registered client is not a ready-to-use sign-in.
const clientId = (key: string) => key.endsWith('_CLIENT_ID') || key === 'APP_ID';
export function prefersTemplate(template?: ConnectorTemplate, entry?: Entry): boolean {
  if (!entry) return !!template;
  if (entry.browserSignIn) return false;
  return (
    template?.transport === 'http' &&
    template.requiredEnv.length === 1 &&
    template.requiredEnv[0].name === template.bearerTokenEnv &&
    entry.authType === 'oauth' &&
    !!entry.requiredEnv?.some((field) => clientId(field.name))
  );
}

// Preserve editorial order within each group, including the different kinds of tokens.
export const setupPriority: Record<SetupKind, number> = {
  browser: 0,
  direct: 1,
  local: 1,
  key: 2,
  token: 2,
  bot: 2,
  password: 3,
  server: 3,
  custom: 4,
  app: 5,
};

export function setupKind(
  item: Pick<ConnectorStorefrontItem, 'id' | 'template'>,
  entry?: Entry
): SetupKind {
  if (entry?.browserSignIn) return 'browser';
  if (prefersTemplate(item.template, entry)) entry = undefined;
  const fields = entry?.requiredEnv ?? item.template?.requiredEnv ?? [];
  const keys = fields.map(({ name }) => name);
  if (!keys.length) {
    if (entry?.authType === 'oauth') return 'browser';
    if (entry && entry.authType !== 'none') return 'custom';
    if (
      ['apple-notes', 'zotero', 'unreal-engine'].includes(item.id) ||
      (!entry && item.template?.transport === 'stdio')
    )
      return 'local';
    return 'direct';
  }
  if (keys.some(clientId)) return 'app';
  if (keys.some((key) => key.endsWith('_BOT_TOKEN'))) return 'bot';
  if (keys.some((key) => key.endsWith('_PASSWORD'))) return 'password';
  if (keys.some((key) => key.endsWith('_API_KEY') || key === 'SIYUAN_TOKEN')) return 'key';
  if (keys.some((key) => key.endsWith('_TOKEN'))) return 'token';
  if (keys.some((key) => key.endsWith('_URL') || key === 'DATABASE_URI')) return 'server';
  return 'custom';
}
