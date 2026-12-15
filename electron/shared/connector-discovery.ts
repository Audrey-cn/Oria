import type { ConnectorTemplate } from './connector-storefront-catalog';
import { connectorWebsite } from './connector-websites';
import { prefersTemplate } from './connector-setup';

export function normalizeCapabilityId(id: string): string {
  const name = id.trim().toLowerCase();
  return name.replace(/[^\p{L}\p{N}]/gu, '') || name;
}

// These capabilities are managed by the Plugins UI, even when the runtime
// also exposes a matching MCP server or discovery entry.
export function isManagedBuiltinConnector(id: string): boolean {
  const normalized = normalizeCapabilityId(id);
  return normalized === 'cuadriver' || normalized === 'superpowers';
}

// A catalog row describes a possible installation. A configured server can
// use a different transport or authentication method under the same name.
interface Server {
  transport: string;
  auth?: string;
  enabled: boolean;
}

interface Entry {
  name?: string;
  browserSignIn?: 'google' | 'microsoft' | 'github' | 'x';
  transport: string;
  authType: string;
  requiredEnv: { name: string }[];
  installed: boolean;
  enabled: boolean;
}

export function websiteForConnector(
  id: string,
  entry?: { name?: string },
  template?: ConnectorTemplate,
  server?: { name: string; matchesLocalTemplate?: true }
): string | undefined {
  if (!entry && (!template || (server && !(server.name === id && server.matchesLocalTemplate))))
    return;
  return connectorWebsite(id);
}

export type ConnectorRoute = 'oauth' | 'stdio' | 'header' | 'http' | 'unknown';

export function connectorRoute(
  server?: Server,
  entry?: Entry,
  template?: ConnectorTemplate
): ConnectorRoute {
  if (!server && !entry?.installed && entry?.browserSignIn) return 'oauth';
  if (!server && !entry?.installed && prefersTemplate(template, entry))
    return template?.transport === 'http' ? 'header' : 'stdio';
  const transport = server?.transport ?? entry?.transport;
  if (transport === 'stdio') {
    // Only the bundled Graph tools can use a local transport with account consent.
    return server?.auth === 'oauth' &&
      (entry?.name === 'microsoft-365' || entry?.name === 'onedrive')
      ? 'oauth'
      : 'stdio';
  }
  if (transport === 'http') {
    const auth = server?.auth ?? entry?.authType;
    return auth === 'oauth' || auth === 'header' ? auth : 'http';
  }
  return 'unknown';
}

/** Tools on a server row are a selection filter, not a successful probe or an account grant. */
export function connectorInstallState(server?: Server, entry?: Entry) {
  if (!server && !entry?.installed) return 'available';
  if ((server?.enabled ?? entry?.enabled) === false) return 'disabled';
  return 'unverified';
}

export function connectorVerificationHint(route: ConnectorRoute, template?: ConnectorTemplate) {
  if (route === 'oauth') {
    return {
      zh: '在设置中测试连接，按需完成网页授权。',
      en: 'Test the connection in settings and authorize in your browser if needed.',
    };
  }
  if (route === 'stdio') {
    if (template?.transport === 'stdio' && template.args.includes('workspace-mcp')) {
      return {
        zh: '首次使用本机 Workspace 工具时可能需要登录。',
        en: 'Local Workspace tools may ask you to sign in on first use.',
      };
    }
    return {
      zh: '在设置中测试本机工具能否加载。',
      en: 'Check that the local tools load in settings.',
    };
  }
  if (route === 'header') {
    return {
      zh: '当前使用令牌，请在设置中测试连接。',
      en: 'This connection uses a token. Test it in settings.',
    };
  }
  return { zh: '在设置中测试连接。', en: 'Test the connection in settings.' };
}
