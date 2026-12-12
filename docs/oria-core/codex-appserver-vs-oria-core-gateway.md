# Codex App-Server vs Hermes TUI Gateway 协议对照表

> 状态：**参考基准文档**（2026-08-21 首次编制，2026-08-23 更新 Codex 基线）。本文回答"Codex 开源 harness
> 是否更适合做 New CC 核心"决策中的协议层事实核查，并给出可吸纳清单。
> 上位决策见 [ADR-0010](../decisions/0010-oria-core-first-agent-runtime.md)：
> Hermes 为唯一生产 Agent 权威，Codex 不进入运行时。
>
> ## 证据基线
>
> | 侧               | 版本                              | 证据位置                                                              |
> | ---------------- | --------------------------------- | --------------------------------------------------------------------- |
> | Hermes gateway   | 快照 0.20.0 @ `fafbdd25`          | `runtime/hermes-agent/tui_gateway/`（本仓库内）                       |
> | Codex app-server | `main` @ `8e649e3a`（2026-08-22） | `references/codex-source/codex-rs/app-server/README.md`（gitignored） |
>
> 两侧上游都在快速演进：Hermes 侧行号基于 0.20.0 快照；Codex 侧协议以
> `codex app-server generate-ts` 生成物为准（README 明示每版本可能变化）。
> 复核时先重新拉取基线，不要直接信任本文行号。

---

## 0. 结论（TL;DR）

1. **不换核心。** 两者协议同构（JSON-RPC 2.0 over stdio NDJSON），但 Codex
   harness 的能力面（skills/记忆/委派/cron/语义归档/消息平台）覆盖不了 New CC
   的行为基准；官方亦明示开源层不含模型接入。ADR-0010 结论不变。
2. **大量吸纳。** Codex 在**协议工程**上明显更成熟：强制握手与能力协商、
   机器生成的 schema、类型化错误枚举、服务端请求式审批、背压控制。这五项是
   Hermes gateway 当前的短板，全部可以在不改 Hermes 语义的前提下吸收为
   New CC 壳层契约或上游特性请求。清单见 §12。

---

## 1. 传输层与分帧

| 维度       | Hermes `tui_gateway`                                                                         | Codex `app-server`                                                                                 |
| ---------- | -------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| 协议       | JSON-RPC 2.0，帧内**带** `"jsonrpc":"2.0"`                                                   | JSON-RPC 2.0，帧内**省略** `"jsonrpc":"2.0"`（README 明示）                                        |
| stdio 分帧 | newline-delimited JSON（写后 flush；`transport.py` StdioTransport）                          | newline-delimited JSON（JSONL），默认传输                                                          |
| 其它传输   | WebSocket（`tui_gateway/ws.py`，同一 dispatcher 复用）                                       | websocket / unix socket / off（均标注实验或控制面用途）                                            |
| 背压       | 无显式准入控制；仅有 flush 开关与 peer-gone errno 区分（`transport.py` `_PEER_GONE_ERRNOS`） | 有界队列；入口饱和时拒绝请求，错误码 `-32001` "Server overloaded; retry later"，要求客户端指数退避 |
| 事件封装   | 统一包一层：`{jsonrpc, method:"event", params:{type, payload}}`（`entry.py:434`）            | 事件即方法名直发：`{method:"item/agentMessage/delta", params:{...}}`，可按方法名订阅/退订          |

**要点**：两者都是 NDJSON，Electron 现有 stdio 桥接对双方同构。差异在事件
封装（Hermes 单一 `event` 信封 vs Codex 方法名即事件名）与背压（Codex 有、
Hermes 无）。

## 2. 连接生命周期与握手

| 维度         | Hermes                                                                                                  | Codex                                                                                                                                                                   |
| ------------ | ------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 握手方向     | **服务端单向**：启动完成即发 `gateway.ready` 事件（`entry.py:438`），payload 仅 `{skin, change_events}` | **双向强制**：客户端必须先发 `initialize` 请求（带 `clientInfo`），再发 `initialized` 通知；此前任何请求被拒                                                            |
| 能力协商     | 无（无版本交换、无 capabilities 字段）                                                                  | `capabilities`：`experimentalApi`、`optOutNotificationMethods`（按方法名退订通知）、MCP extensions（`openai/form`、`io.modelcontextprotocol/ui`）、`requestAttestation` |
| 未初始化防护 | 无此概念                                                                                                | "Not initialized" / "Already initialized" 错误                                                                                                                          |
| 就绪信号     | `gateway.ready`（ADR-0010 的应用就绪判据）                                                              | `initialize` 响应（返回 user agent、`codexHome`、平台信息）                                                                                                             |

**要点**：这是最大差距。Hermes gateway 对客户端零假设也零约束——New CC
壳层与 gateway 的耦合完全靠快照版本锁死来保证（与
`2026-08-20-update-and-local-modification-policy.md` 一致）。Codex 的
initialize 握手让协议演进可以按能力位协商，值得作为上游特性请求提出。

## 3. 会话 / 线程模型

| 维度      | Hermes                                                                                                               | Codex                                                                                                                  |
| --------- | -------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| 顶层原语  | session（`session.info` / `session.list` / `session.active_list`）                                                   | **Thread → Turn → Item** 三级显式原语（README "Core Primitives"）                                                      |
| 创建      | 隐式（首次 prompt 建会话）                                                                                           | `thread/start`（+ `thread/started` 通知）；支持 `ephemeral` 内存态线程                                                 |
| 恢复      | `session.resume`（`methods_session.py:576`）                                                                         | `thread/resume`；冷恢复重放 `thread/tokenUsage/updated`；支持分页历史（`excludeTurns` + `thread/turns/list` 游标分页） |
| 分支      | `session.branch`                                                                                                     | `thread/fork`（可带 `lastTurnId`/`beforeTurnId` 边界；源线程进行中时先按中断快照）                                     |
| 持久化    | SQLite：`HERMES_HOME/state.db`（`hermes_state.py:336`）+ 语义归档（`session.semantic_archive.*`，New CC 独有依赖面） | rollout 文件 + sqlite state DB；`thread/archive`/`unarchive`/`delete`；分页线程单写者锁（冲突 `-32600`）               |
| 排队      | 持久 turn 队列 `session.queue.*`（add/move/pause/resume/send_now，ADR-0012）                                         | `thread/queue/*`（add/list/update/delete/reorder/start，FIFO 自动提交）                                                |
| 目标      | goal 控件（composer 层，见 desktop-parity-map）                                                                      | `thread/goal/set                                                                                                       | get | clear`（+ `thread/goal/updated | cleared` 通知） |
| 压缩      | `session.compress`                                                                                                   | `thread/compact/start`（进度走标准 turn/item 通知；产物为 `contextCompaction` item）                                   |
| 改名/归档 | `session.title`                                                                                                      | `thread/name/set`、sections（`threadSection/*`）、projects（`project/*`，SQLite 支撑）                                 |

**要点**：会话生命周期两者对等，且持久队列、goal、压缩、steer 全部撞型——
说明 TRACKER 的 KUN 对照（23/23）所覆盖的能力域确实是行业收敛面，不是
Hermes 独有发明。Codex 多出的是**分页历史、fork、sections/projects、
ephemeral 线程**这些"会话管理产品化"能力；Hermes 多出的是**语义归档**。

## 4. Turn 与流式事件

| 维度      | Hermes                                                                                                                     | Codex                                                                                                                         |
| --------- | -------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| turn 边界 | `turn.start` / `message.complete` / `turn.error`（`server.py:1802`）                                                       | `turn/started` → item 流 → `turn/completed`（终态三值：`completed`/`interrupted`/`failed`）                                   |
| 文本增量  | `message.start` → `message.delta` / `message.interim` → `message.complete`                                                 | `item/agentMessage/delta`（按 `itemId` 拼接）                                                                                 |
| 思考流    | `thinking.delta`、`reasoning.delta`、`reasoning.available`                                                                 | `item/reasoning/summaryTextDelta` / `summaryPartAdded` / `textDelta`（`summaryIndex` 分段）                                   |
| 工具事件  | `tool.start` / `tool.started` / `tool.generating` / `tool.output_risk` / `tool.complete`；终端输出 `agent.terminal.output` | item 生命周期统一：`item/started` → 逐类 delta（`commandExecution/outputDelta`、`fileChange/patchUpdated`）→ `item/completed` |
| 聚合 diff | （New CC 壳层 change-tracker 自研）                                                                                        | `turn/diff/updated`：turn 级聚合 unified diff，每个 fileChange 后快照                                                         |
| 计划      | （无对应 gateway 事件）                                                                                                    | `turn/plan/updated`（`{step,status}` 列表）                                                                                   |
| 用量      | `session.usage`、`usage.bars`                                                                                              | `thread/tokenUsage/updated`（累计、持久、可重放）                                                                             |
| 中途插话  | `session.steer`（+ `subagent.steer`）                                                                                      | `turn/steer`（review/manual-compact turn 拒收）                                                                               |
| 打断      | （`subagent.interrupt` 等；turn 打断走 interrupt 标志位）                                                                  | `turn/interrupt` → 终态 `interrupted`                                                                                         |

**要点**：Codex 的"一切皆 item + 统一生命周期（started→deltas→completed）"
比 Hermes 按事件类型平铺更规整，渲染端状态机更简单。`turn/diff/updated`
与 New CC change-tracker 的目标完全一致，可作为事件契约的对标基线。

## 5. 审批（human-in-the-loop）

| 维度     | Hermes                                                                               | Codex                                                                                                                                               |
| -------- | ------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| 请求方向 | **事件驱动**：服务端发 `approval.request` 事件（`server.py:1924-1943`）              | **服务端→客户端 RPC 请求**：`item/commandExecution/requestApproval`、`item/fileChange/requestApproval` 等（有 JSON-RPC id，客户端必须应答）         |
| 应答通道 | 客户端调 `approval.respond` 方法（`methods_prompt.py:989`）                          | 直接对该请求回 `{decision}`：`accept` / `acceptForSession` / `acceptWithExecpolicyAmendment` / `applyNetworkPolicyAmendment` / `decline` / `cancel` |
| 解决确认 | `approval.resolved` 事件（`server.py:1946`）                                         | `serverRequest/resolved` 通知，**turn start/complete/interrupt 时兜底清理**悬挂请求                                                                 |
| 关联键   | session id                                                                           | `threadId` + `turnId` + `itemId`                                                                                                                    |
| 特殊通道 | `clarify.request`/`clarify.respond`、`sudo.request`/`sudo.respond`、`secret.request` | `item/tool/requestUserInput`（`isBlocking`）、`item/permissions/requestApproval`（授权子集 + `scope: turn                                           | session`）、MCP elicitation（form/url）、`attestation/generate`、`currentTime/read` |

**要点**：Codex 用"服务端发起的请求"而非"事件+回传方法"表达审批，天然带
请求 id、超时语义和生命周期清理（`serverRequest/resolved` 在 turn 边界兜底）。
Hermes 的事件+方法分离依赖壳层自己做关联和孤儿清理。**这是壳层最值得补的
一课**：New CC 桥接层应显式实现"turn 终态即清扫悬挂审批"的兜底，无论
Hermes 上游是否跟进。

## 6. 终态与错误语义

| 维度        | Hermes                                                                                              | Codex                                                                                                                                                                                                                           |
| ----------- | --------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 终态集合    | `complete` / `interrupted` / `error`（`server.py:1801-1812`）                                       | `completed` / `interrupted` / `failed`                                                                                                                                                                                          |
| fail-closed | **有**：未知/缺失 status 一律映射 `error`（`server.py:1805-1812`），符合 ADR-0010"崩溃永不伪装成功" | 失败 turn 携带 `{error:{message, codexErrorInfo?, additionalDetails?}}`；mid-turn 另有 `error` 通知先行                                                                                                                         |
| 错误分类    | 自由文本 message（`turn.error` → `message.complete` with `status:"error"`）                         | **类型化枚举** `codexErrorInfo`：`ContextWindowExceeded`、`SessionBudgetExceeded`、`UsageLimitExceeded`、`HttpConnectionFailed{httpStatusCode}`、`ResponseStreamDisconnected{...}`、`SandboxError`、`ActiveTurnNotSteerable` 等 |
| 修复闸      | New CC 壳层 `OriaEngineRepair`（doctor + crash forensics）                                          | 无对应（错误分类足够细，客户端自行决策重试）                                                                                                                                                                                    |

**要点**：两者的安全底线一致（失败就是失败）。差距在错误的**可机读性**：
Codex 的错误枚举让壳层可以做"上下文超限→自动压缩重试"、"限流→退避"这类
策略化响应，而 Hermes 的文本 message 只能靠壳层正则/启发式。

## 7. 子代理 / 委派

| 维度   | Hermes                                                                                                                                                                                                            | Codex                                                                                                                                                                     |
| ------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 事件面 | `subagent.start` / `subagent.text` / `subagent.thinking` / `subagent.tool` / `subagent.complete`；控制：`subagent.interrupt` / `subagent.steer` / `delegation.pause` / `delegation.status`；树视图 `spawn_tree.*` | `collabToolCall` item（`spawn_agent` / `send_input` / `resume_agent` / `wait` / `close_agent`）；子线程经 `thread/list` 的 `parentThreadId` / `ancestorThreadId` 过滤枚举 |
| 模型   | 扁平流式事件 + 树持久化                                                                                                                                                                                           | 子代理 = 子 thread，复用全部 thread/turn/item 协议                                                                                                                        |

**要点**：Codex 把子代理统一为"子线程"，协议零新增；Hermes 用专用事件族。
对 New CC 无迁移含义（ADR-0010 下委派语义归 Hermes），但"子代理复用主协议"
是更省的长期设计。

## 8. 方法/事件面规模（快照统计）

|                    | Hermes（0.20.0 快照 grep）                                                                                                                                                                                     | Codex（README + generate-ts 口径）                                                                                                                                                                                                                                       |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 客户端→服务端方法  | ~200 个 `@method` 注册                                                                                                                                                                                         | ~150+ 方法（大量标 experimental / under-development）                                                                                                                                                                                                                    |
| 服务端→客户端事件  | 100+ 事件类型（统一 `event` 信封）                                                                                                                                                                             | ~60 类型化通知 + 若干服务端发起的请求                                                                                                                                                                                                                                    |
| 独有面（对方没有） | 语音（`voice.*`/`wake.*`）、消息平台（`messaging.*`/`pairing.*`）、`cron.manage`、`pet.*`、`billing.*`、`profiles.*`（灵魂/手递手 `session.handoff.*`）、MoA（`moa.*`）、语义归档、TUI 显示控制（`display.*`） | fs/_（宿主文件操作）、process/_（沙箱外进程）、`command/exec`、`model/list`、skills/hooks/plugins/marketplace、远程 environment、realtime 语音、remoteControl、`externalAgentConfig`（从 Claude Code 等迁移）、`configRequirements`（MDM）、dynamicTools（客户端供工具） |

**要点**：两者的"独有面"恰好说明定位差异——Hermes 是**个人知识工作
操作系统**（语音/消息/日程/宠物/计费都在），Codex 是**编程 agent 平台**
（文件系统面、插件市场、企业管控、IDE 集成）。这直接支撑 §0 的结论：
Codex 替换 Hermes 会丢掉 New CC 行为基准的大半能力域。

## 9. 差异总表

| #   | 维度                                 | 谁更强 | 对 New CC 的含义                             |
| --- | ------------------------------------ | ------ | -------------------------------------------- |
| 1   | 握手/能力协商                        | Codex  | 上游特性请求；壳层先做版本指纹断言           |
| 2   | schema 机器生成                      | Codex  | 每次 Hermes 升级做协议 diff 的抓手           |
| 3   | 错误类型化                           | Codex  | run-event 映射引入错误枚举翻译层             |
| 4   | 审批生命周期清理                     | Codex  | 桥接层补"终态清扫悬挂审批"兜底               |
| 5   | 背压/准入控制                        | Codex  | IPC 洪峰保护可参照 `-32001` 模式             |
| 6   | 事件统一生命周期                     | Codex  | 渲染端状态机对标（started→deltas→completed） |
| 7   | 终态 fail-closed                     | 平手   | 双方均已编码保证                             |
| 8   | 会话管理产品化（fork/分页/sections） | Codex  | P2 路线图候选，非当前缺口                    |
| 9   | 知识工作面（语音/消息/cron/归档）    | Hermes | New CC 行为基准所在，不可失去                |
| 10  | 本地化/皮肤/离线生态                 | Hermes | 同上                                         |

## 10. 吸纳清单（可执行）

按"不改 Hermes 语义、不动单一运行时"排序：

1. **[壳层] 悬挂审批清扫**：桥接层收到任何 turn 终态（complete/interrupted/
   error）时，主动清空该 session 的未决审批 UI 状态并记审计事件。对标
   Codex `serverRequest/resolved` 的 turn 边界清理。
2. **[壳层] 错误翻译层**：把 Hermes `turn.error` 的自由文本按关键词映射为
   内部错误枚举（context-window / rate-limit / auth / network / other），
   驱动修复闸与重试策略。对标 `codexErrorInfo`。
3. **[壳层] 协议版本指纹**：启动时断言 Hermes 快照 commit/版本与包内预期
   一致（现有 `gateway.ready` 不携带版本），不一致进入 repair 态而非静默
   运行。这是 update-policy"单版本锁死"的运行时校验补强。
4. **[上游请求] initialize 握手**：向 Hermes 上游提 `gateway.initialize`
   能力协商提案（客户端信息 + 事件订阅过滤），未落地前壳层继续按快照耦合。
5. **[对标] 事件契约测试**：以 Codex"一切皆 item"生命周期为参照，为
   Hermes gateway 事件写快照级契约测试（升级 Hermes 时跑），替代纯人工
   source-diff。
6. **[路线图候选] 会话 fork 与分页历史**：等 Hermes 上游出现对应能力再评估；
   不自行在壳层造第二套会话存储（no shadow runtime）。

**明确不做**：以 Codex app-server 替换 Hermes gateway、并行第二运行时、
把 Codex 的 fs/process 面引入 New CC 权限边界内。

---

## 附：证据索引

- Hermes：`runtime/hermes-agent/tui_gateway/entry.py`（ready 信号 ~L438）、
  `transport.py`（分帧/peer-gone）、`server.py`（终态映射 ~L1801、审批事件
  ~L1924-1969）、`methods_prompt.py:989`（approval.respond）、
  `methods_session.py:576`（session.resume）、
  `../hermes_state.py:336`（state.db 路径）
- Codex：`references/codex-source/codex-rs/app-server/README.md`
  （Protocol / Lifecycle / API Overview / Events / Approvals 各节）；
  协议类型源 `references/codex-source/codex-rs/app-server-protocol/`
- 决策链：`docs/decisions/0002-…parity.md`（历史）、
  `docs/decisions/0010-oria-core-first-agent-runtime.md`（现行）、
  `docs/decisions/0012-oria-core-native-turn-queue.md`
- 开源事实核查（2026-08-21）：GitHub `openai/codex` Apache-2.0 @
  `00a7b888`；OpenAI Developers《Codex as a platform》（2026-08-19）
