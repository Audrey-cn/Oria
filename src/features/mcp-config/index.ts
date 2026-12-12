// MCP source configuration — natural-language / `/source` parsing and templates.
export {
  MCP_SOURCE_TEMPLATES,
  findMcpTemplate,
  buildMcpServerEntry,
  applyMcpSecrets,
  type McpSourceTemplate,
  type McpServerConfigDraft,
  type McpServerEntryDraft,
  type McpSecretField,
  type McpTransport,
} from './model/mcpTemplates';
export {
  parseMcpSourceCommand,
  isMcpSourceIntent,
  type McpSourceParseResult,
} from './model/parseMcpSourceCommand';
export { McpSourcePanel } from './ui/McpSourcePanel';
export { McpServerManager } from './ui/McpServerManager';
export {
  useMcpConnections,
  type McpConnection,
  type McpConnectionStatus,
  type UseMcpConnections,
} from './model/useMcpConnections';
export {
  installMcpJsonEntries,
  parseMcpJsonImport,
  type McpJsonImportEntry,
} from './model/mcpJsonImport';
export { formatMcpArgs, parseMcpArgs } from './model/mcpArgs';
export { installMcpSource } from './model/mcpSourceInstall';
export { mcpRemovalConfirmation } from './model/mcpRemoval';
