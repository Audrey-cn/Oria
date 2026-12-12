export function mcpRemovalConfirmation(serverName: string, language: string): string {
  if (language.toLowerCase().startsWith('zh')) {
    return `删除 MCP 服务“${serverName}”？它的配置和已存储的 OAuth 凭据也会被删除。`;
  }
  return `Remove MCP server “${serverName}”? Its configuration and stored OAuth credentials will also be deleted.`;
}
