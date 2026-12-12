# 复现一次 CI 报表误判

[返回首页](../../../README.zh-CN.md) · [English](README.md) · [原始数据结果](result.json)

旧版汇总函数按消息到达顺序覆盖结果。`build-0069` 第 11 次失败后，早先第 3 次成功的消息才到，报表因此显示成功。重跑编号是字符串，比较 `"11"` 和 `"3"` 时还要先转成数字。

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
