# MCP Config (C-2)

## Responsibility

- Turn an "add a data source" intent into a ready-to-confirm MCP server entry, from either the Composer `/source` command or a natural-language phrase.
- Own the deterministic, no-model parsing (`parseMcpSourceCommand`) and the template library (`MCP_SOURCE_TEMPLATES`: filesystem / github / linear / notion / browser / custom).
- Provide the renderer confirmation panel (`McpSourcePanel`) that collects any required argument (folder/URL), collects secrets securely, and writes the entry to the real `mcpServers` config over IPC.
- Own the full MCP server lifecycle UI (`McpServerManager`) and the live connection state (`useMcpConnections`): the single source of truth for adding / editing / deleting / enabling / discovering tools on configured servers. This is the **primary MCP entry**, hosted by the Plugins hub MCP tab (the old Settings → Integrations → MCP sub-section was removed).

## Non-Goals

- Does NOT call the model. `/source` parsing is pure string analysis.
- Does NOT inline secrets into the agent-visible config. Tokens/keys are declared as `pendingSecrets` and only enter a config via `applyMcpSecrets`, in the renderer, right before the IPC write.
- Does NOT own MCP connection/launch, persistence, or OAuth token storage — those live in the Electron `mcp` module (`electron/modules/mcp`). This feature only builds a draft and calls `window.electronAPI.mcp.addServer` / `initiateOAuth`.

## Public Entry (`index.ts`)

- `MCP_SOURCE_TEMPLATES`, `findMcpTemplate`, `buildMcpServerEntry`, `applyMcpSecrets`
- `parseMcpSourceCommand`, `isMcpSourceIntent`
- `McpSourcePanel` (renderer confirmation UI)
- `McpServerManager` (full server lifecycle UI — add/edit/delete/enable/discover), `useMcpConnections` (live connection state + IPC)
- Types: `McpSourceTemplate`, `McpServerConfigDraft`, `McpServerEntryDraft`, `McpSecretField`, `McpTransport`, `McpSourceParseResult`, `McpConnection`, `UseMcpConnections`

## MCP entry consolidation

The Plugins hub MCP tab is the single primary entry for MCP. It renders
`McpServerManager` (real `mcp.getConnections()` servers, full lifecycle) at the
top, then the plugin-bundled MCPs derived from manifests as a read-only "From
plugins" group (managed via their parent plugin). `useMcpConnections` is owned by
`SkillsAndPluginsHub`, so the MCP tab badge counts real connections + plugin MCPs.
The former Settings → Integrations → MCP sub-section was removed; SSH stays under
Integrations. `/source` remains a complementary quick-add shortcut that writes
through the same `mcp.addServer` IPC.

## Flow

1. Composer submit (`useComposerBridge.send`) intercepts a `/source …` command via `handleSlashCommand` and opens the panel instead of sending a chat message.
2. `useChatShellOrchestrator` parses the command and holds `{ open, result }`; `ChatShell` mounts `<McpSourcePanel>`.
3. The panel resolves the template (or an ambiguous picker / custom URL), collects the argument + secrets, then:
   - secrets → injected into `env`/`headers` via `applyMcpSecrets` (renderer only), and
   - `window.electronAPI.mcp.addServer(name, config)` persists + spawns the server;
   - OAuth templates additionally call `mcp.initiateOAuth(name)`.

## Security

- The draft config never contains plaintext secrets — `pendingSecrets` are collected in password inputs and injected client-side at write time.
- Linear defaults to the native OAuth flow. GitHub remains PAT-based and does not advertise OAuth.
- OAuth status and authorize/reauthorize/cancel/clear actions consume only the sanitized revisioned connection snapshot; authorization URLs, issuer, state, verifier, tokens and credential references never enter this feature.
- The panel disables submit outside the desktop app (no `window.electronAPI.mcp`).

## Verification

- `npm run -s typecheck`
- `npm run -s lint`
- `npm run -s check:boundaries`
- `npm run -s verify:ui` (interaction: `mcp-source: /source command opens the add-source panel`)
- Unit: `tests/unit/mcp-source-parse.test.ts` (parse + `applyMcpSecrets` + secret-never-inlined), `tests/unit/mcp-source-panel.test.tsx` (panel SSR: template preview, password secret fields, OAuth path, ambiguous picker, i18n), `tests/unit/mcp-server-manager.test.tsx` (manager SSR: empty state, configured server + tools, en/zh copy, error notice)
