import { googleClient } from './connectorIntegrations';
export {
  setupLabels,
  setupPriority,
  prefersTemplate,
  setupKind,
  type SetupKind,
} from '../../../../electron/shared/connector-setup';

// The catalog installer resolves secret references inside the selected profile.
// Public variables inlined at install time and third-party templates cannot use this path.
const profileKeys = new Set([
  ...googleClient,
  'YOUTUBE_API_KEY',
  'SIYUAN_TOKEN',
  'WEIBO_ACCESS_TOKEN',
  'WECOM_ACCESS_TOKEN',
  'DINGTALK_USER_ACCESS_TOKEN',
  'M365_GRAPH_ACCESS_TOKEN',
  'ONEDRIVE_GRAPH_ACCESS_TOKEN',
  'DISCORD_BOT_TOKEN',
  'WEBDAV_URL',
  'WEBDAV_USERNAME',
  'WEBDAV_PASSWORD',
  'REDDIT_ACCESS_TOKEN',
  'GITHUB_MCP_CLIENT_SECRET',
  'ASANA_CLIENT_SECRET',
]);
export function reusableKeys(entry?: { requiredEnv: { name: string }[] }): string[] {
  return entry?.requiredEnv.map((field) => field.name).filter((key) => profileKeys.has(key)) ?? [];
}

export const workspaceCallback = 'http://127.0.0.1:27891/callback';
export function workspaceDraft(text: string): Map<string, string> {
  const data = JSON.parse(text);
  const desktop = data?.installed;
  const client = desktop ?? data?.web;
  // Accept only the two expected values, never endpoints, scopes, paths or tokens.
  if (
    (desktop && data.web) ||
    typeof client?.client_id !== 'string' ||
    !/^[\w.-]+\.apps\.googleusercontent\.com$/.test(client.client_id) ||
    typeof client.client_secret !== 'string' ||
    !/^[\w.-]{1,512}$/.test(client.client_secret) ||
    !Array.isArray(client.redirect_uris) ||
    !(desktop
      ? client.redirect_uris.some(
          (uri: unknown) =>
            typeof uri === 'string' && /^http:\/\/(localhost|127\.0\.0\.1)\/?$/.test(uri)
        )
      : client.redirect_uris.includes(workspaceCallback))
  ) {
    throw new Error('Invalid Workspace client');
  }
  return new Map([
    [googleClient[0], client.client_id],
    [googleClient[1], client.client_secret],
  ]);
}
