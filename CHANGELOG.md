# Oria Beta 1.0 (1.0.0-beta.6)

[最新公测 · Latest public beta](https://github.com/Audrey-cn/Oria/releases/tag/v1.0.0-beta.6) · 1.0.0-beta.6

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
