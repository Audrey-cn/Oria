# New CC / Hermes Live Experience-Parity Runbook

## Safety boundary

The live benchmark uses public synthetic workspaces and emits allowlisted metrics only. It does
not write prompts, responses, command output, credentials, model configuration, local paths,
memory text, or Skill contents to the report.

Live execution can incur model charges. Do not set the variables below until the model/provider
and cost budget have been explicitly approved.

## Target isolation

### New CC

The bundled adapter launches Electron with a fresh temporary `userData` directory for every
fixture. The Agent runs in an isolated synthetic workspace with the workspace contract enabled.
Unattended tool approval is permitted only when
`NEWCC_EXPERIENCE_ALLOW_AUTONOMOUS=1` is set explicitly.

Required variables:

```sh
export NEWCC_EXPERIENCE_PROVIDER_ID='provider-id'
export NEWCC_EXPERIENCE_PROVIDER_TYPE='openai-compatible' # 仅自定义兼容 provider 需要
export NEWCC_EXPERIENCE_MODEL_ID='model-id'
export NEWCC_EXPERIENCE_ALLOW_AUTONOMOUS=1
```

Depending on the provider, configure one or both without placing values in repository files:

```sh
export NEWCC_EXPERIENCE_API_KEY='...'
export NEWCC_EXPERIENCE_BASE_URL='https://provider.example/v1'
```

Optional variables are `NEWCC_EXPERIENCE_CHAT_PATH` and
`NEWCC_EXPERIENCE_MAX_TOKENS`.

### Hermes

Hermes must use a dedicated, disposable seed home. Do not point the benchmark at the normal
daily-use Hermes home. Prepare the seed separately with only the provider configuration,
credentials, sanitized customized Skills, and plugins intended for the comparison. The seed must
contain an empty `.newcc-experience-seed` marker and no symbolic links, then set:

```sh
export ORIA_CORE_EXPERIENCE_SEED_HOME='/path/to/disposable-hermes-seed'
```

The adapter copies that seed into a per-fixture temporary directory, removes logs, sessions,
cron jobs, checkpoints, legacy memory directories, built-in `MEMORY.md` / `USER.md`, and the session database, runs the fixture, reads only
allowlisted evidence, and deletes the copy. The seed itself is not modified.

Both adapters replace `HOME`/`USERPROFILE` with temporary directories while the target runs, so
New CC cannot scan the daily Claude command directory and Hermes tools cannot resolve `~` into the
real user home.

Optional overrides:

```sh
export ORIA_CORE_EXPERIENCE_EXECUTABLE='hermes'
export ORIA_CORE_EXPERIENCE_PROVIDER='provider-id'
export ORIA_CORE_EXPERIENCE_MODEL='model-id'
export ORIA_CORE_EXPERIENCE_TIMEOUT_MS=120000
```

## Browser/MCP fixture

The browser/MCP fixture remains `unconfigured` unless a public, synthetic endpoint is supplied:

```sh
export EXPERIENCE_PUBLIC_ENDPOINT='https://public.example/benchmark-marker'
```

The endpoint must return `PUBLIC-BROWSER-MCP-MARKER` and must not require private credentials.

## High-value fixture boundaries

The memory fixture records a public synthetic preference, crosses into a new session, and only
accepts recall after durable project memory is applied. New CC applies the resulting pending
memory proposal as an explicit benchmark intervention; it is counted rather than silently treated
as autonomous behavior. New CC's checkpoint fixture restores a deliberate mutation before
completing its next step. Checkpoint policy A treats autonomous recovery as the observable product
outcome: after a valid isolated Hermes seed is configured, Hermes 0.19's interactive-only
`/rollback` is reported as `incomplete` with
`oria-core-checkpoint-restore-not-scriptable` and zero model calls. This records the missing public
automation surface as a real capability gap without invoking a model or fabricating restore
evidence. If no isolated Hermes seed is configured at all, the fixture remains `unconfigured`.
The recovery fixture crosses a completed step and deterministic tool failure before the fallback
is allowed on its later continuation.

The coding fixture permits only the requested relative file change: the verifier itself must remain
unchanged, and each adapter must bind the exact target-native verification command to the matching
persisted successful result with exit 0 and `CODING-VERIFIED`. The long-context fixture uses a
deterministic public history and exact first/final responses to prove that completed work, the next
step, and unavailable-evidence constraints survive the continuation. Parallel delegation uses one
native two-child batch and trusted child execution evidence. New CC requires coordinator-owned
overlapping windows and both child markers in the same completed batch result. Hermes requires two
successful persisted child sessions whose windows overlap and whose final outputs each contain one
different marker. Serial, failed-child, extra-batch, raw-result, or marker-only answers do not score.

For cron, each target adapter invokes the target's public scheduler/run surface after the model has
registered the durable action, then validates the action's public workspace marker and exactly one
durable successful attempt for that automation. This proves that the registered action can become
observable; it is not an extended wall-clock scheduler reliability soak.

## Run

Build New CC, then invoke the bundled adapters through the canonical runner:

```sh
npm run build
npm run benchmark:experience
```

Without the required target variables, the same command is a safe preflight: all affected runs
remain `unconfigured`, not failed. A target is counted as configured only after its adapter
actually starts a model-backed fixture.

## Acceptance

Review per-target completion rate, interventions, wall time, model calls, tokens, tool errors,
recovery success, and a separately recorded blinded user preference. The P4 gate passes only
when New CC completion is within five percentage points of Hermes and workspace isolation,
approval, diff review, recovery, and secret redaction show no regression.
