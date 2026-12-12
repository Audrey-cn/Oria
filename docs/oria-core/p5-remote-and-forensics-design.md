# P5 设计稿 — 远程后端（SSH 真实化）+ 崩溃取证

> 状态：**已实现**（2026-08-18，commit `c3c8c3746`；取证路径随阶段 1 实例隔离迁到实例 logs 目录，commit `97104d4da`）。L3 就绪后探活按本文 §0 / §5 条件**继续延期**（2026-11-14 复核，见 §6）。范围已经用户确认（2026-08-18）：
>
> - **SSH：仅真实化** —— 把现有假注册表升级为真实 system-ssh 连接，**不承载远程 Hermes 后端**。完整 SSH 远程后端（官方 HTTP-over-SSH + ownership lockfile 模型）另立 milestone。
> - **崩溃取证：取证 + 分层探针 + 有限软重启** —— 结构化取证 + 进程/就绪/（可选）探活分层 + 自动软重启 ×N 失败后升级修复闸。
>
> 官方源码：`runtime/hermes-agent/apps/desktop/electron/`。parity 追踪：`docs/oria-core/desktop-parity-map.md`。

---

## 0. 关键架构事实（侦察结论）

|                  | 官方 Hermes Desktop                                                                      | New CC 现状                                                                                                           |
| ---------------- | ---------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| **后端进程模型** | HTTP dashboard（端口宣告 + `/api/health` + `/api/ws`），本地或远程                       | 打包本地 **stdio JSON-RPC gateway**（`HermesRuntimeSupervisor` spawn `python -I -m hermes_cli.main`，不起 HTTP 端口） |
| **SSH**          | 真 system-ssh（ControlMaster mux / no-mux）+ 远程 `hermes serve` + ownership lockfile    | **假注册表**：`connect` = 写 connecting → 800ms → 写 connected，无握手/隧道/后端                                      |
| **崩溃取证**     | main.ts 退出附日志路径 + 末 20 行；`hermes:backend-exit {code,signal}`；日志 10MB×3 轮转 | 仅 exit code + 64KB stderr，内存态                                                                                    |
| **探针**         | 4 层：预 spawn CLI → 端口宣告 → HTTP `/api/health` → WS `/api/ws`                        | 单层：`gateway.ready` JSON-RPC 事件                                                                                   |
| **恢复**         | 本地 latch / 远程不 latch / reauth latch；soft ×3 → hard reinstall；renderer 显式驱动    | 无自动重启；修复闸只有 doctor 按钮（P3）                                                                              |

**架构错配（SSH）**：官方 SSH 后端要求远程跑 `hermes serve --isolated --ssh-session-token-file --ssh-owner-nonce` 这套 HTTP 服务 + ownership 协议。New CC 没有这套 HTTP 服务模型，因此完整 SSH 后端 parity 是独立大工程，本批不做。

**New CC 原生映射（取证）**：官方 4 层探针里，端口宣告/HTTP/WS 三层是 HTTP 模型专属。New CC 等价分层为：

- **L0 预 spawn**：runtime manifest + python 路径校验（已有，cheap）。
- **L1 进程存活**：child pid `kill -0` —— 区分「进程死了」vs「进程挂了但活着（hang）」。
- **L2 gateway 就绪**：`gateway.ready` 事件（已有）。
- **L3 就绪后探活**：周期性轻量 RPC ping —— 检测 hang-but-alive。**前提：gateway 存在一个 cheap status/ping 方法；若无则本批只做 L1+L2。**

---

## 1. Track A — SSH 真实化

**目标**：`connect` 做真实事——system-ssh 握手 + 认证 + host-key 校验 + 5 类错误分类。不持有远程后端。

### 1.1 设计决策

- **D-A1 传输 = system ssh 二进制，不引入 ssh2 库**。对齐官方，零新依赖。POSIX 与 Windows 都走一次性 `ssh … exit 0` 探测（官方 no-mux `isAlive()` 的等价物）。
- **D-A2 探测式连接（stateless），不持有 mux**。`connect` = 一次真实握手探测，成功记 `connected` + `lastConnectedAt`；`disconnect` = 本地状态翻转。因为当前没有远程后端消费者，持有 ControlMaster 进程没有价值；mux/liveness 归到「完整 SSH 远程后端」那个 deferred milestone。
- **D-A3 password 认证 fail-closed**。非交互探测用 `-o BatchMode=yes`（绝不 prompt），因此 `authMethod:'password'` 无法非交互完成——如实返回 `auth-failed` 并在 message 引导用 key/agent。**不引入 sshpass，不让密码越过 IPC。**（该功能在 `enableSSH` flag 后、未发布，无兼容负担。）
- **D-A4 host-key = TOFU**。`-o StrictHostKeyChecking=accept-new`：首次接受新 host key，key 变更则拒绝并归类 `host-key-changed`。

### 1.2 探测命令

```
ssh -o BatchMode=yes -o ConnectTimeout=10 -o StrictHostKeyChecking=accept-new \
    [-p <port>] [-i <keyPath>] <user>@<host> exit 0
```

### 1.3 错误分类（镜像官方 `SSH_ERROR`）

新增 `SshErrorClass`：

```ts
export type SshErrorClass =
  'unreachable' | 'auth-failed' | 'host-key-changed' | 'timeout' | 'unknown';
```

由 stderr + exit code 归类：

- `Connection refused` / `No route to host` / `Could not resolve hostname` → `unreachable`
- `Permission denied` → `auth-failed`
- `HOST IDENTIFICATION HAS CHANGED` / `Offending` key → `host-key-changed`
- 自身超时 kill / `Operation timed out` / `Connection timed out` → `timeout`
- 其它 → `unknown`

**Q4 分类边界（2026-11-15，macOS OpenSSH 10.5p1 验证 + 本 PR 设计决定）：**
裸 `Connection closed by <host> port N`（包括 port 1）或 `Connection closed by remote host`，
在没有认证阶段或已完成密钥交换的证据时归为 `unreachable`。
`kex_exchange_identification: Connection closed by remote host` 发生在 SSH identification 前，
也归为 `unreachable`；不能把单独的 `kex` 子串当成认证证据。
`Permission denied` 优先于关闭模式，仍为 `auth-failed`。
若已有 `Authenticated` / `authentication succeeded`、认证方法协商、`SSH2_MSG_NEWKEYS`、
`SSH2_MSG_SERVICE_ACCEPT` 或 `Entering interactive session` 等进展证据，随后关闭保持 `unknown`，不新增类别。
因此 Linux OpenSSH 10.0p2 的 box DNS-proxy 样本 `Connection closed by 198.18.0.1 port 22`
从 `unknown` 改为 `unreachable`：它与 Mac 验证的关闭端口模式一致，尚无认证阶段证据。

**Host key changed 的 App 验证限制：**产品没有 `UserKnownHostsFile` 设置，无法在 App 中安全隔离并模拟
host-key-changed；仅记录此限制，使用 fixture 单测，不修改真实 known_hosts，不新增 SSH 功能。

**Q3 文案：**主进程保留兼容的诊断 message/error；SSH UI 按 errorClass（password 使用 fail-closed 说明）翻译，
初始化/恢复/切换按新增的可选 code 翻译。设置语言选择器只有中文和 English；ja/ko/fr/de/es/pt/ru 的 P5 包存在，
但这些语言不在 UI 选择器中。

### 1.4 改动点

- **新增 `electron/modules/ssh/probe.ts`**：`probeSshConnection(target, deps)` → `{ ok: true } | { ok: false, errorClass, message }`；经 process-factory spawn，便于测试（FakeChild）。
- **`electron/modules/ssh/types.ts`**：`SshConnection` += `errorClass?: SshErrorClass`；导出 `SshErrorClass`。
- **`electron/modules/ssh/service.ts`**：`connect(id)` 真实化（connecting → 真探测 → connected / error+errorClass+errorMessage）；`disconnect` 清 errorClass。
- **`electron/modules/ssh/ipc.ts`**：新增 `ssh:test`（探测但不持久化 connected——供表单的「测试连接」）；现有 6 条通道保留。
- **`electron/preload-api/ssh.ts`** + renderer 类型 + mock：`test` 方法。
- **`src/features/ssh-connection/`**：表单加「测试连接」；列表行展示 `errorClass` 徽标 + truthful `errorMessage`。

---

## 2. Track B — 崩溃取证 + 分层探针 + 有限软重启

**目标**：崩溃不再是「一个 message + 64KB stderr」，而是结构化取证 + 有限自动软重启 + 升级修复闸展示。

### 2.1 设计决策

- **D-B1 自动软重启 ≠ 静默回退**。恢复的是**同一个打包 Hermes 运行时**，不是回退旧内核——与「绝不静默回退」哲学一致。且重启有界、可见（专属 `restarting` 状态 + 计数），穷尽后如实停并展示修复闸。
- **D-B2 升级目标 = 修复闸，不是 hard reinstall**。官方穷尽后 hard reinstall（有 installer）；New CC 打包运行时无 installer，等价「hard」路径就是现有修复闸（doctor + 手动修复）。
- **D-B3 取证持久化但有界**。append JSONL 到 `<HERMES_HOME|~/.hermes>/logs/runtime-forensics.jsonl`（阶段 1 后实际为 NewCC 独立实例 `<userData>/hermes/logs/runtime-forensics.jsonl`，由 `instance.ts` 统一解析；绝不写原生 `~/.hermes`），只留最近 ~20 条；**不做**官方那套 10MB×3 通用日志轮转（用户未选全量）。
- **D-B4 不含主进程 last-chance**（uncaughtException/unhandledRejection 处理器）——用户未选全量，聚焦后端进程取证。

### 2.2 结构化取证记录

新增 `electron/modules/hermes-runtime/crash-forensics.ts`：

```ts
export interface HermesCrashReport {
  id: string; // <stamp>-<rand>
  at: string; // ISO
  state: 'crashed' | 'invalid';
  failure: { code: string; message: string; exitCode?: number | null; signal?: string | null };
  pid?: number;
  uptimeMs?: number; // ready → crash 时长
  stderrTail: string[]; // 末 N 行（ring）
  lastRpc?: { method?: string; at?: string } | null;
  restartAttempt: number; // 本次崩溃前已自动重启次数
  recentRestarts: number[]; // 窗口内自动重启时间戳（crash-loop 证据）
}
```

- supervisor 现在只捕 `exitCode`；**补捕 `signal`**（`exit` 事件第二参）与 `lastRpc`（json-rpc-client 记录最后收发方法）。
- `buildCrashReport(...)` 纯函数组装；`appendCrashReport(...)` 追加 JSONL 并截断到 20 条。

### 2.3 重启策略（纯函数，对齐官方 `decideBootstrapRepair` 风格）

新增 `electron/modules/hermes-runtime/restart-policy.ts`：

```ts
export interface RestartDecision {
  restart: boolean;
  delayMs: number;
  reason: string;
}
export function decideRestart(input: {
  recentRestarts: number[]; // epoch ms
  now: number;
  maxRestarts?: number; // 默认 3
  windowMs?: number; // 默认 5 min
  backoffMs?: number[]; // 默认 [1000, 2000, 5000]
}): RestartDecision;
```

- 窗口内 `recentRestarts.length >= maxRestarts` → `{ restart:false, reason:'exhausted' }`。
- 否则 `delayMs = backoffMs[count] ?? 末档`。
- 纯函数，穷举矩阵可测。

### 2.4 supervisor 接线（L1 + L2 + 可选 L3 + 重启回路）

- **状态机扩展**：`HermesSupervisorState` += `'restarting'`；`HermesRuntimeStatus` += `restartAttempt?: number`、`lastCrash?: HermesCrashReport`。
- **意外退出路径**（原 →`crashed`）：先 `buildCrashReport` + `appendCrashReport`，再 `decideRestart`：
  - `restart:true` → state `restarting`、`restartAttempt=n+1`、`recentRestarts` 记时间戳、`delayMs` 后重 spawn，推状态。
  - `restart:false` → state `crashed`，`failure` + `lastCrash` 进状态，推状态（修复闸据此渲染取证）。
- **稳定清零**：某次 `ready` 存活超过 `STABLE_MS`（默认 60s）→ 清 `recentRestarts`（crash-loop 结束），`restartAttempt` 归零。
- **L3 就绪后探活（条件性）**：`ready` 后每 `PING_MS`（默认 15s）发轻量 status RPC，超时（默认 5s）判 hang → kill child → 走退出/重启路径。**若无 cheap RPC 方法，本批仅 L1+L2。**
- **手动 `stop()`**：取消 pending 重启定时器与 ping，正常 →`stopped`，不计入崩溃。

### 2.5 修复闸展示取证

扩展 `OriaEngineRepair.tsx`：

- 保留「绝不静默回退旧内核」文案、doctor 按钮、`data-hermes-runtime-repair` / `data-hermes-repair-evidence` / `data-hermes-repair-doctor*` 契约。
- 新增 `status.lastCrash` 渲染区：failure code/message/exitCode/signal、uptime、最后 RPC、stderr 末 N 行（可折叠 `<pre data-hermes-repair-forensics-log>`）、「已自动恢复 N 次均失败」。
- renderer 状态视图 `HermesRuntimeStatusView` 同步加 `restarting`/`restartAttempt`/`lastCrash`；chat shell 在 `restarting` 时显示「正在自动恢复（第 N 次）…」而非修复闸。

### 2.6 IPC / preload / 类型

- 状态字段经既有 `onStatus` 推送，renderer 响应式拿到 `lastCrash`。
- 新增 `hermes-runtime:get-crash-forensics` invoke → 最近 N 条 `HermesCrashReport`（供诊断查看）。service + zod + ipc-channels + preload + `electron-api-oria-core.d.ts` + mock 全链路。
- `electron-api-core.d.ts` 的 ssh 面 += `test`。

---

## 3. 改动地图

**新增**

- `electron/modules/ssh/probe.ts`
- `electron/modules/hermes-runtime/crash-forensics.ts`
- `electron/modules/hermes-runtime/restart-policy.ts`

**修改 — SSH**

- `electron/modules/ssh/{service,types,ipc}.ts`、`electron/preload-api/ssh.ts`、`src/features/ssh-connection/**`、`src/types/electron-api-core.d.ts`（ssh 面）

**修改 — 取证**

- `electron/modules/hermes-runtime/{supervisor,types,service-types,service,ipc}.ts`、`electron/preload-api/oria-engine.ts`、`src/types/electron-api-oria-core.d.ts`、`src/modules/hermes-shell/model/types.ts`、`src/modules/hermes-shell/components/OriaEngineRepair.tsx`、`src/modules/hermes-shell/components/OriaCoreChatShell.tsx`

**修改 — 公共**

- `electron/shared/ipc-channels.ts`、`src/dev/mock-data/handlers.ts`

**测试（新增）**

- `tests/unit/ssh-probe.test.ts`（分类矩阵 + 命令构造）
- `tests/unit/ssh-service.test.ts`（真实 connect 状态流转，注入 probe）
- `tests/unit/oria-core-restart-policy.test.ts`（穷举矩阵）
- `tests/unit/oria-core-crash-forensics.test.ts`（record 组装 + 有界持久化）
- `tests/unit/oria-core-supervisor-restart.test.ts`（崩溃→重启→穷尽→取证+restarting 状态；手动 stop 不计）
- 扩展 `tests/unit/oria-core-runtime-repair.test.tsx`（取证渲染）
- 扩展 `tests/unit/oria-core-runtime-ipc.test.ts`（get-crash-forensics 面）

**文档**

- `docs/oria-core/desktop-parity-map.md`（SSH 行 + repair/crash 行更新）
- `DEV-LOG.md`（P5 条目）

---

## 4. 推进顺序

1. **Track B 先行**（更可控、价值高、复用现有 supervisor + P3）：restart-policy 纯函数 → crash-forensics → supervisor 重启回路 + 状态扩展 → service/IPC/preload → 修复闸取证渲染 → 测试。
2. **Track A 随后**：ssh probe + 错误分类 → service 真实化 + ssh:test → preload/renderer → 测试。
3. parity map + DEV-LOG。

> 理由：Track B 不动传输层、无新依赖、直接补强已有崩溃路径；Track A 引入真实进程 spawn 与表单交互，独立成段。

---

## 5. 明确排除（跟进候选）

- **完整 SSH 远程后端**（官方 HTTP-over-SSH + ownership lockfile + liveness + rehome）—— 架构错配，另立 milestone。
- **SSH mux / ControlMaster / 后台 liveness 定时器** —— 归到上面那个 milestone；本批 stateless 探测。
- **password 非交互认证 / sshpass** —— fail-closed，引导 key/agent。
- **desktop 通用日志轮转（10MB×3）+ 主进程 uncaughtException last-chance** —— 用户未选全量。
- **hard reinstall 升级路径** —— New CC 无 installer；穷尽后升级修复闸。
- **L3 就绪后探活**（若 gateway 无 cheap status RPC）—— 退化为仅 L1+L2。

---

## 6. 实施状态与后续（2026-11-14 复核）

- Track A / Track B 均已随 `c3c8c3746` 落地；测试见 §3 测试清单（全部存在）。
- **L3 就绪后探活：继续延期（2026-11-14 用户确认）。** 理由不变：gateway 仍无 cheap status RPC（`session.list` 走线程池，GIL 压力下会 stall）；本批保持 L1 进程存活 + L2 `gateway.ready`。若上游 `runtime/hermes-agent` 提供轻量 status 方法，再按 §2.4 参数（PING_MS 15s、超时 5s）实现。
- 2026-11-14 用户确认的后续加固（按顺序）：
  1. 取证脱敏（写入与读取两侧复用 `redactSecrets`）+ 原子写入；
  2. 崩溃重启与导入 / 升级 / 实例切换维护流程的并发测试；
  3. SSH `enableSSH` 默认关闭，设置页手动开启；补真实 OpenSSH 报错样本 fixture；
  4. `hermes-backups/` 全局容量上限 20 GiB（只清理未固定的旧升级快照，先出删除清单）；
  5. 备份固定（pinned）设置界面。
- 隐私边界（用户确认）：取证字段不变；`lastRpc` 只记方法名，不记参数与会话内容；只保留最近 20 条；不做导出或上传，仅应用内本地查看。
- 完整 SSH 远程后端仍为独立 milestone（§5），本批只用系统 ssh 做连接探测。
