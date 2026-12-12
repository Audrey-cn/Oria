import type { McpServerEntryDraft } from './mcpTemplates';

interface McpSourceInstallerApi {
  addServer: (name: string, config: McpServerEntryDraft['config']) => Promise<unknown>;
  initiateOAuth?: (name: string) => Promise<unknown>;
  removeServer: (name: string) => Promise<unknown>;
}

function assertSuccessfulResult(result: unknown, fallback: string): void {
  if (result && typeof result === 'object' && 'ok' in result && result.ok === false) {
    const message = 'error' in result && typeof result.error === 'string' ? result.error : fallback;
    throw new Error(message);
  }
}

export async function installMcpSource(
  entry: Pick<McpServerEntryDraft, 'name' | 'config'>,
  useOAuth: boolean,
  api: McpSourceInstallerApi
): Promise<void> {
  const initiateOAuth = api.initiateOAuth;
  if (useOAuth && !initiateOAuth) throw new Error('MCP OAuth is unavailable.');

  let added = false;
  try {
    const addResult = await api.addServer(entry.name, entry.config);
    assertSuccessfulResult(addResult, `Failed to add MCP source "${entry.name}".`);
    added = true;

    if (useOAuth && initiateOAuth) {
      const oauthResult = await initiateOAuth(entry.name);
      assertSuccessfulResult(oauthResult, `Failed to authorize MCP source "${entry.name}".`);
    }
  } catch (error) {
    if (added) {
      try {
        const rollbackResult = await api.removeServer(entry.name);
        assertSuccessfulResult(rollbackResult, `Failed to roll back MCP source "${entry.name}".`);
      } catch (rollbackError) {
        throw new AggregateError(
          [error, rollbackError],
          `MCP source installation failed and "${entry.name}" could not be rolled back.`
        );
      }
    }
    throw error;
  }
}
