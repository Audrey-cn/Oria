<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/oria-header-dark.png" />
  <img src="docs/assets/oria-header-light.png" width="100%" alt="Oria 光屿 · 纸船和它的八位伙伴" />
</picture>

[English](README.md) · **简体中文**

**Oria 光屿，一款以本地工作区为中心的 AI 桌面应用。**

让伙伴在后台核对问题，回到工作台审阅修改。收到交付后，可以直接打开文件，查看哪些内容已经验证。

[下载](#下载) · [伙伴](#伙伴) · [工作台](#工作台) · [远程电脑](#远程电脑) · [文件验真](#文件验真) · [从源码运行](#从源码运行)

</div>

## 下载

**[Oria Beta 1.0](https://github.com/Audrey-cn/Oria/releases/tag/v1.0.0-beta.4) · 首次公测 · 构建号 1.0.0-beta.4**

按电脑系统选择一个文件。装过旧版请先备份重要项目和配置，完全退出 Oria 后再安装。新版可能替换旧版并读取原有数据。

| 平台               | 下载                                                                                                      |
| ------------------ | --------------------------------------------------------------------------------------------------------- |
| macOS · Apple 芯片 | [DMG](https://github.com/Audrey-cn/Oria/releases/download/v1.0.0-beta.4/Oria-1.0.0-beta.4-arm64.dmg) 或 [ZIP](https://github.com/Audrey-cn/Oria/releases/download/v1.0.0-beta.4/Oria-1.0.0-beta.4-arm64.zip) |
| Windows · x64      | [安装程序](https://github.com/Audrey-cn/Oria/releases/download/v1.0.0-beta.4/Oria-Setup-1.0.0-beta.4.exe) |
| Linux · x64        | [AppImage](https://github.com/Audrey-cn/Oria/releases/download/v1.0.0-beta.4/Oria-1.0.0-beta.4.AppImage)  |

Linux 请用普通账号先运行 `unshare -Ur true`。如命令失败，请暂缓运行此 AppImage，该环境下上游启动器可能关闭 Chromium 沙箱。

安装前核对 [SHA-256 校验值](https://github.com/Audrey-cn/Oria/releases/download/v1.0.0-beta.4/SHA256SUMS.txt)。Mac 版使用临时签名，未经 Apple 公证。Windows 安装程序未签名。请保持系统安全防护开启。本次未提供 Intel Mac 安装包。

**以后怎么更新？** 打开「设置 → 关于」即可检查。启动后如有新版本，Oria 会提醒你。在支持的 Windows 和 Linux 安装中，点击「下载更新」可查看进度。先保存工作，确认后再重启安装。Mac 或不支持应用内安装的环境会提供[官方下载入口](https://github.com/Audrey-cn/Oria/releases)。[更新记录](CHANGELOG.md)

## 伙伴

**伦敦首映定在晚上 7 点，为什么日历显示 8 点？** 把海报、发布页和日历邀请里的时间交给伙伴核对。纸船把三份时间换算到伦敦当地，发现日历邀请晚了一小时。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/oria-bots-dark-zh.png" />
  <img src="docs/assets/oria-bots-light-zh.png" width="100%" alt="纸船对照三份时间，发现日历邀请把 18:00 UTC 写成了 19:00 UTC。" />
</picture>

_界面截图使用预设示例数据。想亲手验证一次，可以运行 [ParcelKit 示例](docs/demo/parcelkit/README.zh-CN.md)，里面保留了一条会失败的测试。_

- **分配任务。** 为每位伙伴选择工作目录、执行引擎和审批方式。在群组里，可以让一位伙伴先实现，等你验收后再交给另一位复核。
- **切换对话。** 各会话单独保留草稿。迟到的工具回执仍归属原来的那一轮。收起执行过程，正文和交付附件仍然可见。
- **接收交付。** 从收件箱跟进后台任务。批准某一步、收到文件、确认签收是三个独立动作。重启后，符合条件的过夜任务会从检查点发起新尝试，普通中断任务等你手动恢复。

### 桌面伴侣

快捷键可用时，macOS 按 **⌥ Space**，Windows 和 Linux 按 **Alt+Space**。在小窗切换对话、拖入文件、语音输入，或选择窗口截图，预览后再发送。小窗优先显示待审批事项，再显示交付回执，点开即可回到对应任务。

首席助理默认是纸船。你还可以选择纸飞机、小书、小云、月牙、小星、小杯、小铃、信封，或上传照片。九款小物在侧栏、对话和伴侣小窗使用同一套形象，待机时会看向鼠标，执行时各有自己的动作。

## 工作台

**找到让首映晚了一小时的那行代码。** 打开日历项目，先让 Oria 给出修改建议。导出文件使用 UTC，7 月的伦敦晚上 7 点应写成 `18:00Z`。看完这一行差异，再决定是否重新生成邀请。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/oria-workbench-dark-zh.png" />
  <img src="docs/assets/oria-workbench-light-zh.png" width="100%" alt="工作台展示日历导出的单行修改建议，以及伦敦和纽约对应的当地时间。文件尚未改动。" />
</picture>

- **接着上次的工作。** 选一个文件夹，或新建独立的 Git 工作树。首页显示待处理事项，并结合近期对话、提交和文件改动推荐下一步。点击建议只会填入草稿，发送前可以继续修改。
- **随时调整方向。** 在计划上逐条评论，执行中补充要求，展开某一步的工具记录，或从终端输出跳到文件。对话里可以审阅差异，打开本轮交付物。
- **控制修改范围。** 使用 Oria Core 的独立 Bot 可以开启工程严格模式。内置文件工具修改已有文件前，必须在当前轮次先读取它。新文件可以直接创建。过长的命令输出保留预览，完整日志另存。独立 CLI 和任意 Shell 命令不受这条文件工具规则约束。

## 远程电脑

先选好伙伴在哪里工作，再核对命令实际发往哪里。能看到远程画面，并不代表已经获准控制那台电脑。

| 执行环境                                                        | 使用方式                                                                                                          |
| --------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| 本机                                                            | 在本地文件夹或独立的 Git 工作树中处理项目。                                                                       |
| [Docker 桌面](docker/bot-desktop/README.md)                     | 准备专用 Linux 桌面，按需连接画面。                                                                               |
| [SSH 工作区](electron/modules/ssh/README.md)                    | 核对主机、系统和工作目录。Bash 命令后端支持 Linux、macOS 和明确指定的 WSL 发行版。这条路径不支持原生 PowerShell。 |
| [Android 口袋电脑](docs/guides/android-omarchy-bot-computer.md) | 先在兼容设备上部署 Omarchy，配置 SSH，并让 VNC 仅监听回环地址。                                                   |

设备面板分别显示网络是否可达、画面是否已连接、目前能否控制。远程命令目标无法核实时会停止执行，核对设备和目录后再试。

## 文件验真

对于支持的文件和表格操作，**RPE Harness 2.3.2** 会记录操作提案、你确认的版本和实际交付的文件。内置 Python 环境包含本地 RPE Host。

1. **审阅。** 在工作台核对输入、拟执行的操作和输出位置。
2. **确认。** 批准当前看到的版本，此时还没有写入交付文件。
3. **执行。** 单独启动已确认的操作。后台伙伴不能代你确认或执行提案。
4. **核对。** 打开文件并查看回执。任务完成和验真通过分别显示。SHA-256 一致可以核对交付时的文件内容，业务规则和交付后的修改仍需另行检查。


[提案审阅机制](electron/modules/rpe-workflow/README.md) · [后台执行](electron/modules/bot-task-runner/README.md) · [交付与签收](electron/modules/bot-task-ledger/README.md)

## 模型、记忆与隐私

- 首次启动可以连接模型，也可以先体验界面，稍后再到设置里选模型。创建独立 Bot 时，可选 Oria Core、`OpenAI CLI`（`Codex CLI`）或 `Claude Code`。独立的「执行与路由」面板还会检测 `Antigravity CLI` 和 `Grok Build`。本地 CLI 需要单独安装并登录。
- **记忆星图**保留知识来源，支持审阅工作流规则和路由调整建议。**夜间灵感**默认关闭，开启后会把相关记忆片段交给所选模型处理。可以手动或定时整理，回看每条灵感所依据的两段原文。模型可跟随默认设置，也可以从同一服务商的可用对话模型中选择。
- Oria 在磁盘保存会话状态。模型服务商、远程设备、CLI 工具、插件、MCP 服务器和语音服务可能接收任务内容。处理敏感材料前，请核对目标、工具权限和附件预览。[查看数据边界](SECURITY.md#security-model)

## 从源码运行

以下命令启动当前检出的分支。新克隆的仓库只包含已经推送到该分支的改动。

准备 Git、Node.js 22.x（至少 22.22.2）、npm 11.11.0 和 uv 0.13.6 或更新版本。macOS 还需要 Xcode Command Line Tools。下方命令适用于 Apple 芯片 Mac。Intel Mac、Windows 和 Linux 请替换为[对应平台的准备命令](docs/QUICKSTART.md#install-and-start)。

```sh
git clone https://github.com/Audrey-cn/Oria.git
cd Oria
node tools/install-locked.mjs
npm run oria-core:python:prepare:arm64
npm run oria-core:python:verify
npm run dev
```

[首次启动](docs/QUICKSTART.md#first-launch) · [架构说明](docs/ARCHITECTURE.md) · [贡献与测试](CONTRIBUTING.md) · [macOS 打包](docs/packaging/macos.md) · [报告安全问题](SECURITY.md#reporting-a-vulnerability)

## 许可与致谢 · License and attribution

Oria 使用 [AGPL-3.0-only 许可证](LICENSE)。

Oria Core 基于 Nous Research 的上游项目 **Hermes Agent** 定制，遵循 [MIT 许可证](runtime/oria-engine/LICENSE)。详见[上游版权声明](runtime/licenses/THIRD_PARTY_HERMES_MIT.txt 'Upstream MIT license')、[源码版本](runtime/engine-manifest.json)、[本地修改记录](runtime/engine-localizations.json)和[第三方声明](THIRD_PARTY_NOTICES.md)，其中包含 RPE Harness 及其依赖的许可信息。
