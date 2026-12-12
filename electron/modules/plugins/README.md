# Plugins

## Responsibility

- Own the desktop-side plugin registry and plugin enable/disable state.
- Read `.codex-plugin/plugin.json` manifest details when a plugin path is available.
- Sync enabled, available plugin manifest declarations into the tool registry capability list.
- Provide plugin runner metadata to the Tool Registry execution path.
- Keep plugin execution observable through approval, result, and failure surfaces.

## Non-Goals

- Does not bypass tool registry or permission policy.
- Does not let plugin manifests grant permissions by themselves.
- Does not run arbitrary shell strings directly; execution must pass through the safe runner path owned by Tool Registry / command helpers.
- Does not render plugin management UI.

## Public Entry

- `index.ts`

## Manifest Details

Plugin list results may include:

- `manifest.permissions`
- `manifest.tools`
- `manifest.skills`
- `manifest.commands`
- `manifestError` when the path or manifest cannot be read

## Tool Registry Sync

`list()` is the synchronization point. It merges stored local plugins with bundled references, enriches each plugin with manifest details, and then registers only:

- enabled plugins
- available plugin paths
- readable manifests

The registered metadata includes manifest tools, skills, commands, permissions, plugin id/name, and manifest version.

Disabled plugins and removed plugins clear their visible capabilities on the next `list()` call.

## Execution Boundary

Plugin execution is no longer metadata-only. Current execution support covers JS, Python, and PowerShell runner paths declared by plugin metadata. The execution boundary is:

1. Plugin manifest is discovered and enabled by this module.
2. Visible capabilities are synced to `tool-registry`.
3. Runtime execution is classified by `tool-registry` risk rules.
4. Dangerous or write-capable operations require approval before execution.
5. Runner failures, missing scripts, non-zero exits, and timeouts must return structured user-facing errors rather than crashing the main process.

Plugin code must not read API keys, bypass workspace limits, or invoke shell execution outside the approved runner path. Any future runner type must update this README and the Tool Registry README in the same change.

## Current Follow-Up

`T1-1 插件真实执行闭环` is functionally available but still in safety acceptance. Remaining checks:

- audit log for each plugin execution attempt;
- clear result for rejection, timeout, missing script, and non-zero exit;
- cross-platform runner dependency notes for JS, Python, and PowerShell;
- Electron smoke showing capability registration, execution approval, and capability removal after disable/delete.

Renderer discovery now keeps independent `registry`, `builtin`, `marketplace`, and `runtime` error
states. A marketplace outage must not erase installed/builtin results or produce an unscoped global
“plugin operation failed” claim. Future sources must add their own source key and partial-success
test rather than reintroducing one shared error string.

Current audit coverage:

- Tool Registry records attempt / approved / rejected / completed / error events in `getPluginExecutionAudit`.
- `tool:get-plugin-execution-audit` reads durable database-backed history via Tool Registry, so Settings can keep plugin execution history across app restarts.
- Runner tests cover successful Node script execution, non-zero script exits, missing scripts, and JS/Python/PowerShell command selection.

Built-in Browser and Computer Use integrations are not marketplace script packages.
Their marketplace labels must not create metadata-only local plugins; use the built-in
tools directly or install a real package from a configured marketplace source.

Catalog entries without a bundled or local marketplace source are not returned by the
production marketplace list. Installation is allowed only after a real package containing
`.codex-plugin/plugin.json` has been discovered.

Legacy schema-less registries are migrated on first read. The migration removes only the two
retired metadata-only records created by older builds (`playwright-browser` and `mcp-inspector`),
writes the current v2 registry with owner-only permissions, and preserves the original bytes in
`plugins.legacy-v1.backup.json`. Unknown pathless entries and malformed records still fail closed;
they are never silently discarded.

Small built-in Skill packages are shipped as versioned directories under
`resources/plugins/builtin` and installed by recording enablement state; first-run installation
does not clone Git or execute package code. Explicit remote marketplace sources remain a separate,
user-triggered path. A bundled definition is installable only when its versioned manifest exists in
the source tree or packaged `extraResources` directory.

## Verification

- `cmd /c npm run -s typecheck`
- `cmd /c npm run -s lint`
- `cmd /c npm run -s check:boundaries`
- `cmd /c npm run -s build`
- Electron IPC smoke: local plugin manifest capabilities appear in `tool.getCapabilities` and are removed after plugin deletion
- Focused acceptance: local JS/Python/PowerShell plugin runner succeeds, rejects safely, times out safely, and reports non-zero exit clearly
