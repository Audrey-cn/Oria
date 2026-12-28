# RPE 独立组件更新

## Beta.15 桌面升级 / Desktop upgrade

Beta.15 内置 2.5.0。独立组件的签名渠道不变。升级前完成或取消旧任务，在原版解除旧版本固定，完全退出应用和网关，备份整个用户数据目录和工作区。原本关闭的连接器仍然关闭。受限 JSON 操作需在连接器中启用 RPE，并在会话工作区使用。预填只改输入框，预览会在发送后向当前模型提供文件内容。

新桌面从原版当前选中的账本复制，在 `rpe-workflow/desktop-v1` 使用独立的新版库。原账本、版本选择和关联索引保留。固定旧版、待处理审批或无法核实的记录会暂停工作流。回到原版处理后重启，切勿改名覆盖数据库。回退不会撤销已写出的文件。再次升级如检测到旧账本变化，会询问是否继续使用已保存的新版账本，两边记录不会自动合并或重放。

**Windows** 请先完全退出应用和网关，另存升级后的完整资料，再将升级前的离线备份恢复到原路径并使用原版。不要在旧版直接打开新版资料。没有升级前备份请保留新版。macOS 和 Linux 也建议先备份再切换。

Beta.15 bundles 2.5.0. The separate signed channels are unchanged. Finish or cancel old tasks, unpin the older build, exit Oria and its gateway and back up the entire profile and workspace. The new desktop copies the selected ledger to a separate generation. It preserves the original ledger, selection and links. If the old ledger changes later, resuming the newer copy requires confirmation. Records stay separate and output files persist. On Windows, save the upgraded profile separately and restore the complete pre-upgrade offline backup at its original path before running the previous app. Stay on the newer version if the backup is unavailable.

The independent component rehearsal below targets the Beta.14 base. The installer rehearsal checks the Beta.15 embedded runtime separately.

## 在 Oria 里选择版本

在安装版的连接器列表打开 **RPE-Harness → 详情**。打开「版本管理」可以选择渠道、固定当前版本、回退上一个版本、恢复应用内置版，或用系统文件选择器导入已签名的 `.oria-rpe` 文件。开发环境继续使用本地配置，禁止通过此入口换包。

默认每天检查一次。只有可安装的版本会出现角标和应用内通知。检查不会下载引擎，安装需在本机确认。更新只影响 RPE，所有本机配置共享这项选择。固定版本会关闭安装和回退，仍可查看更新。离线时保留上一次验证通过的列表。

| 渠道           | 可以选择的构建                                               |
| -------------- | ------------------------------------------------------------ |
| 已验证（推荐） | Oria 签名并通过 macOS、Windows 和 Linux 兼容验证的正式版     |
| 上游稳定       | 另含已由维护者验证和签名的上游正式版，可能缺少其他平台的结果 |
| 预览实验       | 另含维护者签名的实验构建和候选版                             |

上游 GitHub Release 只提供版本发现与下载。Oria 检查签名清单的构建来源、基础包摘要、协议和数据库兼容声明后才提供安装。版本号相同的构建不能覆盖当前版本。Beta.12 至 Beta.14 内置 [2.4.2](https://github.com/Audrey-cn/rpe-harness/releases/tag/v2.4.2)，该版本修复了 Windows 上 CSV 和 XLSX 交付时的文件同步错误。Beta.15 和 Beta.16 内置 [2.5.0](https://github.com/Audrey-cn/rpe-harness/releases/tag/v2.5.0)。从 Beta.15 升级到 Beta.16 时，已有的新版账本继续使用。升级前仍须退出应用和网关，离线备份整个用户数据目录和工作区。

有未完成的工作流时，请先处理审批或取消任务，等待进行中的回合结束后再试。安装会在独立环境验证 MCP 和真实文件交付，不会用真实任务做测试。切换前在用户数据目录的 `rpe-workflow/components` 中创建一致的 SQLite 备份。支持双向读取的版本复用原数据库，回退不会用旧备份覆盖新记录。备份包含用户数据，应按原数据库的隐私等级保管。

启动时会重新核签并从本机缓存重建受管环境。共用数据库的组件若失败则尝试上一版和内置版。应用升级替换内置版，或旧任务库缺少组件设置时，会核对未完成的任务。旧提案和未开始执行的旧审批只能查看、取消和核对，请重新提交需要执行的任务。这些记录不会阻止其他窗口新建任务。若发现执行已开始、清理状态不明或无法识别数据库，仍会暂停新任务并保留原库以便排查。手动切换组件仍要求所有任务已结束。

## Beta.13 与 Beta.14 的 2.5 预览组件升级

2.5.0rc1 仅供主动选择「预览实验」的兼容客户端使用。已验证与上游稳定渠道继续使用 2.4.2。请先确认当前安装包支持独立数据库，再检查更新，核对目标版本并确认安装。支持连续升级的客户端读取 `channel-v3.json`，初始内容沿用此前签名。Beta.13 仍读取 `channel-v2.json`，不支持从 RC1 直接升级。使用 RC1 时请先更新桌面客户端，切勿先切回内置版或导入正式版离线包。已发布的 Beta.12 只认识共享数据库，继续读取 `channel.json`，不能直接导入此候选包。不要手动替换内置 wheel。

1. 先结束或取消未完成任务。切换时保持其他写入端关闭。Oria 从包含 WAL 已提交事务的备份生成新库，检查结构、完整性和版本，再一起记录组件摘要和库标识。旧审批不能授权新执行，请重新提交并确认。
2. 回退会备份新版、检查并重新打开原库。新版库保留在 `rpe-workflow/components/ledger-<UUID>.sqlite`，不会合并进旧版。已经交付的文件仍然存在，重复执行前先核对。再次升级会从**当前旧库**新建副本。从 RC1 连续升级会复制当前预览库。回退到上一版会重新打开升级时记录的那一份库；“恢复内置”则直接打开原先的 2.4.2 库。保留相邻的 .parent.json 文件，不能用别的历史库替换。
3. 若设置损坏、活动库缺失或验证失败，请停止操作，保留整个 `rpe-workflow` 目录、组件包和工作区。不要将新版库改名覆盖旧库。恢复时按同一时间点配对设置、组件和库，先在副本上核对记录。

**English.** The 2.5.0rc1 preview uses a separate ledger. Beta.13 stays on channel-v2.json. For a direct upgrade from RC1, first install a desktop that uses channel-v3.json. Stay on RC1 until then. The new build copies the active preview ledger. Rollback reopens the prior generation using its recorded link. Restore bundled reopens the 2.4.2 ledger. Keep all .parent.json files. Beta.12 remains on the original feed. Finish or cancel outstanding work and stop other writers. After switching, resubmit any outstanding request for fresh review. Rollback resumes the original ledger and preserves the new one separately. Delivered files remain on disk. Recheck them before rerunning a task. If the active pair fails validation, preserve the entire workflow directory and recover a matching set on a copy. The verified and upstream stable tracks remain on 2.4.2.

## 降级桌面应用前 / Before downgrading Oria

**Beta.14 → Beta.13**。仅检查更新不会将新清单写进旧版的缓存。若已启用 2.5.0，请先在新版核对并完成或取消任务，解除固定，回退至之前的 RC1 或恢复内置 2.4.2。重启核对后再备份并降级。Beta.13 无法将 2.5.0 直接回退至 RC1。已降级时，请先重新打开兼容的新版，再操作组件。请勿删除账本或修改清单序号。

**Beta.14 → Beta.13**. Checking for updates leaves the older app's catalog intact. If using 2.5.0, finish or cancel tasks, unpin and return to the previous RC1 or restore bundled 2.4.2 in the newer app. Restart, check the selection and back up before downgrading. Beta.13 cannot roll 2.5.0 back to RC1 directly. If already downgraded, reopen a compatible newer desktop first. Keep ledger files and catalog sequences intact.

**Windows 桌面版**。升级前请完全退出 Oria 并停止网关，保留一份升级前的完整用户数据目录和工作区备份。可将原目录移至安全位置，在原路径用核对过的副本升级。直接让 Beta.13 或 Beta.12 打开升级后的数据可能返回 RECOVERY_REQUIRED。回退时先退出并停止网关，另存升级后的整个目录，再将保留的旧版原目录放回原路径并启动旧版。不要混合两份目录。旧版不会显示备份之后的记录。没有升级前备份时请保留现状，继续使用新版并寻求支持。

**Windows desktop**. Quit Oria and stop its gateway before upgrading. Keep the original pre-upgrade user data directory and a workspace backup safe. Upgrade a verified copy at the original path. Opening upgraded data with Beta.13 or Beta.12 can return RECOVERY_REQUIRED. To roll back, quit and stop the gateway, move the entire upgraded profile aside and return the original pre-upgrade directory to its original location before launching the previous version. Do not merge directories. Later records stay with the upgraded profile. Without a pre-upgrade backup, stay on the newer version and seek support.

先结束或取消任务，在应用内回退至内置组件，退出应用并备份完整的 rpe-workflow 目录。若旧应用改写了预览设置，重新打开新版时核对上次的独立账本后再确认连接。取消会暂停 RPE，重启后可重新选择。损坏、缺失或不匹配的记录需先保留整个目录并在副本上核对，切勿按文件时间猜测。主动回退后再次升级会从原库创建新副本。

Finish or cancel outstanding work, restore the bundled component, quit and back up the entire rpe-workflow directory. If a legacy client reset the preview selection, review the previous ledger before reconnecting. Cancel pauses RPE until restart. For missing or inconsistent records, preserve the directory and inspect a copy. Never choose by file date. After an intentional rollback, a new upgrade starts from the original ledger.

## 维护者流程

1. 在 [RPE 上游](https://github.com/Audrey-cn/rpe-harness/releases) 发布递增且唯一的 `vX.Y.Z`，预览版使用 `vX.Y.ZrcN`。保留 `rpe_harness-X.Y.Z-py3-none-any.whl`、来源提交、SHA-256、Host 协议、依赖变化和数据库双向兼容说明。不要重打旧标签。涉及数据库迁移、解释器或依赖变更时先发布新的 Oria 基础包。
2. [兼容性工作流](../../.github/workflows/rpe-component.yml) 每日查找新正式版，也可以手动指定候选版。独立运行器仅有仓库读取权限。每个平台用仓库锁定的依赖验证 Host、工具清单、提案摘要、单独确认与执行、JSON 和 CSV 交付、旧版 → 候选版 → 旧版的数据库往返。工作流不持有签名密钥。
3. 对照上游提交审阅改动，核实该版本包含内置版已采用的本地改进，核对数据库和依赖变化。只从已核对的同一次工作流下载各平台的 `rpe-*.json`，放在同一目录。运行器会执行上游代码，报告仅供审核。禁止在持有私钥的机器上执行待审查的候选包。
4. 在受信任的发行工作站运行签名命令。`ORIA_RPE_SIGNING_KEY_FILE` 指向与 [内置公钥](../../electron/modules/rpe-workflow/component-key.ts) 配对的 Ed25519 私钥文件。私钥保留在仓库之外，禁止提交、输出到日志或上传为构建产物。

```sh
npm run typecheck
node tools/rpe-component-release.mjs discover
node tools/rpe-component-release.mjs sign "$VERSION" verified "$NOTES_FILE" "$REPORT_DIR"
```

签名脚本重新核对官方发行文件的摘要和标签提交，校验报告所对应的基础构建和平台。`upstream` 与 `preview` 在 2.4 系列至少需要发行工作站同平台的隔离运行器报告。2.5 系列所有渠道都必须提供三端独立数据库验证报告，RC1 之后还需三端连续升级、重启和回退验证（host-mcp-continuity-v1），此前的直接升级报告不能替代。不得覆盖旧客户端清单。`verified` 要求三个平台的报告。脚本不会自动推送。

5. 复核 `dist/rpe-channel/channel-v3.json` 后，将其替换到 `runtime/rpe-wheels/channel-v3.json`，通过正常代码审核合入 Oria 的 `master`。已集成组件管理的客户端从该固定路径读取清单，从 RPE 的 GitHub Release 下载签名清单指定的 wheel。可按需转发同目录生成的 `.oria-rpe` 离线包。私钥轮换需通过新的 Oria 安装包分发受信公钥。

## 本地回归

```sh
npx vitest run tests/unit/rpe-component-manager.test.ts tests/unit/rpe-component-sandbox.test.ts tests/unit/rpe-version-panel.test.tsx tests/unit/rpe-update-notice.test.ts
```

本地完整回放使用 `ORIA_VERIFY_RPE_PYTHON` 指向带锁定依赖的打包解释器，或从已准备的开发运行时创建临时副本。没有可用解释器时，涉及真实 Python 的测试会跳过。默认往返样本仅在临时目录改写内置 wheel 的测试版本号并使用临时密钥。该样本不代表上游已发布新的 RPE，也不作为正式发行凭据。

手动运行兼容性工作流时勾选 `bundled`，可在三端检查当前内置包，跳过候选版发现和签发报告。该模式从升级前的 Oria 提交提取原始 2.3.2 包（源自 `e8dd019fb`，与上游同号标签不同），用隔离的解释器创建旧任务，验证升级、审批保护与回退。旧版在 Windows 上仅写入 JSON，新版仍须通过 JSON 和 CSV 交付。要在本地复现，请同时设置 `ORIA_RPE_PREVIOUS_PYTHON` 和 `ORIA_VERIFY_RPE_PYTHON`，分别指向这两个环境。

更新基础包时同步更新 [构建标识](../../electron/modules/rpe-workflow/component-catalog.ts)、锁文件、来源说明和回归样本。清单中的每个构建都绑定基础包 SHA-256。签发下一个序号前确认远端清单未发生变化。

## 未发布候选版验收

在 **RPE component compatibility** 手动选择 \`rehearsal\`。该模式独立于定时发现、正式签发和 \`bundled\`，优先于其他输入。维护者通过代码审查一起更新工作流中的 RPE 提交、版本、构建时间戳、预期 wheel SHA-256 和必要的构建约束。固定样本用不支持受限 JSON 的内置 Host 作旧版对照，升级内置包前须重新审查对照条件。

三个平台分别重建并核对同一个 wheel，使用独立解释器验证安装文件和新旧 Host 的受限操作，再用同一份临时数据库验证安装、交付及回退。组件验收会检查 Vitest 结果，关键用例缺失、重复或跳过均失败。开发机使用带完整锁定依赖的独立 Python 前缀，嵌套虚拟环境可能无法继承上层依赖。

Linux 另在一次性工作区中用候选锁构建解包版，运行 \`node tools/run-electron-tests.mjs --category packaged --profile rpe-candidate\`。该组要求设置 \`ORIA_RPE_VERSION\` 及 \`NEW_CC_SKIP_PACKAGED_E2E=0\`，只使用本地模拟模型和隔离文件。候选桌面验证输入、审批和交付，沿用正式版的组件目录标识，不用于验证发行身份。工作流不上传应用、不签发兼容凭据，正式包仍走原有流程。
