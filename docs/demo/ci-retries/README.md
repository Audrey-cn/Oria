# Reproduce a false green CI report

[Back to Oria](../../../README.md) · [简体中文](README.zh-CN.md) · [Result data](result.json)

The original report kept the last message to arrive. On `build-0069`, attempt 11 failed before the success message from attempt 3 arrived. Attempt numbers come in as strings, so comparing `"11"` with `"3"` also requires a numeric conversion.

## build-0069

Run from the repository root with Python 3. This uses the saved functions and synthetic events offline. You can skip the desktop installation and model setup.

```sh
python3 -B docs/demo/ci-retries/explain.py
```

Attempt 11 arrives first. The success from attempt 3 arrives last. The [example](explain.py) passes the same events to both functions and prints the selected rows. It exits with a nonzero status if it cannot reproduce the false green or the fix disagrees with the expected row.

```text
Before  attempt 3  passed
After  attempt 11  failed
```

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

## Kernel comparison

Take a 200-row CSV. Keep the first row for each customer ID and preserve leading zeros. In the direct run the model read the table and wrote the rows back. With RPE, the model supplied the key column. The script supplied the paths and constraints, and the kernel processed the file locally. For MiMo, this step used 6,724 tokens directly and 166 with RPE. The direct result differed from the reference file. The RPE run passed its internal checks.

These are [historical RPE Harness 2.3.2 results](https://github.com/Audrey-cn/rpe-harness/blob/ba5e48ee65eed64d0e68757aecddde5586de0059/reports/v2.3.2/long-horizon-benchmark/README.md) from 2026-11-27. We selected the three runs using the same Chat API setup. Each row totals tokens and passes for the same model over seven paired steps covering SQLite export, CSV deduplication, CSV filtering, JSON patching, JSON minification, an environment file edit and a source conflict check. Model names link to per-step receipts.

| Model                                                                                                                                                                    | Direct tokens | RPE tokens | Steps passed (direct → RPE) |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------: | ---------: | --------------------------: |
| [MiMo v2.6 Pro](https://github.com/Audrey-cn/rpe-harness/blob/ba5e48ee65eed64d0e68757aecddde5586de0059/reports/v2.3.2/long-horizon-benchmark/results-mimo-v2.6-pro.json) |        33,819 |        727 |                       4 → 7 |
| [DeepSeek Chat](https://github.com/Audrey-cn/rpe-harness/blob/ba5e48ee65eed64d0e68757aecddde5586de0059/reports/v2.3.2/long-horizon-benchmark/results-deepseek-chat.json) |        23,119 |        494 |                       5 → 7 |
| [Qwen4 Max](https://github.com/Audrey-cn/rpe-harness/blob/ba5e48ee65eed64d0e68757aecddde5586de0059/reports/v2.3.2/long-horizon-benchmark/results.json)                   |        35,209 |        709 |                       5 → 7 |

The [benchmark script](https://github.com/Audrey-cn/rpe-harness/blob/ba5e48ee65eed64d0e68757aecddde5586de0059/scripts/long_horizon_benchmark.py) handles JSON minification and source conflicts locally on the RPE side, with no model call. The prompts and grading differ between paths. Several direct outputs use RPE files as references. The RPE checks use execution status, verification results or specific fields. Pass counts apply only to these checks. Three additional RPE-only steps are excluded. Other setups have different overheads. The [CLI run](https://github.com/Audrey-cn/rpe-harness/blob/ba5e48ee65eed64d0e68757aecddde5586de0059/reports/v2.3.2/long-horizon-benchmark/results-gpt-6.1-sol.json) includes startup prompts and used 33.4% fewer tokens with RPE.

We checked the published receipts without calling these models again. This kernel benchmark covers more operations than the desktop workflow exposes. It cannot predict project accuracy or session costs. The following offline checks measure separate effects. Their numbers cannot be added to the savings above.

## Log tokens

The [sampler](log_budget.py) turns the synthetic events into plain text with a job name, attempt number and status per line. It sends identical text through the [Oria Core terminal result policy](../../../runtime/oria-engine/gateway/session_oria_engineering.py) with default and strict thresholds of 100,000 and 4,000 characters. When the output is archived, the preview has a 1,500-character budget. The sampler checks the archive byte for byte and substitutes a fixed path for the temporary one. The [counter](log-budget.mjs) uses `js-tiktoken` with `o200k_base` on the text returned to the model, including preview instructions and the path.

| Log lines | Standard tokens | Strict tokens |  Saved |
| --------: | --------------: | ------------: | -----: |
|        20 |             220 |           220 |      0 |
|       200 |           2,200 |           601 |  1,599 |
|     2,000 |          22,000 |           601 | 21,399 |
|    10,000 |             601 |           601 |      0 |

This calls the [archive function](../../../runtime/oria-engine/tools/tool_result_storage.py) directly and counts a single tool result. A real terminal may truncate output earlier. Tokenizers, paths and log contents can change the count. Reading the archive later uses additional context. With the repository dependencies and engine virtual environment installed, compare against the [recorded counts](log-budget.json) from the repository root.

```sh
demo=docs/demo/ci-retries
node "$demo/log-budget.mjs" runtime/oria-engine/.venv/bin/python | diff -u "$demo/log-budget.json" -
```

## Parameter recall

The [40 paired cases](../../../tests/unit/rpe-reuse-evaluation.test.ts) call the same [matching code](../../../electron/modules/rpe-workflow/experience.ts) with an empty history and with synthetic receipts. Eight cases expect a hint. Four check CSV deduplication keys and the keep-first setting, and four check JSON formatting style. They include explicit requests, paraphrases and approved defaults.

| History            | Correct hints | Missed hints | Correctly withheld | False hints |
| ------------------ | ------------: | -----------: | -----------------: | ----------: |
| Empty              |             0 |            8 |                 32 |           0 |
| Synthetic receipts |             8 |            0 |                 32 |           0 |

The other 32 cases cover changed input structure, workspace or profile changes, expiry, withdrawal, new instructions and unavailable capabilities. The tests compare hints field by field without a model call. [CSV filter reuse](../../../tests/unit/rpe-filter-reuse.test.tsx) and [skill search](../../../tests/unit/plugin-skill-runtime.test.ts) have separate tests outside these 40 cases.

```sh
node_modules/.bin/vitest run tests/unit/rpe-reuse-evaluation.test.ts tests/unit/rpe-filter-reuse.test.tsx tests/unit/plugin-skill-runtime.test.ts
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
