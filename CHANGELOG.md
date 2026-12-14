# Oria Beta 1.0 (1.0.0-beta.7)

[最新公测 · Latest public beta](https://github.com/Audrey-cn/Oria/releases/tag/v1.0.0-beta.7) · 1.0.0-beta.7

## 本次更新

- **伙伴托管模式（Custody Mode）**：移除输入框上方常驻模式栏，改为通过语义识别（如离人委派与 `/goal`）弹出单面托管确认卡；托管直接复用当前伙伴会话并原生携带附件、支持运行中实时软纠偏（`bot-task:steer`）、随时暂停/终止与共享折叠阶段执行卡；在「设置 → 交互与执行」新增按伙伴配置的托管熔断重试上限，并在结束时交付结构化汇报卡；右侧边栏任务队列收敛为精简监督视图与按需弹窗详情。
- **渐进式首席助理引导与跨伙伴社交式转发**：首次进入首席助理 `Oria` 时提供四步澄清卡渐进配置（建队、协作风格、运行环境、定时巡检），常规空会话收拢为轻量化快捷提示；新增气泡右键菜单与单色社交式转发弹窗（支持划选片段、附言自动增高与送达回执），并统一首席助理默认展示名为 `Oria`。
- **工作台收件箱与欢迎态打磨**：统一分诊收件箱弹窗、交付冷却池与原生审批详情底栏决策路径；精简单色欢迎卡片、清理冗余卡片箭头，并修复多草稿创建隔离与从工作台巡检返回伙伴时的状态回退。
- **隔离压测与安全边界加固**：修复冷启动未就绪时 `steer` 阻塞、语义路由 ReDoS、共享会话工作区 `cwd` 与跨 Profile 隔离、纠偏载荷限幅、预算钳位、队列排水托管意图兜底与英文界面 `i18n` 泄漏。

## What's new in 1.0.0-beta.7

- **Bot Custody Mode**: Replaced the permanent composer mode bar with calibrated semantic intent detection (away-delegation and `/goal`) opening a single-surface Launch Card. Custody runs attach directly to the Bot's active session with native attachment parity, support non-interrupting live steering (`bot-task:steer`), pause/resume/stop controls, a shared collapsible stage execution card, configurable per-Bot retry ceilings under **Settings → Interaction & Execution**, a compact right-sidebar task supervision rail, and a structured completion report.
- **Progressive Chief Oria onboarding & social cross-Bot forwarding**: Added a four-step Clarify Card onboarding flow for first-time Chief `Oria` sessions, slimmed regular empty states, unified the Chief default display name to `Oria`, and introduced a bubble right-click context menu plus a monochrome social forwarding modal with selection excerpts and auto-growing notes.
- **Workbench triage inbox & welcome refinement**: Consolidated the triage inbox modal, delivery cooling pool, and native approval detail footer into a single decision path; unified monochrome welcome cards and isolated multi-draft creation / Workbench inspection returns.
- **Chaos hardening & boundary fixes**: Fixed startup steer blocking, semantic router ReDoS, shared-session workspace `cwd` and cross-profile guards, steer payload clamping, retry budget clamping, queued custody intent drainage, and English i18n formatting leaks.

---

# Oria Beta 1.0 (1.0.0-beta.6)

[公测版 · Public beta](https://github.com/Audrey-cn/Oria/releases/tag/v1.0.0-beta.6) · 1.0.0-beta.6

## 本次更新

- **Oria Core 网关与环境隔离加固**：修复在应用热覆盖更新或后台启动时可能与系统独立代理服务争抢网关锁、状态文件或后台服务标签的问题；收敛 headless 后台启动环境变量、实例级锁目录与 `app.oria.core.*` 服务标识，彻底消除跨应用网关冲突。
- **网关停机防僵死与优雅收敛**：在网关启动阶段预加载停机关键路径模块，防止应用覆盖升级期间延迟导入失败导致停机挂起；重构停机阶段容错与看门狗收敛逻辑，确保单步异常时仍可靠退出，并在 `--drain` 切换时按严格归属校验执行超时递进收敛。

## What's new in 1.0.0-beta.6

- **Oria Core gateway and environment isolation**: Fixed edge cases where in-place app updates or headless daemon startup could contend with standalone local agent services over gateway lock files, state directories, or service labels. Scoped headless daemon environment variables, per-instance lock directories, and `app.oria.core.*` service prefixes cleanly.
- **Fail-safe gateway shutdown and owner drain**: Preloaded shutdown-path modules at gateway startup so in-place upgrades cannot break teardown with lazy import errors, hardened shutdown phase isolation and watchdog completion, and added ownership-verified escalation to `--drain` for unresponsive Oria gateway processes.

---

# Oria Beta 1.0 (1.0.0-beta.5)

[公测版 · Public beta](https://github.com/Audrey-cn/Oria/releases/tag/v1.0.0-beta.5) · 1.0.0-beta.5

## 本次更新

- **连接器与本机接入生态**：新增 7 个直连 OAuth 连接器（X、GitHub、Gmail、Google Calendar/Docs/Drive/Sheets）与 15 个原生只读 MCP 连接器（Apple Notes、Bilibili、钉钉、Discord、Microsoft 365、OneDrive、Reddit、RSS、思源、WebDAV、企微、微博、小红书、YouTube、Zotero），补齐本机连接、搜索连接与设置页连接器商店。
- **外部知识目录与记忆星图**：支持只读挂载本地 Markdown / Obsidian 文件夹（可选仅新建顶层 `.md`），并同步接入记忆星图与设置页。
- **RPE 独立组件更新与隔离沙箱**：新增版本管理面板、签名通道、隔离 venv 校验与只读 SQLite 快照保护。
- **桌面端交互打磨 & Intel Mac 支持**：优化 Bot 窄窗折叠、长审批命令滚动、输入框聚焦与桌面伙伴对比度；新增 macOS Intel (x64) 安装包构建。

## What's new in 1.0.0-beta.5

- **Connector & local source ecosystem**: Added 7 direct OAuth connectors (X, GitHub, Gmail, Google Calendar/Docs/Drive/Sheets), 15 native read-only MCP connectors, local/search discovery, and an updated Connectors storefront.
- **External Markdown / Obsidian knowledge folders**: Mount local Markdown vaults read-only (with optional top-level new-note creation) from Memory Starmap and Settings.
- **Isolated RPE component updates**: Added the RPE version panel, signed update channels, sandboxed verification, and read-only SQLite safety snapshots.
- **Desktop refinement & Intel Mac support**: Improved narrow Bot layout, long approval command scrolling, composer focus/contrast, and added macOS Intel (x64) installers.

---

# Oria Beta 1.0 (1.0.0-beta.4)

[首次公测 · First public beta](https://github.com/Audrey-cn/Oria/releases/tag/v1.0.0-beta.4) · 1.0.0-beta.4

## 开始使用

- 先看内置示例，再决定是否连接模型。伙伴适合委派任务，工作台适合检查项目和文件。
- 代码审查可以只看暂存的改动，确认前可以核对文件和模型。授权、执行和签收分别显示。
- 定时任务分开显示运行结果、投递情况与下次计划。暂停期间也可单独运行一次。
- 有新版本时可查看更新。支持应用内更新的安装会显示下载进度，重启安装前需要确认。也可以手动下载。

## Getting started

- Explore a built-in example before connecting a model. Use Bots to delegate work and Workbench to review a project.
- Limit code review to staged changes and check the file list and model before continuing. Approvals, execution and receipts are separate steps.
- Scheduled tasks show the result, delivery status and next run separately. Run a paused task once without resuming the schedule.
- Check for updates in Settings → About. Supported installations show progress and ask before restarting. Manual downloads remain available.

Read [installation notes](README.md#download) or [中文说明](README.zh-CN.md#下载) before installing.
