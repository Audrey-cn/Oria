# 复现一次 CI 报表误判

[返回首页](../../../README.zh-CN.md) · [English](README.md) · [原始数据结果](result.json)

旧版汇总函数按消息到达顺序覆盖结果。`build-0069` 第 11 次失败后，早先第 3 次成功的消息才到，报表因此显示成功。重跑编号是字符串，比较 `"11"` 和 `"3"` 时还要先转成数字。

## build-0069

从仓库根目录运行。只需 Python 3，脚本读取随仓函数和模拟事件，不安装桌面、不访问模型服务。

```sh
python3 -B docs/demo/ci-retries/explain.py
```

第一条到达的是第 11 次的失败，最后一条是第 3 次的成功。[示例](explain.py)把同一批事件交给两个函数，打印它们各自选中的记录。如果没有重现漏报，或修复结果与独立预期不符，程序会以非零状态退出。

```text
Before  attempt 3  passed
After  attempt 11  failed
```

## 一次真实的代码修改

将[原函数](before.py)复制为隔离目录内的 `latest.py`，用仓库里的 Oria Core 0.22.7 调用 `mimo-v2.6-pro`。指令要求保留每个任务编号最大的尝试、按任务名排序、不改接口。模型使用 `read_file` 和 `patch` 修改一个文件。它没有看到测试数据或运行验收脚本。[修复后的函数](after.py)保留了这次运行的输出。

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

## 独立回放

[数据生成脚本](replay.py)先按编号生成 2,000 个任务及其预期结果，再改变事件抵达顺序。每个任务有 1 至 11 次尝试。混排按任务名和尝试编号的 SHA-256 排序，重复投递额外追加混排中的前 1,000 条。相同任务和编号的重复消息内容相同。

| 事件顺序       | 事件数 | 旧版选错尝试 | 旧版漏报失败 | 旧版误报失败 | 修复后整行不符 |
| -------------- | -----: | -----------: | -----------: | -----------: | -------------: |
| 顺序           | 10,000 |            0 |            0 |            0 |              0 |
| 逆序           | 10,000 |        1,600 |           58 |          270 |              0 |
| 混排           | 10,000 |        1,212 |           41 |          185 |              0 |
| 混排后重复投递 | 11,000 |        1,217 |           39 |          186 |              0 |

选错尝试有时仍会得到相同的成败状态，所以漏报、误报和选错次数不能相加。四种顺序来自同一组合成数据，衡量这一个补丁的效果，不能推算不同模型或产品的成功率。

在仓库根目录运行以下命令就能离线比较两份代码，无需密钥。

```sh
python3 -B docs/demo/ci-retries/replay.py --code-only
```

## 从报表到文件

[交付脚本](verify_delivery.py)将混排结果写入临时工作区，由随包 RPE Harness 2.3.2 的 Host 接收一份固定筛选提案。测试程序按提案摘要和版本模拟用户确认，再单独执行 `status = failed` 筛选。这里没有操作桌面按钮，也没有让模型代替用户确认。

RPE 实际写入了 87 条数据行。独立的 Python CSV 读取器核对表头、行序和每个值，再核对回执中的输入与输出散列。改动内存副本一个字节后，散列不再匹配。原始输出的 SHA-256 如下。

`dbf68ee5ca1d62a98b5971c3505b3cf84a7047594dada1daab5eaf2cb69f4e96`

已安装 uv 和兼容 Python 的 macOS 或 Linux 用户可以在仓库根目录运行以下命令。依赖来自[仓库里的离线包](../../../runtime/rpe-wheels/README.md)。`diff` 无输出表示与本次结果完全一致。

```sh
demo=docs/demo/ci-retries
envdir="$(mktemp -d)"
uv venv --offline "$envdir/demo"
uv pip install --python "$envdir/demo/bin/python" --offline --no-index --find-links runtime/rpe-wheels --require-hashes -r runtime/rpe-wheels/requirements.txt
"$envdir/demo/bin/python" -B "$demo/replay.py" > "$envdir/result.json"
diff -u "$demo/result.json" "$envdir/result.json"
```

## 内核对照

同一份 200 行 CSV，要按客户编号去重、保留首次出现的记录、保留编号开头的零。直接处理时，模型读完整张表并逐行输出。接入 RPE 时，模型只返回去重列名，脚本提供路径与约束，内核在本机处理。以 MiMo 为例，单这一步的用量为 6,724 和 166 Token。直接输出与参考文件不一致，RPE 通过了内核检查。

下表汇总 RPE Harness 2.3.2 于 2026-11-27 的[历史测试](https://github.com/Audrey-cn/rpe-harness/blob/ba5e48ee65eed64d0e68757aecddde5586de0059/reports/v2.3.2/long-horizon-benchmark/README.md)，仅选取三组使用相同 Chat API 流程的记录。每行是同一模型在七个可配对步骤中的总 Token 和通过数，依次为 SQLite 导出、CSV 去重、CSV 筛选、JSON 修改、JSON 压缩、环境配置修改和来源冲突检查。点击模型名可查看逐步回执。

| 模型                                                                                                                                                                     | 直接处理 | 使用 RPE | 通过步骤（直接 → RPE） |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------: | -------: | ---------------------: |
| [MiMo v2.6 Pro](https://github.com/Audrey-cn/rpe-harness/blob/ba5e48ee65eed64d0e68757aecddde5586de0059/reports/v2.3.2/long-horizon-benchmark/results-mimo-v2.6-pro.json) |   33,819 |      727 |                  4 → 7 |
| [DeepSeek Chat](https://github.com/Audrey-cn/rpe-harness/blob/ba5e48ee65eed64d0e68757aecddde5586de0059/reports/v2.3.2/long-horizon-benchmark/results-deepseek-chat.json) |   23,119 |      494 |                  5 → 7 |
| [Qwen4 Max](https://github.com/Audrey-cn/rpe-harness/blob/ba5e48ee65eed64d0e68757aecddde5586de0059/reports/v2.3.2/long-horizon-benchmark/results.json)                   |   35,209 |      709 |                  5 → 7 |

[对照脚本](https://github.com/Audrey-cn/rpe-harness/blob/ba5e48ee65eed64d0e68757aecddde5586de0059/scripts/long_horizon_benchmark.py)在 RPE 侧用本地代码完成 JSON 压缩和来源冲突检查，这两步无需模型。两侧采用各自的提示与判定，直接输出多处以 RPE 文件为参考，RPE 侧检查执行状态、校验结果或特定字段。因此，通过数只表示满足该脚本的要求。最后三项检查只在 RPE 一侧运行，未计入对照。其他调用方式的开销差异很大，例如[带 CLI 的记录](https://github.com/Audrey-cn/rpe-harness/blob/ba5e48ee65eed64d0e68757aecddde5586de0059/reports/v2.3.2/long-horizon-benchmark/results-gpt-6.1-sol.json)含启动提示词，同口径减少约 33.4%。

这里复核了公开回执，未重新调用这些模型。内核测试的任务范围比桌面端入口更广，不能由此推算 Oria 的项目准确率或整段对话费用。下方三个独立实验可在本仓库离线复查，数值不可与上表叠加。

## 日志开销

[采样脚本](log_budget.py)用同一组模拟构建事件生成纯文本，每行只含任务名、尝试编号和状态。把同一段文本交给 [Oria Core 的终端结果策略](../../../runtime/oria-engine/gateway/session_oria_engineering.py)，对比默认阈值 100,000 字符和工程严格模式阈值 4,000 字符。归档时保留 1,500 字符的预览预算，逐字节核对本地副本，并把随机目录统一替换为固定路径。然后用 [js-tiktoken 的 o200k_base 编码](log-budget.mjs)统计返回给模型的文本，包含预览说明和路径。

| 日志行数 | 默认 Token | 严格模式 Token |   减少 |
| -------: | ---------: | -------------: | -----: |
|       20 |        220 |            220 |      0 |
|      200 |      2,200 |            601 |  1,599 |
|    2,000 |     22,000 |            601 | 21,399 |
|   10,000 |        601 |            601 |      0 |

本实验直接调用[归档函数](../../../runtime/oria-engine/tools/tool_result_storage.py)，只统计一次工具结果。真实终端可能先截断输出，其他分词器、路径和日志内容也会影响数字。回读完整日志会额外占用上下文。已安装仓库依赖和引擎虚拟环境后，在仓库根目录运行并对比[原始计数](log-budget.json)。

```sh
demo=docs/demo/ci-retries
node "$demo/log-budget.mjs" runtime/oria-engine/.venv/bin/python | diff -u "$demo/log-budget.json" -
```

## 复用命中

[40 组请求](../../../tests/unit/rpe-reuse-evaluation.test.ts)分别在空历史和带模拟回执的历史下调用同一套[匹配代码](../../../electron/modules/rpe-workflow/experience.ts)。8 组应返回参数，其中 4 组取回 CSV 去重列和保留首行的设置，4 组取回 JSON 格式化样式。用例包含明确复用、同义改写和已批准的默认值。

| 历史     | 正确提示 | 漏提示 | 正确不提示 | 错误提示 |
| -------- | -------: | -----: | ---------: | -------: |
| 空历史   |        0 |      8 |         32 |        0 |
| 模拟回执 |        8 |      0 |         32 |        0 |

32 组应当保持空白的请求覆盖表头或结构变化、跨工作区或配置、过期、撤回、更改要求和能力不可用等情况。测试逐字段核对参数提示，未调用模型执行任务。[CSV 筛选](../../../tests/unit/rpe-filter-reuse.test.tsx)和[技能检索](../../../tests/unit/plugin-skill-runtime.test.ts)另行测试，均未计入这 40 组。

```sh
node_modules/.bin/vitest run tests/unit/rpe-reuse-evaluation.test.ts tests/unit/rpe-filter-reuse.test.tsx tests/unit/plugin-skill-runtime.test.ts
```

## 专项回归

本次在 Apple 芯片 Mac 上使用 Python 3.14.7、Vitest 5.1.2，针对这版首页介绍的机制运行了以下测试。5 个 Oria Core 测试文件共 144 项通过，覆盖严格编辑、工具回执、下一轮队列和定时补投。12 个桌面测试文件共 222 项通过，覆盖工作区、工作树、代码审查、凭据脱敏和 RPE。测试范围仅限下方文件，不代表全平台、全量或真人验收。

有本地开发依赖和已安装 pytest 的引擎虚拟环境时，从仓库根目录用 Bash 或 Zsh 复跑。

```sh
node_modules/.bin/vitest run tests/unit/{active-workspace-authority,agent-workspace-authority,managed-worktree-task-lifecycle,code-review-staged-preview,code-review-current-changes,connector-ipc-redaction,profile-secret-vault,secret-vault-service,rpe-delivery,rpe-review-freshness,rpe-workflow-ipc,rpe-workflow-service}.test.ts
(
  cd runtime/oria-engine
  .venv/bin/python -B -m pytest -q -p no:cacheprovider -o addopts='' tests/gateway/test_engineering_strict_mode.py tests/gateway/test_tool_effect_receipts.py tests/test_oria_core_state_turn_queue.py tests/cron/test_oria_redelivery.py tests/oria_core_cli/test_oria_redelivery_api.py
)
```
