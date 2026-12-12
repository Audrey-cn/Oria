# Hermes v0.20.5 reconciliation

Date: 2026-08-22

The machine-readable source of truth is
`docs/oria-core/2026-08-22-v0205-reconciliation.json`. It preserves exactly 150
historical old-base localization decisions: 109 modified and 41
added paths. The strict reconciliation policy transforms those rows into the
current 147 localized paths: 144 carry destinations, 1 namespace destination,
and 2 derived outputs (the model runtime compatibility test and New CC Profile
lifecycle module). The current schema-v2 manifest therefore contains 106
modified, 41 added, and 0 deleted paths. This summary records the audit evidence
without duplicating all 150 historical rows.

## Upstream audit evidence

The comparison used a fresh partial clone of the official repository at
`/tmp/newcc-hermes-v0205-repo.yTQchj`, whose `origin` was
`https://github.com/NousResearch/hermes-agent.git`. Two detached external
worktrees were created from that clone:

- `/tmp/newcc-hermes-old.BOsl7e` resolved to
  `fafbdd25ad0e81758df8d30ef34aceb1a8add647`.
- `/tmp/newcc-hermes-new.jqVv4k` resolved to
  `fcbd1076a93841fa88855acce810e342a5b78101`.
- `git status --porcelain --untracked-files=all` produced no output in either
  worktree after the audit.
- The target worktree's `pyproject.toml` reports `version = "0.20.5"`.

The three-way inspection compared every historical ledger path with both
detached worktrees. None of those 150 old-base localized paths was
byte-identical to the target. Every one of the historical 109 modified paths
retained a byte-level local difference after comparison with v0.20.5. Of the
historical 41 locally added paths, 40 were absent from the target; the remaining
path was the independently introduced upstream `tui_gateway/methods_profiles.py`
collision described below. These facts prevented treating ordinary upstream
drift as adoption of New CC behavior.

## Disposition counts

| Disposition        |   Count |
| ------------------ | ------: |
| `carry-forward`    |     144 |
| `adapter-move`     |       4 |
| `namespace-move`   |       1 |
| `upstream-adopted` |       1 |
| `remove`           |       0 |
| **Total**          | **150** |

The 144 carry-forward rows preserve New CC-owned model transactions, provider
authority fences, messaging management, project/workspace identity, durable
turn admission, semantic archives, context-package profile handoff, and their
integration tests. Upstream changed many of the same host files, so Task 4 must
rebase and resolve those rows against v0.20.5 rather than copying the current
files wholesale.

The four Desktop-localized files move out of the vendored Hermes Desktop and
into the New CC adapter boundary:

- `apps/desktop/src/app/session/hooks/use-session-actions/index.ts` ->
  `electron/modules/hermes-runtime/service.ts`
- `apps/desktop/src/app/session/hooks/use-session-actions.test.tsx` ->
  `tests/unit/oria-core-runtime-service.test.ts`
- `apps/desktop/src/store/updates.ts` ->
  `electron/modules/hermes-runtime/service.ts`
- `apps/desktop/src/store/updates.test.ts` ->
  `tests/unit/oria-core-runtime-service.test.ts`

The destination service already owns the explicit `workspace_kind` contract,
projectless cwd privacy, response validation, and their unit coverage. Task 4
must remove the vendor Desktop patches and keep that contract in New CC.

The lifecycle RPC contract test moves from
`tests/tui_gateway/test_profiles_management.py` to
`tests/tui_gateway/test_newcc_profiles.py` so its names track the new namespace.
The implementation destination is the new Task 4 module
`tui_gateway/methods_newcc_profiles.py`.

There are no `remove` rows. The audit found no path for which both the behavior
is obsolete and all New CC callers have been removed or changed. In particular,
v0.20.5 has approval and profile improvements, but New CC's terminalization,
public tool identity, durable admission, lifecycle, and context-package
semantics remain distinct and retain committed callers/tests.

## Reason counts

| Reason                      |   Count |
| --------------------------- | ------: |
| `newcc-model-runtime`       |      43 |
| `newcc-provider-safety`     |      36 |
| `newcc-project-workspace`   |      20 |
| `newcc-runtime-integration` |      17 |
| `newcc-messaging`           |       9 |
| `newcc-turn-queue`          |       9 |
| `newcc-profile-lifecycle`   |       6 |
| `newcc-profile-handoff`     |       5 |
| `newcc-semantic-archive`    |       5 |
| **Total**                   | **150** |

## Mandatory Profile and RPC decisions

### Bot/Profile concept and ownership boundary

A Bot is New CC's UI and product projection of a Hermes Profile; it is not a
new protocol or storage identity. The Profile ID and Profile directory remain
the stable identity and storage boundary. Standard upstream Profile RPCs stay
Profile-named, while only New CC-owned lifecycle extensions use the
`newcc.profiles.*` namespace. `/profile` remains a separate formal
context-package handoff. Task 4 must not mechanically rename Profile protocol,
filesystem, or persistence concepts to Bot.

`tui_gateway/methods_profiles.py` is `upstream-adopted`. Task 4 must keep the
v0.20.5 file byte-identical; its standard ownership is
`profiles.list`, `profiles.create`, `profiles.describe`, `profiles.configure`,
`profiles.set_asset`, and `profiles.get_asset`.

The client and extension decisions are:

| Surface                                       | Task 4 decision                                                                                                       |
| --------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `profiles.list`                               | Consume the upstream rich object response through the Electron adapter; do not continue parsing it as a string array. |
| `profiles.create`                             | Consume the upstream method and response unchanged.                                                                   |
| `profiles.catalog`                            | Rename to `newcc.profiles.catalog`.                                                                                   |
| `profiles.rename` / `profiles.delete`         | Rename to `newcc.profiles.rename` / `newcc.profiles.delete`.                                                          |
| `profiles.soul.get` / `profiles.soul.set`     | Rename to `newcc.profiles.soul.get` / `newcc.profiles.soul.set`.                                                      |
| `profiles.export` / `profiles.import`         | Rename to `newcc.profiles.export` / `newcc.profiles.import`.                                                          |
| `profiles.active.get` / `profiles.active.set` | Rename to `newcc.profiles.active.get` / `newcc.profiles.active.set`.                                                  |
| `/profile` handoff RPC                        | Retain the existing context-package semantics and tests; it is not lightweight Bot messaging.                         |

The New CC-only handlers move to
`tui_gateway/methods_newcc_profiles.py`, with validation, atomic SOUL writes,
default-profile protection, export/import collision behavior, and the renamed
tests preserved. The Electron adapter must normalize the rich upstream list
response before any New CC consumer uses it.

## Mechanical verification

TDD began with:

```text
npx vitest run tests/unit/oria-core-reconciliation.test.ts
```

The RED run exited 1 because
`tools/verify-oria-core-reconciliation.mjs` did not exist. After implementing the
pure validator and CLI, the focused GREEN run was:

```text
npx vitest run tests/unit/oria-core-reconciliation.test.ts
Test Files  1 passed (1)
Tests       16 passed (16)
Duration    200ms (transform 36ms, setup 0ms, import 51ms, tests 5ms, environment 0ms)
```

Ledger coverage was then checked with:

```text
node tools/verify-oria-core-reconciliation.mjs \
  --manifest runtime/oria-core-localizations.json \
  --ledger docs/oria-core/2026-08-22-v0205-reconciliation.json
Hermes reconciliation verified: 150 entries
```

Every non-move `verification` reference exists in either the current localized
Hermes tree or the clean v0.20.5 target tree. Move rows instead name the exact
post-move authoritative command Task 4 must make runnable at the declared
destination. The verifier enforces the exact ledger and entry keys, safe
normalized relative paths, pinned commits, manifest reason identity,
disposition and destination rules, non-empty verification values, uniqueness,
and exact localization path-set equality.

The independent-review hardening round added negative cases for null and
changed carry-forward destinations, same-path moves, vendored/cross-boundary
adapter destinations, and incorrect Profile namespace destinations. Before the
validator change, 6 of 22 focused tests failed; after enforcing the exact
carry-forward path and the approved per-source move maps, all 22 passed in
180ms. Move-row evidence now targets the post-move contracts:
`npx vitest run tests/unit/oria-core-runtime-service.test.ts` for adapter moves and
`runtime/hermes-agent/scripts/run_tests.sh
tests/tui_gateway/test_newcc_profiles.py -q` for the Profile namespace move.
The adopted upstream Profile tests also use the Hermes `scripts/run_tests.sh`
runner rather than raw `pytest`.

## Original working-tree evidence not represented by the JSON ledger

Task 2 also observed original-main-worktree-only dirty evidence at these ten
paths. They are not extra ledger entries and were not copied or modified here.
Task 4 and final integration must explicitly inspect each one:

- `hermes_cli/inventory.py`
- `hermes_cli/model_management_api.py`
- `hermes_cli/models.py`
- `hermes_state.py`
- `tests/hermes_cli/test_inventory.py`
- `tests/hermes_cli/test_model_validation.py`
- `tests/test_hermes_state.py`
- `tests/test_tui_gateway_model_management.py`
- `tui_gateway/methods_session.py`
- `tests/tui_gateway/test_session_workspace_move.py`

No original working-tree file was changed, and the audit did not mutate
`HERMES_HOME`.

## 2026-08-22 Stage-0 fresh verification

Task 7 resolved the ledger verification references to existing v0.20.5 test
files, substituted the namespace-moved `test_newcc_profiles.py`, and added the
seven required resume/hidden, cron-scoping, and Bot/Profile-injection files.
The exact 91-file command, run from `runtime/hermes-agent`, was:

```bash
scripts/run_tests.sh \
  tests/agent/test_anthropic_adapter.py \
  tests/agent/test_bot_profile_prompt_isolation.py \
  tests/agent/test_credential_pool.py \
  tests/agent/test_profile_handoff.py \
  tests/agent/test_secret_scope.py \
  tests/agent/test_semantic_archive.py \
  tests/cli/test_cli_provider_resolution.py \
  tests/cli/test_cli_save_config_value.py \
  tests/cli/test_reasoning_command.py \
  tests/cron/test_cron_profile_isolation.py \
  tests/gateway/test_25107_stale_base_url_api_mode.py \
  tests/gateway/test_model_command_expensive_confirm.py \
  tests/gateway/test_model_picker_persist.py \
  tests/gateway/test_model_runtime_transaction.py \
  tests/gateway/test_model_switch_persistence.py \
  tests/gateway/test_pairing.py \
  tests/gateway/test_runtime_config_env_expansion.py \
  tests/gateway/test_session.py \
  tests/gateway/test_session_list_allowed_sources.py \
  tests/gateway/test_session_model_identity_repair.py \
  tests/gateway/test_session_model_override_persistence.py \
  tests/hermes_cli/test_25106_global_switch_persists_base_url_api_mode.py \
  tests/hermes_cli/test_api_key_providers.py \
  tests/hermes_cli/test_apply_model_switch_result_context.py \
  tests/hermes_cli/test_auth_codex_provider.py \
  tests/hermes_cli/test_auth_commands.py \
  tests/hermes_cli/test_auth_nous_provider.py \
  tests/hermes_cli/test_cli_global_model_switch_atomic.py \
  tests/hermes_cli/test_cli_model_once.py \
  tests/hermes_cli/test_cli_model_runtime_transaction.py \
  tests/hermes_cli/test_config.py \
  tests/hermes_cli/test_credential_lifecycle.py \
  tests/hermes_cli/test_dashboard_admin_endpoints.py \
  tests/hermes_cli/test_env_load_cache.py \
  tests/hermes_cli/test_fallback_cmd.py \
  tests/hermes_cli/test_inventory.py \
  tests/hermes_cli/test_model_provider_persistence.py \
  tests/hermes_cli/test_model_runtime_coordinator.py \
  tests/hermes_cli/test_non_ascii_credential.py \
  tests/hermes_cli/test_plugin_auxiliary_tasks.py \
  tests/hermes_cli/test_profile_export_credentials.py \
  tests/hermes_cli/test_profiles.py \
  tests/hermes_cli/test_projects_db.py \
  tests/hermes_cli/test_provider_auth_lifecycle.py \
  tests/hermes_cli/test_setup.py \
  tests/hermes_cli/test_setup_model_provider.py \
  tests/hermes_cli/test_terminal_menu_fallbacks.py \
  tests/hermes_cli/test_update_config_clears_custom_fields.py \
  tests/hermes_cli/test_user_providers_model_switch.py \
  tests/hermes_cli/test_web_oauth_dispatch.py \
  tests/hermes_cli/test_web_server.py \
  tests/hermes_cli/test_web_server_messaging_profiles.py \
  tests/hermes_cli/test_web_server_oauth_write.py \
  tests/hermes_state/test_resolve_resume_session_id.py \
  tests/hermes_state/test_session_hidden.py \
  tests/integration/test_semantic_archive_storage.py \
  tests/run_agent/test_model_runtime_transaction.py \
  tests/run_agent/test_switch_model_pool_reload_52727.py \
  tests/test_cron_manage_profile_scope.py \
  tests/test_hermes_profile_handoff.py \
  tests/test_hermes_state.py \
  tests/test_hermes_state_semantic_archive.py \
  tests/test_hermes_state_turn_queue.py \
  tests/test_model_runtime_cross_surface_contract.py \
  tests/test_provider_reference_fence.py \
  tests/test_tui_gateway_model_management.py \
  tests/test_tui_gateway_queue_on_busy.py \
  tests/test_tui_gateway_server.py \
  tests/test_tui_gateway_turn_queue.py \
  tests/tools/test_approval.py \
  tests/tools/test_approval_interrupt.py \
  tests/tools/test_bot_mode_probe.py \
  tests/tools/test_hermes_subprocess_env.py \
  tests/tui_gateway/test_approval_methods.py \
  tests/tui_gateway/test_change_watcher.py \
  tests/tui_gateway/test_compute_host_phase1.py \
  tests/tui_gateway/test_goal_command.py \
  tests/tui_gateway/test_make_agent_provider.py \
  tests/tui_gateway/test_messaging_management.py \
  tests/tui_gateway/test_model_runtime_transaction.py \
  tests/tui_gateway/test_newcc_profiles.py \
  tests/tui_gateway/test_profiles_list_preferred_session.py \
  tests/tui_gateway/test_profiles_list_worker_session.py \
  tests/tui_gateway/test_profiles_ui_meta_cas.py \
  tests/tui_gateway/test_project_tree.py \
  tests/tui_gateway/test_projects_rpc.py \
  tests/tui_gateway/test_protocol.py \
  tests/tui_gateway/test_session_db_ownership_teardown.py \
  tests/tui_gateway/test_session_hidden_rpc.py \
  tests/tui_gateway/test_session_resume_db_ownership.py \
  tests/tui_gateway/test_session_workspace_identity.py \
  -q
```

The first run exposed two direct Tasks 1–6 compatibility regressions: hidden
sessions were parsed but not forwarded to `list_sessions_rich`, and the new
request-wide Profile preflight replaced the established missing-resource 4064
from self-scoping tool RPCs with generic 4006. The repairs conditionally pass
`include_hidden` only when requested and preserve 4064 for the exact
missing-Profile error on the narrow set of resource-scoped handlers. Focused
regression runs passed 16 tests and then 8 tests. The final complete run exited
0 with **91 files, 3,063 tests passed, 0 failed, and 2 Darwin skips in 92.1s**.
The completeness fix then parameterized all 11 resource-scoped 4064 methods,
including `skills.manage` and `mcp.catalog`, retained two non-resource 4006
cases, and proved unknown methods still return -32601 before Profile lookup. A
mutation RED run failed only the removed `skills.manage` and `mcp.catalog`
allowlist entries; after restoration the focused file passed 77 tests. The
fresh complete fix-round run exited 0 with **91 files, 3,076 tests passed, 0
failed, and 2 Darwin skips in 89.8s**. The skips are the declared Windows-only
CI cases.

The final source and desktop gate also exited 0:

| Command                                        | Fresh result                                                                                                                    |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `npm run hermes:source:verify`                 | Hermes 0.20.5 / `fcbd1076a93841fa88855acce810e342a5b78101`; 10,017 files audited, 106 modified, 41 added, 0 deleted, 0 unlisted |
| eight-file Task 7 `npx vitest run ...` command | 8 files and 358 tests passed in 1.11s                                                                                           |
| `npm run typecheck`                            | exit 0                                                                                                                          |
| `npm run check:boundaries`                     | exit 0                                                                                                                          |
| `npm run verify:ipc`                           | exit 0; 573 preload and 585 main channels                                                                                       |
| reconciliation verifier shown above            | 150 entries verified                                                                                                            |
| `npm run build`                                | exit 0 in 13.4s; renderer asset budget and 20 KaTeX font assets verified                                                        |

Both standalone Python artifacts were freshly prepared with the plan's exact
npm commands and then verified:

| Target         | Python  | `treeSha256`                                                       | Binary identity |
| -------------- | ------- | ------------------------------------------------------------------ | --------------- |
| `darwin-arm64` | 3.13.15 | `218a3634a23edbcf3bbb24652adfc93dc95ba1902340dbbed599e88cb18e99ab` | Mach-O arm64    |
| `darwin-x64`   | 3.13.15 | `36261a589bef7d013f7b477318c0496247ed4c554bfa3952d8c0afddbb4b3286` | Mach-O x86_64   |

Preparation imports, standalone verifier children, and packaged import/version/
Gateway children now create their own temporary `HOME`, `HERMES_HOME`, XDG,
cache, and temporary directories inside the tool, enable supported safe-mode
plugin suppression, and remove the isolation root after success or failure.
Sentinel tests prove ambient home bytes and mtimes remain unchanged and both
cleanup paths run. The earlier Task 7 commands inherited ambient homes and were
therefore unsafe; no historical default-home mtime is attributed to them.

The first plain arm64 packaging prerequisite,
`npx electron-builder --mac dir --arm64 --publish never`, stopped before
packaging because its blanket dependency rebuild invoked `get-windows` through
node-gyp and the host has no registered Xcode Command Line Tools receipt. The
repository already carries target-specific prebuilt native binaries. The first
`npmRebuild=false` x64 bundle nevertheless left its selected `node-pty`
`spawn-helper` at mode 0644. The packaging path now includes a target-aware
electron-builder `afterPack` hook that selects the requested architecture,
makes the packaged helper executable, and rejects a non-matching Mach-O target.
Both safe local commands were rerun and produced real unsigned bundles without
publishing or notarization:

| Target         | electron-builder command                                                           | Verified bundle                |
| -------------- | ---------------------------------------------------------------------------------- | ------------------------------ |
| `darwin-arm64` | `npx electron-builder --mac dir --arm64 --publish never --config.npmRebuild=false` | `release/mac-arm64/New CC.app` |
| `darwin-x64`   | `npx electron-builder --mac dir --x64 --publish never --config.npmRebuild=false`   | `release/mac/New CC.app`       |

Both packaged helpers are mode 0755 and match their arm64/x86_64 Mach-O target.
The complete explicit `npm run verify:package-runtime -- --executable ...
--resources ...` commands passed for both bundles, including
`PACKAGED_NODE_PTY_OK TTY:true,true,true`, Tree-sitter, ClassicLevel, ASAR, and
dependency/OAuth boundary checks. `npm run verify:packaged-hermes-runtime --
--target darwin-arm64` and its `darwin-x64` counterpart also both exited 0 under
enforced internal isolation and verified Hermes 0.20.5 at the pinned commit.
Each app executable and bundled Python binary matched its declared Mach-O
architecture.

Finally, both exact Task 7 `rg` obsolete-identity/retired-RPC scans returned no
matches (exit 0), and the final source verifier again reported the complete
10,017-file clean inventory above. `git diff --check` is clean for the Task 7
change. The previously adjudicated full-upgrade-range exception remains limited
to trailing/EOF whitespace in 13 files proven byte-identical to pristine
upstream; no localization masks whitespace drift, and the narrowed fix range is
clean. Build outputs remain only in ignored
`out/`, `release/`, and `runtime/python/`; they are local verification
artifacts, are not release deliverables, and may be deleted after review.

## 2026-08-23 branch-integration verification

The final Bot foundation branch was merged with the earlier runtime branch that
preserved three additional old-base localization decisions (`hermes_cli/models.py`,
`tests/hermes_cli/test_model_validation.py`, and
`tests/tui_gateway/test_session_workspace_move.py`). The strict policy now
verifies 150 historical decisions into 147 current paths. The merged source
verifier passed with the 10,017-file / 106-modified / 41-added inventory above.

The canonical isolated Python gate reran the documented 91-file set plus the
three restored compatibility files and passed **94 files, 3,118 tests, 0
failed, and 2 declared Darwin skips** in 86.6 seconds. The merged application
gate also passed `npm test` with **627 root files / 8,589 tests** and **26
agent-core files / 203 tests**, followed by typecheck, module-boundary, IPC
contract (574 preload / 586 main), and production build verification.
