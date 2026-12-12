# Reproduce a false green CI report

[Back to Oria](../../../README.md) · [简体中文](README.zh-CN.md) · [Result data](result.json)

The original report kept the last message to arrive. On `build-0069`, attempt 11 failed before the success message from attempt 3 arrived. Attempt numbers come in as strings, so comparing `"11"` with `"3"` also requires a numeric conversion.

## The actual patch

We copied [the original function](before.py) to `latest.py` in an isolated directory. Oria Core 0.22.7 called `mimo-v2.6-pro` with instructions to keep the highest numeric attempt per job, preserve the API and sort by job name. The model used `read_file` and `patch` on one file. It did not see the test data or run the acceptance checks. [The revised function](after.py) preserves its output.

```diff
--- before.py
+++ after.py
@@ -5,4 +5,6 @@
     by_job = {}
     for event in events:
-        by_job[event["job"]] = event
+        job = event["job"]
+        if job not in by_job or int(event["attempt"]) > int(by_job[job]["attempt"]):
+            by_job[job] = event
     return [by_job[job] for job in sorted(by_job)]
```

## Independent replay

[The fixture generator](replay.py) records the expected final row for each of 2,000 jobs before reordering events. Jobs have between 1 and 11 attempts. Mixed order sorts on a SHA-256 digest of job and attempt. Redelivery appends the first 1,000 mixed events. Repeated messages for the same job and attempt have identical contents.

| Order                 | Events | Stale attempts before | Missed failures before | False alarms before | Mismatched rows after |
| --------------------- | -----: | --------------------: | ---------------------: | ------------------: | --------------------: |
| Ordered               | 10,000 |                     0 |                      0 |                   0 |                     0 |
| Reverse               | 10,000 |                 1,600 |                     58 |                 270 |                     0 |
| Mixed                 | 10,000 |                 1,212 |                     41 |                 185 |                     0 |
| Mixed with redelivery | 11,000 |                 1,217 |                     39 |                 186 |                     0 |

An older attempt can have the same status, so these counts overlap. The four orders reuse one synthetic dataset. This measures the change to one program and cannot establish relative agent performance.

From the repository root, compare both versions offline with no key.

```sh
python3 -B docs/demo/ci-retries/replay.py --code-only
```

## From report to file

[The delivery script](verify_delivery.py) writes the corrected mixed results to a temporary workspace. It submits a fixed filter proposal to the bundled RPE Harness 2.3.2 Host, simulates confirmation of the reviewed digest and generation, then executes `status = failed` separately. The test harness supplies confirmation. Neither the desktop UI nor model approval is involved.

RPE wrote 87 data rows. An independent Python CSV reader checked the header, order and every value. The script checked the input and output hashes against the receipt and confirmed that changing one byte in an in-memory copy broke the match. The original file’s SHA-256 was

`dbf68ee5ca1d62a98b5971c3505b3cf84a7047594dada1daab5eaf2cb69f4e96`

On macOS or Linux with uv and a compatible Python installed, run from the repository root. Dependencies come from the [offline wheels](../../../runtime/rpe-wheels/README.md). An empty diff means the results matched.

```sh
demo=docs/demo/ci-retries
envdir="$(mktemp -d)"
uv venv --offline "$envdir/demo"
uv pip install --python "$envdir/demo/bin/python" --offline --no-index --find-links runtime/rpe-wheels --require-hashes -r runtime/rpe-wheels/requirements.txt
"$envdir/demo/bin/python" -B "$demo/replay.py" > "$envdir/result.json"
diff -u "$demo/result.json" "$envdir/result.json"
```

## Targeted regression run

On an Apple silicon Mac with Python 3.14.7 and Vitest 5.1.2, 144 tests across five Core files passed for strict editing, tool receipts, queued turns and scheduled redelivery. Another 222 passed across twelve desktop files covering workspaces, worktrees, code review, secret handling and RPE. These are selected automated checks on one machine.

To repeat in Bash or Zsh, start in the repository root with development dependencies and pytest installed in the engine virtual environment.

```sh
node_modules/.bin/vitest run tests/unit/{active-workspace-authority,agent-workspace-authority,managed-worktree-task-lifecycle,code-review-staged-preview,code-review-current-changes,connector-ipc-redaction,profile-secret-vault,secret-vault-service,rpe-delivery,rpe-review-freshness,rpe-workflow-ipc,rpe-workflow-service}.test.ts
(
  cd runtime/oria-engine
  .venv/bin/python -B -m pytest -q -p no:cacheprovider -o addopts='' tests/gateway/test_engineering_strict_mode.py tests/gateway/test_tool_effect_receipts.py tests/test_oria_core_state_turn_queue.py tests/cron/test_oria_redelivery.py tests/oria_core_cli/test_oria_redelivery_api.py
)
```
