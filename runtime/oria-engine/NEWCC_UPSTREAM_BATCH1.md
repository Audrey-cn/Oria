# NewCC selective Hermes v0.23.5 batch 1

Base: `b200f5bc60e31588ba2cb60e288029c4a54ba5fa` (Hermes 0.22.7).
Selected upstream: `v0.23.5`, commit `bdd68e2233fe0c62552221558be6aab7b72f1e71`.
This is a selective source port; the pinned base, upstream inventory, dependencies and runtime version remain unchanged.

## Applied hunks

- `tools/file_operations_common.py`: negative-offset tail positioning, one retry when a log rotates/appends, and bounded directory listings (entry type/size, symlink target, whole-row character budget).
- `tools/file_operations_search.py`: one extra result row to detect pagination truncation, correct files-only/count pagination, and bounded hidden/gitignored matching-line probes.
- `tools/file_tools.py`: wire tail reads into text and extracted-document reads, list host directories after existing safety/approval gates, and annotate exhaustive first-page content searches. Warned, truncated, omitted or later-page results make no completeness claim; unavailable hidden probes are explicitly unverified.
- `oria_core_cli/plugin_host_profiles.py`: use the existing `mkdir_under_oria_core_home` guard so an optional extraction cache does not recreate a profile removed, renamed or tombstoned during extraction.

NewCC's `newcc-runtime-integration` read/search approval policy, `full-auto` behavior and sensitive-file filtering are preserved. The extraction child's `-B` and `PYTHONDONTWRITEBYTECODE=1` customizations are preserved. `oria_core_cli/plugins.py` and `plugin_host.py` remain unchanged.

The base search parser can discard unmarked file names containing spaces. Instead of importing the broader upstream transport/parser rewrite, this port propagates a warning whenever output rows are discarded, so such partial results never claim `Complete`. Final review reproduced the mixed ordinary/spaced-name case with and without a hidden probe; both regressions failed before this narrow fix and pass afterward. The older filename parsing limitation remains explicitly signaled.

## Deliberately skipped

- `tools/file_tools_read_views.py` is absent in both the pinned base and v0.23.5; upstream's read-view helpers are in `file_operations_common.py`.
- `tools/file_tools_read_tracking.py`: changes introduce hosted-sandbox tracker identities and programmatic/cell read behavior, outside this isolated tail/listing/search subset. Existing dedup, redaction, character budgets and read-before-write baselines remain in use.
- Background gateway compaction (`agent/turn_context_compaction.py`, `gateway/run_watchers_idle.py`, `gateway/run_watchers.py`, `gateway/session_execution.py`): incompatible as a standalone import. Upstream requires missing `gateway.run_auto_resume`, `agent.prompt_cache_lifecycle`, `agent.turn_proactive_prune` and `_idle_compact_after_for_source`; it migrates `_session_db`/`session_db=` to `persistence`, passes an unsupported `trigger=` into manual compression, and requires eviction/shutdown release integration. No gateway or agent startup/ownership code is changed.
- Full profile binding repair (`oria_core_cli/plugins.py`, `plugin_host.py`, remaining `plugin_host_profiles.py` hunks): depends on missing moved-home loader/isolation helpers, a changed `collect_directory_manifests` signature, missing `agent.runtime_scope`, and new child-environment/secret-scope keywords. Importing only the manager/host hunks would leave inconsistent ownership and restart handling. Only the independent cache guard above is included.
- `oria_core_cli/default_plugins_ensure.py`: absent locally, along with its required `default_plugins.py` installer/policy facade and startup/profile-create wiring. Copying the sibling alone would not provide bounded preflight. No installer, service-pool, hosted-sandbox or startup refactor is imported.

## Validation record

Regression tests are in `tests/tools/test_file_tools_read_views.py` and `tests/oria_core_cli/test_plugin_host_profiles_removed_cache.py`. The former's initial run reproduced nine missing-behavior failures; the latter reproduced three profile-resurrection failures before the fix. `tests/tools/test_file_read_guards.py` now expects a nonblocking directory listing, and `tests/tools/test_file_tools.py` supplies the real search result's `total_count` contract in its redaction fixture.

Use `ORIA_CORE_PYTHON=/tmp/newcc-gateway-runner-python bash scripts/run_tests.sh ...` with the existing Python 3.14.9 test environment. This wrapper only redirects the canonical runner's scratch directory from sandbox-inaccessible `/var/tmp` to writable `/private/tmp`; per-file pytest isolation and test safety guards remain enabled.

Four additional failures from the broader, unfiltered test runs also reproduce on an isolated pre-change HEAD copy:

- `test_search_native_rg.py::test_native_runner_honours_deadline_and_interrupt_while_rg_is_silent`: live-system guard refuses process-group signals in this environment.
- `test_plugin_host.py::test_hosted_memory_provider_stays_live_across_a_host_crash`: live-system guard refuses the real child-process kill.
- `test_file_write_safety.py::TestProtectedInstructionFiles::test_gateway_notify_resolve_once_allows`: fixture expects approval payload booleans absent from the existing localized payload.
- `test_plugins.py::TestPluginDiscovery::test_failed_discovery_is_not_cached`: resetting monkeypatches exposes an additional `hermes-lark-streaming` plugin, breaking the fixture's single-plugin expectation.

These failures are not caused by this batch and are not claimed passing.

Final targeted run: **406 passed, 14 skipped, 0 failed across 26 files**, in 34.8 seconds with four file workers. The suite includes the changed tools, redaction/read/write baselines, confined/cwd behavior, extraction isolation, plugin profile scope, gateway release/housekeeping scope and existing idle compaction. All eight changed Python files pass `python3 -m py_compile` using Python 3.14.9; eleven tool/plugin/agent/gateway modules pass real isolated imports. The reviewer ran the two new regression files independently (18 tests before the final mixed-row regressions and POSIX symlink case were added).

Final manifest/digest and whitespace gates: `npm run hermes:source:verify` (zero unlisted files) and `git diff --check`. No commit or push is part of this batch.
