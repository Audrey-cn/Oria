# Oria Beta 1.0 (1.0.0-beta.17)

[公测版 · Public beta](https://github.com/Audrey-cn/Oria/releases/tag/v1.0.0-beta.17) · 1.0.0-beta.17

> [!WARNING]
> **升级前先备份。** 处理完待办任务，完全退出 Oria，停止网关，离线备份完整用户数据目录和工作区。回退时先另存 Beta.17 的完整资料，再一起恢复旧版程序和升级前的备份。两份数据不会自动合并，回退也不会撤销已写出的文件。没有完整旧备份时，请保留当前程序和资料。
>
> **Back up before upgrading.** Finish pending tasks, quit Oria and stop its gateway. Back up the entire profile and workspace offline. To roll back, save the Beta.17 data separately, then restore the previous app and its matching backup together. Data does not merge automatically. Rollback leaves written files in place. Keep your current app and data if you lack a complete backup.

## 这次更新

- 本次维护更新将 WebSocket 库 `ws` 升至 8.23.4，纳入上游安全修复。HTML 过滤库 DOMPurify 升至 3.5.2。
- 更新编辑器、语法高亮和构建工具等依赖，补充安装包启动、升级和体积检查的回归测试。

## 安装与更新

本版通过 GitHub Releases 以预发行版分发。Windows 安装版和 Linux AppImage 用户可在「关于」中检查公测更新。Mac 用户请手动下载。

- macOS 请选与芯片匹配的 DMG 或 ZIP。Apple 芯片用 arm64，Intel 用 x64。通过 Rosetta 运行 Intel 版可能需要数分钟。Mac 版使用临时签名，未经 Apple 公证。
- Windows x64 使用 EXE 安装程序，未签名。Linux x64 使用 AppImage，请先用普通账号运行 `unshare -Ur true`。若失败，请暂缓运行，启动器可能关闭 Chromium 沙箱。
- 安装前核对 [SHA-256 校验值](https://github.com/Audrey-cn/Oria/releases/download/v1.0.0-beta.17/SHA256SUMS.txt)。请保持系统防护开启。若系统阻止运行或校验值不符，请保留原版。

## What's new

- This maintenance release updates the WebSocket library `ws` to 8.23.4 with an upstream security fix and the HTML sanitizer DOMPurify to 3.5.2.
- It updates editor, syntax highlighting and build dependencies and expands regression tests for packaged app startup, upgrades and package size checks.

## Installation and updates

This beta is a GitHub prerelease. Users of the Windows installer or Linux AppImage can check for beta updates in About. Mac users should download the build manually.

- Choose a DMG or ZIP for your Mac. Use arm64 for Apple silicon and x64 for Intel. Running the Intel build under Rosetta can take several minutes. Mac builds are ad hoc signed and have not been notarized by Apple.
- The Windows x64 EXE installer is unsigned. For the Linux x64 AppImage, run `unshare -Ur true` as a regular user first. If it fails, hold off on launching the app because the launcher may disable the Chromium sandbox.
- Verify the [SHA-256 checksums](https://github.com/Audrey-cn/Oria/releases/download/v1.0.0-beta.17/SHA256SUMS.txt) before installing. Keep system protections enabled. Stay on your current version if blocked or if a checksum differs.

[完整变更 · Full changelog](https://github.com/Audrey-cn/Oria/compare/v1.0.0-beta.16...v1.0.0-beta.17)

# Oria Beta 1.0 (1.0.0-beta.16)

[历史公测 · Previous beta](https://github.com/Audrey-cn/Oria/releases/tag/v1.0.0-beta.16) · 1.0.0-beta.16

> [!WARNING]
> **升级前先备份。** 处理完待办任务，完全退出 Oria，停止网关，离线备份完整用户数据目录和工作区。需要回退时，先另存 Beta.16 的完整数据，再一起恢复旧版程序和升级前的备份。两份数据不会自动合并，回退也不会撤销已写出的文件。没有完整旧备份时，请保留当前程序和资料。
>
> **Back up before upgrading.** Finish pending tasks, quit Oria, and stop its gateway. Back up the entire profile and workspace offline. To roll back, save the Beta.16 data separately, then restore the older app and its matching backup together. Changes do not merge automatically. Rollback does not undo files already written. Keep your current version and data if you have no complete backup.

## 这次更新

- **任务中断后更容易判断是否需要重试。** Oria 会核对 Core 是否收到上一次输入，避免重复发送附件或补充说明。无法确定 CLI 是否收到请求时，任务会暂停，供你检查后继续。
- **目录修改可以先确认再保存。** 选择或清除默认项目目录后，点击保存才会生效。原目录暂时不可用时会保留设置并显示当前使用的目录。已有会话的工作区不变。
- **听写失败时有明确的下一步。** 没有录到音频时可重新录制。有录音但未识别到文字时可重试转写。离开设置会释放延迟返回的麦克风音轨。macOS 包内已包含听写助手，首次使用无需编译 Swift。
- **文件审核和组件恢复。** JSON 命令过期或文件变化时，可以重新核对来源和目标，发送仍需单独确认。组件迁移遇到不一致时会保留现有记录，暂停等待核对。请勿手动合并或删除索引。
- **桌面集成。** Linux 主窗口使用 Oria 图标。托盘和 macOS Dock 菜单会随界面语言切换。修复了 Linux 从托盘退出时的清理顺序，以及部分内置命令对构建机路径的依赖。

## 安装与更新

本次通过 GitHub Releases 分发。Mac 用户请手动选择与芯片匹配的安装包。使用 Windows 安装版或 Linux AppImage 的 Beta 用户可以在“关于”里检查更新，确认备份后再下载和安装。如果检查受限，请到本页手动下载。

- macOS 请按芯片选择 arm64 或 x64 的 DMG 或 ZIP。Apple 芯片建议使用原生 arm64 版。在 Apple 芯片上用 Rosetta 运行 Intel 包可能需要数分钟。一次 M1 Max 实测中，首次设置约 141 秒完成，约 177 秒看到聊天界面。再升级时也曾出现网关已就绪、界面仍加载超过 60 秒的情况。托管机转译测试也有超时。本次构建仅有临时签名，未经 Apple 公证。实测 Intel Mac 的 Gatekeeper 评估拒绝了该包。请保持系统防护开启，遇到阻止时继续使用原版本。新副本首次启动时系统检查和网关初始化合计可能超过 20 秒。
- Windows x64 使用 EXE 安装包，未进行 Authenticode 签名。Linux x64 使用 AppImage，需可用的应用沙箱。没有托盘服务时可能看不到托盘图标。WSLg 实测出现 GTK 缩放警告，主窗口可正常显示。
- 如果计划在 Linux 回退到 Beta.15，请先确认旧版终端能在目标系统运行。旧版终端模块依赖 GLIBC 2.42，在 Ubuntu 24.04 上无法加载。
- 安装前请核对随附的 `SHA256SUMS.txt`。系统拒绝运行或摘要不一致时，请保留原版本。

## What's new

- **Interrupted tasks.** Oria checks whether Core received an earlier request before retrying, so attachments and guidance are less likely to be sent twice. If delivery to a CLI is uncertain, the task pauses for review.
- **Project folder.** Select or clear a folder and click Save to apply the change. If a saved folder becomes unavailable, Oria keeps the preference and shows the active fallback. Existing sessions keep their workspace.
- **Dictation.** Record again when the microphone captured no audio, or retry transcription when a recording yielded no text. Leaving Settings releases microphone streams that arrive late. The macOS app bundles the dictation helper so first use does not require a Swift build.
- **File review and recovery.** Recheck the source and destination of a JSON command after expiry or a file change. Sending remains a separate action. Inconsistent component migration records are kept for review. Do not merge or delete the indexes manually.
- **Desktop integration.** Linux windows use the Oria icon. Tray and macOS Dock menus follow the interface language. This version fixes Linux tray shutdown ordering and bundled commands that depended on build-machine paths.

## Installation and updates

This beta is distributed through GitHub Releases. On Mac, download the build for your chip manually. Beta users running an installed Windows build or a Linux AppImage can check for updates in About. Back up before downloading and installing. If the check is rate-limited, download from this page.

Choose the arm64 or x64 DMG or ZIP for your Mac. On Apple silicon, use the native arm64 build. Running the Intel build under Rosetta can take several minutes. In one M1 Max test, setup finished after about 141 seconds and chat appeared at 177 seconds. On a repeat upgrade the interface was still loading more than 60 seconds after the gateway was ready. Hosted Rosetta tests also timed out. The builds are ad hoc signed and have not been notarized by Apple. Gatekeeper rejected the Intel app during our assessment. Keep system protections enabled and stay on your current version if blocked. System checks and gateway initialization can take more than 20 seconds on a new copy.

The Windows x64 installer has no Authenticode signature. The Linux x64 AppImage requires a working sandbox. The tray icon may be unavailable without a tray host. Under WSLg we observed a GTK scaling warning, but the main window appeared. Before rolling Linux back to Beta.15, check that the older terminal runs on your system. Its terminal module requires GLIBC 2.42 and does not load on Ubuntu 24.04.

Check `SHA256SUMS.txt` before installing. Keep the previous version if your system blocks the app or a checksum differs.

# Oria Beta 1.0 (1.0.0-beta.15)

[历史公测 · Previous beta](https://github.com/Audrey-cn/Oria/releases/tag/v1.0.0-beta.15) · 1.0.0-beta.15

> [!WARNING]
> **Windows 回退限制**
> 升级前请完全退出 Oria 并停止网关，备份 Beta.14 的完整用户数据目录和工作区。旧版直接打开升级后的数据可能出现 `RECOVERY_REQUIRED`。回退时请退出应用并停止网关，另存升级后的完整目录，再把升级前的离线备份还原到原路径。不要混合两份目录。没有升级前的完整备份时，请保留 Beta.15。
>
> **Windows rollback limitation**
> Quit Oria and stop the gateway before upgrading. Back up your entire Beta.14 profile and workspace. Opening an upgraded profile in the older app may trigger `RECOVERY_REQUIRED`. To roll back, stop Oria and its gateway, save the entire upgraded profile separately and restore the offline backup to its original location. Keep the directories separate. Stay on Beta.15 if you have no complete pre-upgrade backup.

## 文件操作与审核

- 内置 **RPE 2.5.0**。在连接器中启用 RPE 后，可在当前会话工作区预览 JSON，或将格式化、压缩后的副本另存为新文件。独立组件更新渠道保持不变。
- 发送前核对源文件、重名目标和预览限制。明确引用上一轮的源文件时，Oria 会重新检查文件身份。预填只修改草稿。发送只读预览会将内容提供给当前模型。
- 撤回请求会引导你找到当前会话的待审核提案。核对具体对象后再确认。若原请求未被派发，符合条件时可恢复为待审核提案。批准和执行仍然分开。

## 数据库迁移与回退

1. 先处理或取消旧任务。若固定了旧组件，请在原版中解除固定。退出应用、停止网关，备份完整用户数据和工作区。
2. 首次启用新版时，Oria 核对 2.4.2 或 2.5.0rc1 当前选中的账本，在 `rpe-workflow/desktop-v1` 中复制并升级。旧账本、组件选择和关联索引保留。若工作流暂停，请回原版核对未完成的任务与版本设置。不要手动覆盖数据库。
3. 旧审批不能授权新版执行。新旧账本各自保留后续记录。回退期间若旧账本变化，再次使用新版时需确认。记录不会自动合并或重放，回退也不会撤销已经写出的文件。Windows 请遵循上方离线恢复步骤。

## File operations and review

- **RPE 2.5.0** is bundled. Enable RPE in Connectors to preview JSON in the session workspace or save a formatted or minified copy under a new name. Independent component channels remain unchanged.
- Oria checks the source, destination and preview limits before sending. An explicit reference to a previous source requires a fresh identity check. Filling a draft only edits the composer. Sending a read-only preview shares its contents with the current model.
- Withdrawal guidance points to pending proposals in the current session. Select the exact item and confirm. Eligible requests that were never dispatched can return as proposals for review. Approval and execution remain separate.

## Database migration and rollback

1. Finish or cancel older tasks and unpin the older component in the previous app. Stop Oria and its gateway and back up the complete profile and workspace.
2. On first use, Oria validates the selected 2.4.2 or 2.5.0rc1 ledger and upgrades a copy in `rpe-workflow/desktop-v1`. The previous ledger, component selection and links remain intact. If workflows pause, check outstanding tasks and version settings in the previous app. Never overwrite the database manually.
3. Old approvals cannot authorize execution in the new version. Later records stay separate. If the previous ledger changes, Oria asks before resuming the newer one. Records are never merged or replayed automatically. Rollback leaves delivered files in place. On Windows use the offline restore procedure above.

[组件和回退指南 · Component and rollback guide](https://github.com/Audrey-cn/Oria/blob/v1.0.0-beta.15/runtime/rpe-wheels/UPDATES.md) · [完整变更 · Full changelog](https://github.com/Audrey-cn/Oria/compare/v1.0.0-beta.14...v1.0.0-beta.15)

## 安装 · Installation

安装前请备份重要数据并退出 Oria，核对 [SHA-256](https://github.com/Audrey-cn/Oria/releases/download/v1.0.0-beta.15/SHA256SUMS.txt)。Mac 请按处理器选择 Apple 芯片（arm64）或 Intel（x64）版本。macOS 使用临时签名且未经公证，Windows 安装包未签名。请保持系统安全防护开启。

Back up important data and quit Oria before installing. Verify the [checksums](https://github.com/Audrey-cn/Oria/releases/download/v1.0.0-beta.15/SHA256SUMS.txt). Choose the native Mac package for Apple silicon (arm64) or Intel (x64). The macOS builds are ad hoc signed and not notarized. The Windows installer is unsigned. Keep system protections enabled.

Linux 用户请先用普通账号执行 `unshare -Ur true`。如果失败，请暂缓运行 AppImage，以免启动器关闭 Chromium 沙箱。

On Linux, run `unshare -Ur true` as a regular user first. If it fails, do not run the AppImage. The launcher may disable the Chromium sandbox in that environment.

# Oria Beta 1.0 (1.0.0-beta.14)

[历史公测 · Previous beta](https://github.com/Audrey-cn/Oria/releases/tag/v1.0.0-beta.14) · 1.0.0-beta.14

> [!WARNING]
> **Windows 回退限制**
> 升级前请完全退出 Oria 并停止网关，备份完整的 Beta.13 用户数据目录和工作区。用 Beta.13 直接打开新版配置可能导致网关返回 `RECOVERY_REQUIRED`。回退时先关闭应用和网关，另存升级后的完整目录，再把升级前的备份还原到原路径。不要混合两份目录。升级后的新增记录只保留在新版目录中。没有升级前备份时请保留 Beta.14。
>
> **Windows rollback limitation**
> Quit Oria and stop its gateway before upgrading. Back up your entire Beta.13 profile and workspace. Reusing upgraded data in Beta.13 can prevent the gateway from starting with `RECOVERY_REQUIRED`. To roll back, stop Oria and the gateway, set aside the entire upgraded profile and restore the original backup to its original path. Keep the directories separate. Later records remain in the newer profile. Stay on Beta.14 if you have no pre-upgrade backup.

### 组件升级与回退

- 从预览版升级组件时，Oria 会在副本上迁移当前账本，保留预览期间的任务记录。
- 内置 RPE 和稳定渠道继续使用 2.4.2，预览渠道保留 2.5.0rc1。上游 2.5.0 已发布，本次桌面更新不会安装它。检查更新不会替你安装，固定版本后不会切换。
- 新版将更新清单单独保存，避免检查更新后回到 Beta.13 时出现清单冲突。升级到独立账本前会核对任务、提案、确认、运行编号和取消状态。发现记录不一致时保持原版本。
- 升级前退出应用并停止网关，完整备份用户数据和工作区。若已选装 2.5.0，降级桌面前请在新版中完成或取消待处理工作，解除版本固定，使用组件回退切回原有 RC1 或恢复内置 2.4.2，重启核对后再降级。Beta.13 无法直接将 2.5.0 回退到 RC1。
- 回退只重新打开对应版本的账本。新版新增的记录单独保留，已生成的文件仍在，请勿重复执行。无法核对时请保留新版并恢复升级前的完整备份。Windows 跨版退回 Beta.12 仍需[离线恢复](https://github.com/Audrey-cn/Oria/blob/v1.0.0-beta.14/runtime/rpe-wheels/UPDATES.md)。

### Component upgrades and rollback

- When upgrading from a preview component, Oria migrates a copy of the active ledger to keep your preview task history.
- The bundled and stable versions of RPE remain at 2.4.2. The optional preview remains at 2.5.0rc1. This desktop update does not install the upstream 2.5.0 release. Checks never install an update. Pinning prevents switches.
- The new update catalog stays separate from Beta.13. Before activating a migrated copy, Oria checks task, proposal, confirmation and run IDs and cancellation flags. A mismatch leaves the original selection in place.
- Quit Oria, stop the gateway and back up all user data and workspaces before upgrading. If you have installed 2.5.0, finish or cancel pending work, unpin and return to your previous RC1 or restore bundled 2.4.2 **in the newer desktop** before downgrading. Restart and verify the selection. Beta.13 cannot roll 2.5.0 back to RC1 directly.
- Rollback reopens the matching ledger. Later records remain separate and delivered files remain on disk. Check them before repeating work. If unsure, keep the newer profile intact and restore a complete pre-upgrade backup. Windows rollback to Beta.12 still requires [offline recovery](https://github.com/Audrey-cn/Oria/blob/v1.0.0-beta.14/runtime/rpe-wheels/UPDATES.md).

[组件和回退指南 · Component and rollback guide](https://github.com/Audrey-cn/Oria/blob/v1.0.0-beta.14/runtime/rpe-wheels/UPDATES.md) · [完整变更 · Full changelog](https://github.com/Audrey-cn/Oria/compare/v1.0.0-beta.13...v1.0.0-beta.14)

## 安装 · Installation

安装前请备份重要数据并退出 Oria，核对 [SHA-256](https://github.com/Audrey-cn/Oria/releases/download/v1.0.0-beta.14/SHA256SUMS.txt)。Mac 请按处理器选择 Apple 芯片（arm64）或 Intel（x64）版本。macOS 使用临时签名且未经公证，Windows 安装包未签名。请保持系统安全防护开启。

Back up important data and quit Oria before installing. Verify the [checksums](https://github.com/Audrey-cn/Oria/releases/download/v1.0.0-beta.14/SHA256SUMS.txt). Choose the native Mac package for Apple silicon (arm64) or Intel (x64). The macOS builds are ad hoc signed and not notarized. The Windows installer is unsigned. Keep system protections enabled.

Linux 用户请先用普通账号执行 `unshare -Ur true`。如果失败，请暂缓运行 AppImage，以免启动器关闭 Chromium 沙箱。

On Linux, run `unshare -Ur true` as a regular user first. If it fails, do not run the AppImage. The launcher may disable the Chromium sandbox in that environment.

---

# Oria Beta 1.0 (1.0.0-beta.13)

[上一个公测版 · Previous beta](https://github.com/Audrey-cn/Oria/releases/tag/v1.0.0-beta.13) · 1.0.0-beta.13

> [!WARNING]
> **Windows 回退限制**
> 升级前，请完全退出 Oria、停止网关，完整备份 Beta.12 的用户数据目录和工作区。直接用 Beta.12 打开升级后的数据可能导致网关无法启动，显示 `RECOVERY_REQUIRED`。如需回退，请先另存升级后的整个目录，再将升级前的备份还原到原路径。不要合并两份目录。升级后新增的记录只保留在新版目录中。没有升级前备份时，请继续使用 Beta.13。Beta.12 自身也可能遇到启动故障。
>
> **Windows rollback limitation**
> Before upgrading, quit Oria, stop its gateway and back up the entire Beta.12 user data directory and workspace. Opening upgraded data with Beta.12 can prevent the gateway from starting with `RECOVERY_REQUIRED`. To roll back, set the upgraded directory aside and restore the pre-upgrade backup to its original path. Keep the two directories separate. Later records remain in the upgraded directory. If you have no pre-upgrade backup, stay on Beta.13. Beta.12 can also fail to start independently of an upgrade.

## 本次更新

- 启动时，插件变更会等待连接器初始化并重新校验窗口权限。
- 修复 Windows 首次启动和备份时偶发的文件误判。完成欢迎向导后即使意外退出，重新打开也能记住完成状态。
- 大型资料库能在达到单批索引预算后继续构建，失败的片段可以重试。感谢 [@mikemikimike](https://github.com/mikemikimike) 贡献 [#25](https://github.com/Audrey-cn/Oria/pull/25)。
- 选中单个文档后，“看看这个文件”会按聊天附件处理。Oria Core 可读取文本、文本型 PDF 及支持的图片。Word 等办公文档请先导出为文本或文本型 PDF。
- 改进知识库故障诊断，记录操作类型和脱敏错误类别。更新 Electron 45.8.2、Mermaid 13 和 MCP 2.6.0。

### 可选的 RPE 预览

内置版本和稳定渠道继续提供 RPE 2.4.2。选择项目并主动启用 2.5.0rc1 后，可以请求只读预览项目中的 JSON 文件，也可以指定新文件名生成格式化或压缩副本。预览内容会发给当前模型。确认前请检查文件是否适合分享。生成副本需要审批。

预览版使用独立账本。降级应用前，请先完成或取消任务，在应用内回退至内置组件，退出后备份完整的工作流目录。回退不会合并新旧记录，也不会撤销已经交付的文件。若旧客户端重置预览设置，新版会在重新连接上次的预览账本前征求确认。

## What's new

- Fixed intermittent Windows first-run and backup checks. Completing onboarding now survives an unexpected exit.
- Large libraries resume semantic indexing across batches and retry incomplete work. Thanks to [@mikemikimike](https://github.com/mikemikimike) for [#25](https://github.com/Audrey-cn/Oria/pull/25).
- A simple request to read one attached document stays in the attachment flow. Oria Core supports text, text-based PDFs and supported images. Export Office documents to text or a text-based PDF first.
- Plugin changes wait for connector startup and recheck window access.
- Knowledge diagnostics record the operation and a redacted failure category. Updated Electron to 45.8.2, Mermaid to 13 and MCP to 2.6.0.

### Optional RPE preview

The bundled and stable runtime remains 2.4.2. With a project selected and RPE 2.5.0rc1 explicitly enabled, you can preview a JSON file or request a formatted or minified copy under a new name. Read-only previews send file contents to your selected model. Check that you can share them. Creating a copy requires approval.

The preview has a separate ledger. Before downgrading Oria, finish or cancel tasks, restore the bundled component, quit and back up the full workflow directory. Rollback keeps ledger histories separate and leaves delivered files in place. If an older client resets the selection, Oria asks before reconnecting your last preview ledger.

[组件和回退指南 · Component and rollback guide](https://github.com/Audrey-cn/Oria/blob/v1.0.0-beta.13/runtime/rpe-wheels/UPDATES.md) · [完整变更 · Full changelog](https://github.com/Audrey-cn/Oria/compare/v1.0.0-beta.12...v1.0.0-beta.13)

## 安装 · Installation

安装前请备份重要数据并退出 Oria，核对 [SHA-256](https://github.com/Audrey-cn/Oria/releases/download/v1.0.0-beta.13/SHA256SUMS.txt)。macOS 使用临时签名且未经公证，Windows 安装包未签名。请保持系统安全防护开启。

Back up important data and quit Oria before installing. Verify the [checksums](https://github.com/Audrey-cn/Oria/releases/download/v1.0.0-beta.13/SHA256SUMS.txt). The macOS builds are ad hoc signed and not notarized. The Windows installer is unsigned. Keep system protections enabled.

Linux 用户请先用普通账号执行 `unshare -Ur true`。如果失败，请暂缓运行 AppImage，以免启动器关闭 Chromium 沙箱。

On Linux, run `unshare -Ur true` as a regular user first. If it fails, do not run the AppImage. The launcher may disable the Chromium sandbox in that environment.

---

# Oria Beta 1.0 (1.0.0-beta.12)

[历史版本 · Previous release](https://github.com/Audrey-cn/Oria/releases/tag/v1.0.0-beta.12) · 1.0.0-beta.12

## 本次更新

- **隐私遮罩**。切换遮罩时，侧栏头像保持原位，隐藏的账户名称不会挤占空间。
- **macOS 窗口恢复**。关闭桌面伴侣并选择后台运行时，关闭窗口后可从 Dock 回到原工作台，保留未发送的草稿。
- **桌面伴侣**。修复从伴侣返回工作台时动画提前中断的问题。工作台与伙伴页共用运行状态监听，避免重复注册。

## What's new in 1.0.0-beta.12

- **Privacy mask**. Turning the mask on or off keeps the sidebar avatar in place and the account name hidden.
- **Window restore on macOS**. With the desktop companion off and background operation enabled, closing the window and reopening it from the Dock preserves the workbench and unsent drafts.
- **Desktop companion**. Fixed an interrupted animation when returning to the workbench. The workbench and Bots now share one runtime status subscription.

## 安装 · Installation

安装前请核对 [SHA-256 校验值](https://github.com/Audrey-cn/Oria/releases/download/v1.0.0-beta.12/SHA256SUMS.txt)。macOS 版使用临时签名，未经 Apple 公证。Windows 安装程序未签名。请保持系统安全防护开启。

Verify the [SHA-256 checksums](https://github.com/Audrey-cn/Oria/releases/download/v1.0.0-beta.12/SHA256SUMS.txt) before installing. The macOS builds are ad hoc signed and have not been notarized by Apple. The Windows installer is unsigned. Keep system protections enabled.

[完整变更 · Full changelog](https://github.com/Audrey-cn/Oria/compare/v1.0.0-beta.11...v1.0.0-beta.12)

---

# Oria Beta 1.0 (1.0.0-beta.11)

[公测版 · Public beta](https://github.com/Audrey-cn/Oria/releases/tag/v1.0.0-beta.11) · 1.0.0-beta.11

## 本次更新

- **伙伴任务**。将任务交给伙伴后，可以在原对话查看结果回执并跳转到相关任务。需要审批时可收到桌面提醒。
- **SSH 主机**。可以把已配置的主机用于伙伴任务，查看任务的执行目标。首次连接时请核对主机密钥指纹。
- **文件处理与升级**。内置 RPE 2.4.2，修复 Windows 上 CSV 和 XLSX 去重结果可能无法保存的问题。升级后仍可查看和取消尚未执行的旧请求。若要继续，请重新发起任务并确认。
- **配置刷新**。在 macOS 上用外部编辑器修改配置后，即使系统延迟发送文件通知，Oria 也会复核关键文件的元数据。改进了运行时启动校验和后台任务失败提示。

## What's new in 1.0.0-beta.11

- **Bot tasks**. Follow a handoff back to its result in the original conversation, open the related task, and get desktop reminders when approval is needed.
- **SSH hosts**. Assign a configured host to a Bot and check where a task runs. Verify the host key fingerprint on first connection.
- **File delivery and upgrades**. Bundled RPE 2.4.2 fixes a Windows error that could prevent saving deduplicated CSV and XLSX files. You can still inspect and cancel pending requests from the previous engine. To proceed, submit the task again and review the new request.
- **Profile refresh**. On macOS, Oria checks key file metadata when system notifications lag behind external edits. This build also improves runtime startup checks and background task error reporting.

## 安装 · Installation

安装前请核对 [SHA-256 校验值](https://github.com/Audrey-cn/Oria/releases/download/v1.0.0-beta.11/SHA256SUMS.txt)。macOS 版使用临时签名，未经 Apple 公证。Windows 安装程序未签名。请保持系统安全防护开启。

Verify the [SHA-256 checksums](https://github.com/Audrey-cn/Oria/releases/download/v1.0.0-beta.11/SHA256SUMS.txt) before installing. The macOS builds are ad hoc signed and have not been notarized by Apple. The Windows installer is unsigned. Keep system protections enabled.

[完整变更 · Full changelog](https://github.com/Audrey-cn/Oria/compare/v1.0.0-beta.10...v1.0.0-beta.11)

---

# Oria Beta 1.0 (1.0.0-beta.10)

[公测版 · Public beta](https://github.com/Audrey-cn/Oria/releases/tag/v1.0.0-beta.10) · 1.0.0-beta.10

## 本次更新

- **原生扩展中心连接器实时感知与一键配置卡（`oria_connectors_list` + `oria-connector-action`）**：彻底解决让 Oria 连接 Gmail 等外部服务时失联、不认识内置能力中心并卡死 10 分钟的问题。Agent 与所有伙伴现在可通过本地鉴权桥实时查询当前 Profile 的扩展中心连接器、自定义 MCP 与内建能力状态（仅检查 `.env` 键名，绝不暴露密钥值），并在对话内输出统一纯灰度连接器引导卡，点击一键直达「设置 → 连接与频道 → MCP」并自动打开对应连接器配置弹窗；配置完成后卡片自动收敛为已连接回执。
- **彻底解耦上游 Hermes 原生接管通道**：在桌面宿主（`ORIA_DESKTOP_HOST=1`）下系统性切断全部第三方托管与未桥接上游路径——包括 Nous 托管云连接器网关与匿名 Guest / `nous/welcome` 试用签发、Nous 遥测外传与诊断包上传、7 个未桥接上游工具与回调（`manage_connections` / `manage_catalog` / `set_theme` / `gui_tour` / `show_tip` / `drive_preview` / `annotate_preview` / `setup_beat`）、上游强制内置的 Hermes CLI 操作手册 Skill（`oria-core`），以及 `/update`、`/skin`、`/login`、`/subscription`、`/topup`、`/debug` 等上游 Slash 命令，同时补齐 `desktop_preview(action="close")` 事件承接。已知保留项：Telegram 扫码创建托管机器人仍使用上游托管的设置服务（创建过程中机器人令牌会经过该服务），为保持功能可用暂予保留，可用 `TELEGRAM_ONBOARDING_URL` 指向自建服务；不使用扫码时可手动填写 BotFather 令牌。
- **工具执行过程透明化**：工作台与伙伴模式完整翻译 `oria_connectors_list`、`tool_call`（递归解包内部真实工具名）、`tool_search`、`oria_settings_*`、`mcp__*`、`skill_view`、`memory`、`session_search`、`cronjob_manage`、`browser_*` 等工具步骤，告别不透明的「处理了 1 步」黑盒。
- **工作台与全体 Bot 前后端自认知闭环 + 防漂移契约**：按真实前端 10 个设置导航与全部子 Tab 校准内置手册，补齐托管模式、气泡转发交接、渐进式引导、桌面 3D 伴侣、Memory Dream、五维路由、凭据保险库与本地诊断等全量能力认知；专职伙伴同步获得紧凑自认知上下文；`session.resume` 自动幂等刷新磁盘手册确保升级后老会话与长驻 Bot 即刻同步最新认知；并新增自动化防漂移契约测试防止后续新增界面或卡片再次失步。

## What's new in 1.0.0-beta.10

- **Native Extension Center connector awareness & one-click setup cards (`oria_connectors_list` + `oria-connector-action`)**: Fixed the bug where asking Oria to connect Gmail triggered a 10-minute hang against an unbridged upstream cloud connector instead of recognizing Oria's built-in connectors. Workbench and Bot agents now inspect live per-profile Extension Center connectors, custom MCP servers, and bundled capabilities over the authenticated local bridge (checking `.env` key names only, never exposing secret values) and render a monochrome `<ConnectorActionCard />` that deep-links directly to Settings → Connections & Channels → MCP with the exact connector modal open, collapsing automatically into a connected receipt once configured.
- **Complete decoupling from upstream Hermes native takeovers**: Under `ORIA_DESKTOP_HOST=1`, systematically disabled third-party Nous hosted tool/connector gateways, anonymous guest / welcome-trial minting, Nous telemetry uploads, remote diagnostics uploads, unbridged Hermes-only desktop callbacks/tools (`manage_connections`, `manage_catalog`, `set_theme`, `gui_tour`, `show_tip`, `drive_preview`, `annotate_preview`, `setup_beat`), the bundled upstream Hermes CLI manual skill (`oria-core`), and incompatible Hermes/Nous slash commands (`/update`, `/skin`, `/login`, `/subscription`, `/topup`, `/debug`), while completing `desktop_preview(action="close")` event handling. Known exception: Telegram QR managed-bot onboarding still uses the upstream-hosted setup service (the bot token passes through it during creation); it is kept for now so the feature keeps working, can be redirected with `TELEGRAM_ONBOARDING_URL`, and the manual BotFather token path remains available.
- **Transparent tool step labels**: Replaced opaque generic step labels ("Processed 1 step") across Workbench and Bot mode with human-readable summaries for `oria_connectors_list`, recursively unwrapped `tool_call` targets, `tool_search`, `oria_settings_*`, `mcp__*`, `skill_view`, `memory`, `session_search`, `cronjob_manage`, and `browser_*`.
- **Complete Agent & Bot self-awareness with anti-drift contract**: Aligned built-in Oria manuals with all 10 live Settings sidebar pages and tabs plus shipped features (Custody Mode, Forward to Partner, Progressive Onboarding, Desktop Companion, Memory Dream, Five-Axis Routing, Credential Vault, local diagnostics), extended compact capability awareness to specialist Bots, refreshed built-in manuals idempotently on `session.resume` so upgraded forever-chats never read stale skills, and added automated anti-drift tests against the real Settings router and card parsers.

---

# Oria Beta 1.0 (1.0.0-beta.9)

[公测版 · Public beta](https://github.com/Audrey-cn/Oria/releases/tag/v1.0.0-beta.9) · 1.0.0-beta.9

## 本次更新

- **对话内伙伴/群聊创建卡片持久回执与实时名录对账**：彻底修复关闭窗口、重启或版本更新后，历史消息里的 `oria-bot-draft`（伙伴创建卡）与 `oria-group-draft`（群聊创建卡）退回「确认创建 / 创建群聊」待确认态并误报 `此 Bot ID 已被使用` 的持久化与逻辑对账缺陷。
  - **跨重启与跨窗口持久回执**：确认回执改以稳定会话 ID（`storedSessionId`）+ 草案内容 64 位指纹持久化到 `oria:bot-draft-receipts:v1`，免疫流式消息重载后的 ID 漂移与槽位串台，并支持多窗口实时同步。
  - **历史卡片零回执自动自愈**：对更新前已创建但尚未写入本地回执的历史消息卡片，启动加载实时伙伴名录与群聊列表后自动核对并收敛为单色已创建回执（「已创建伙伴 · 名称 · 前往对话 ↗」 / 「已创建群聊 · 名称 · 进入群聊 ↗」）。
  - **删除/解散后诚实态与并发自愈**：先前确认创建的伙伴或群聊若后续被移除/解散，诚实展示「已移除 / 已解散」并隐藏失效跳转按钮；手动「微调名称」改为已有 ID 时保留真实重名校验提示，未改名但被其他窗口并发创建时自动静默刷新并收敛。

## What's new in 1.0.0-beta.9

- **Durable receipts & live roster reconciliation for in-chat Bot and Group draft cards**: Fixed the persistence and source-of-truth bug where confirmed `oria-bot-draft` and `oria-group-draft` cards reverted to pending "Create Bot / Create Group" states after closing, restarting, or upgrading Oria and threw `This Bot ID is already in use` on click.
  - **Restart-safe & cross-window durable receipts**: Creation receipts are now persisted in `oria:bot-draft-receipts:v1` keyed by durable `storedSessionId` + 64-bit draft content fingerprint, surviving streaming-to-SQLite ID changes without slot collisions and syncing live across windows.
  - **Zero-receipt healing for pre-existing transcripts**: Historical cards created before this update reconcile immediately against the live Bot roster and Group room list, collapsing directly into settled monochrome receipts with working navigation.
  - **Honest removed/disbanded states & concurrent self-healing**: Deleted Bots and disbanded Groups settle honestly as "Removed / Disbanded" without broken navigation buttons, while manual custom-name collisions remain editable with validation feedback and unedited concurrent duplicates auto-refresh to converge.

---

# Oria Beta 1.0 (1.0.0-beta.8)

[公测版 · Public beta](https://github.com/Audrey-cn/Oria/releases/tag/v1.0.0-beta.8) · 1.0.0-beta.8

## 本次更新

- **离线升级与启动扫描 4 层健壮性重构**：按资产风险对实例目录分层治理——用户扩展目录（`skills/`、`plugins/`、`hooks/`、`scripts/` 及各伙伴同类目录）内的外部软链/硬链不再误杀启动，备份时绝不跟随或泄露外部目标，真实引擎升级时安全保留原软链；根目录与各伙伴的缓存/运行态/日志目录统一豁免；核心数据库、配置、凭据、记忆与托管根路径继续保持零妥协 fail-closed 安全校验。
- **多伙伴（Named Profile）数据库正式纳入离线升级与恢复**：消除历史版本在内核升级时拒绝 `profiles/<name>/state.db` 的阻断缺陷，为全部伙伴库提供统一的只读快照、降级拦截、SHA-256 清单备份、离线迁移行数守恒校验与独立恢复支持。
- **纯壳版本更新轻量快路径**：仅应用壳版本变更（内置引擎版本、commit 与数据库 schema 不变）时，直接完成核心与各伙伴库只读兼容检查并原子推进版本标记，不再触发 4× 全盘空间预检或全树遍历。
- **遗留持久化文件与本地存储全面迁入 Oria 规范命名**：桌面主库（`oria.db`，带 WAL checkpoint 原子迁移）、引擎元数据标记（`.oria-compatibility.json`、`.oria-initialized.json`、`.oria-backup.json`、`.oria-recovery.json`）、本地快照目录（`.oria-snapshots`）及渲染层设置/快捷键/模型商键全部启用双读平滑迁移与自动退场，兼容并无缝恢复历史公测备份。
- **启动可观测性与修复页体验闭环**：主进程记录脱敏结构化升级诊断日志（仅保留错误码与实例内相对路径，不暴露宿主机绝对路径或机密）；遇到启动兼容性拦截时，`AppBootSplash` 直接放行至 `<OriaEngineRepair />` 不再卡死在无效重试；修复页现统一覆盖工作台与伙伴两种落地视图，彻底消除伙伴模式下遮挡修复界面的问题。

## What's new in 1.0.0-beta.8

- **Four-layer startup & offline upgrade resilience**: Replaced blanket zero-tolerance tree scanning with risk-tiered path governance. User-managed symlinks and hardlinks inside real ecosystem directories (`skills/`, `plugins/`, `hooks/`, `scripts/`, at both root and named profiles) no longer block startup, are never dereferenced into backups, and are safely preserved across real engine upgrades. Transient caches, logs, and runtime folders are excluded consistently across root and profiles, while core databases, configs, credentials, memories, and managed roots stay strictly fail-closed.
- **Full named-profile database upgrade & restore pipeline**: Multi-Bot `profiles/<name>/state.db` databases are now backed up, schema-downgrade-guarded, offline-migrated with session/message row conservation checks, and cleanly restorable alongside the root database.
- **Fast path for app-shell-only updates**: Shell-only version bumps (unchanged engine version, commit, and schema) verify root and named-profile database compatibility read-only and update markers atomically without triggering a 4× full-tree disk precheck or redundant backup.
- **Canonical Oria storage & metadata migration**: Desktop SQLite storage (`oria.db` via WAL-checkpointed atomic adoption), engine metadata markers (`.oria-compatibility.json`, `.oria-initialized.json`, `.oria-backup.json`, `.oria-recovery.json`), snapshot directories (`.oria-snapshots`), and renderer localStorage keys (`oria-settings`, `oria-keybindings`, `oria-provider-*`) now write canonical Oria names while dual-reading and smoothly retiring legacy files and backups.
- **Upgrade observability & repair UI closure**: Main process logs sanitized structured failure diagnostics (error code and in-instance relative path only); `AppBootSplash` routes permanent compatibility blocks directly to the repair view instead of looping on ineffective retries; and `<OriaEngineRepair />` now takes precedence over both Workbench and Bots landing modes.

---

# Oria Beta 1.0 (1.0.0-beta.7)

[公测版 · Public beta](https://github.com/Audrey-cn/Oria/releases/tag/v1.0.0-beta.7) · 1.0.0-beta.7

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
