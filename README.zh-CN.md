<div align="center">

<picture>
  <source media="(prefers-reduced-motion: reduce) and (max-width: 600px)" srcset="docs/assets/oria-island-mobile-still.svg" />
  <source media="(prefers-reduced-motion: reduce)" srcset="docs/assets/oria-island-still.svg" />
  <source media="(max-width: 600px)" srcset="docs/assets/oria-island-mobile.svg" />
  <img src="docs/assets/oria-island.svg" width="100%" alt="Oria 光屿" />
</picture>

[English](README.md) · **简体中文**

[![CI](https://github.com/Audrey-cn/Oria/actions/workflows/ci.yml/badge.svg)](https://github.com/Audrey-cn/Oria/actions/workflows/ci.yml) [![Release](https://img.shields.io/github/v/release/Audrey-cn/Oria?include_prereleases&label=release)](https://github.com/Audrey-cn/Oria/releases) [![License](https://img.shields.io/github/license/Audrey-cn/Oria)](LICENSE)

# 一张工作台，带一支 AI 开发团队

Oria 是开源的多智能体开发工作台。用 [Oria Core](#oria-core)、`Codex CLI` 或 `Claude Code` 并行开发。<br>
在一处审查代码、重跑测试，用 [RPE](#文件验真) 在本机核对交付文件。

**[先试一次报表纠错，无需密钥](docs/demo/ci-retries/README.zh-CN.md#build-0069)** · [下载 Beta 1.0](#下载) · [源码启动](#从源码运行)

macOS · Windows · Linux

[参与 Oria · 中文上手、键盘操作、设备共测](CONTRIBUTING.md#join-in)

</div>

<picture>
  <source media="(max-width: 600px)" srcset="docs/assets/oria-release-review-zh-mobile.png" />
  <img src="docs/assets/oria-release-review-zh.png" width="100%" alt="Oria 工作台中，伙伴查出迟到的成功通知覆盖了失败结果。回放 10,000 条事件后，修复前漏报 41 个、误报 185 个，修复后均为零。" />
</picture>

_工作台截图使用示例对话，补丁和回放结果来自[可复现实验](docs/demo/ci-retries/README.zh-CN.md#一次真实的代码修改)。_

## 发布前，揪出 41 个漏报

**用 Python 3 在仓库根目录试一次。** 第 11 次失败和第 3 次成功，哪一条应该进报表？

```sh
python3 -B docs/demo/ci-retries/explain.py
```

看最后两行。旧函数选了最后送达的 `3  passed`，修复后按编号选中 `11  failed`。[回放全部四种顺序](docs/demo/ci-retries/README.zh-CN.md#独立回放)只使用仓库里的代码和模拟事件，无需安装 Oria 或调用模型。

**补丁来源**　Oria Core 在一次历史运行中调用 MiMo 修改了[汇总函数](docs/demo/ci-retries/README.zh-CN.md#一次真实的代码修改)。模型没有看到验收数据。

**回放 10,000 条模拟事件，41 个漏报、185 个误报全部归零。** 混排、逆序、顺序和重复投递四种情况下，修复后的脚本都为 2,000 个任务选对了构建。

**交付前，再验一次文件。** 实验脚本提交固定的 `status = failed` 筛选提案，模拟用户确认后单独启动 **RPE**。导出的 `failed.csv` 与独立复算的 87 条记录逐行吻合。副本改动一个字节，SHA-256 就不再匹配。

[看四种回放结果](docs/demo/ci-retries/result.json) · [检查 RPE 验收脚本](docs/demo/ci-retries/verify_delivery.py) · [查看提案和权限边界](#文件验真)

## 把 Token 留给推理

**让模型给出规则，RPE 在本机跑完数据。** 一份 200 行的 CSV，模型只需指定去重列。保留首次出现的记录、原始行序和编号开头的零，都交给 RPE。

在 [RPE 2.3.2 的七步工程对照](docs/demo/ci-retries/README.zh-CN.md#内核对照)里，MiMo v2.6 Pro 直接处理数据用了 **33,819 Token**，通过 4 步。接入 RPE 后用了 **727 Token**，通过 7 步。历史测试中，部分直接输出以 RPE 文件为参照，两个步骤由本地代码完成，无需调用模型。

<picture>
  <source media="(max-width: 600px)" srcset="docs/assets/oria-evidence-zh-mobile.svg" />
  <img src="docs/assets/oria-evidence-zh.svg" width="100%" alt="三项离线验证。2,000 行模拟日志从 22,000 降至 601 Token。87 行交付全部与独立复算一致。8 组可复用请求全部命中，另 32 组没有误用。" />
</picture>

上图是 Oria 仓库中的三项独立验证。[日志计数](docs/demo/ci-retries/README.zh-CN.md#日志开销)只测一次工具返回，[文件核对](docs/demo/ci-retries/README.zh-CN.md#从报表到文件)只测这份 CSV，[复用命中](docs/demo/ci-retries/README.zh-CN.md#复用命中)只测参数建议。数据来自合成样本，不能相加推算整个项目的费用或成功率。

## 工作台

**同一个仓库，几条开发线同时推进。** 一位伙伴修汇总逻辑，另一位在独立的 [Git 工作树](electron/modules/worktree/README.md)里补乱序测试。你可以在计划上逐条评论，从终端跳到出错的文件，打开本地预览核对发布面板。

<picture>
  <source media="(prefers-reduced-motion: reduce) and (max-width: 600px)" srcset="docs/assets/oria-branches-zh-mobile-still.svg" />
  <source media="(prefers-reduced-motion: reduce)" srcset="docs/assets/oria-branches-zh-still.svg" />
  <source media="(max-width: 600px)" srcset="docs/assets/oria-branches-zh-mobile.svg" />
  <img src="docs/assets/oria-branches-zh.svg" width="100%" alt="并行开发示意。两位伙伴分别修复 CI 汇总逻辑、补写乱序测试，最后由你审查两份改动。" />
</picture>

### 两位伙伴如何交接

把“修复”和“复核”分给不同的伙伴。第一位提交说明和文件路径，你验收后再启动第二阶段。让复核者在有权访问的工作区重放补丁，检查旧事件能否再次覆盖新结果。

**提交前只看要发布的改动。** 选择「仅已暂存」，暂存内容一旦变化，旧预览就会失效。超大差异可能省略部分内容。[审查范围与快照测试](tests/unit/code-review-staged-preview.test.ts)

<details>
<summary>已有开发工具怎么接入</summary>

| 已有工作习惯                                                                                                      | 在 Oria 里可以接着做的事                                                                                                      |
| ----------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| 用 [`Codex`](https://openai.com/index/introducing-the-codex-app/) 或 [`Orca`](https://orca.dev/docs) 并行处理分支 | 独立伙伴可以选本机 `OpenAI CLI`（`Codex CLI`）。工作台把任务和受管工作树关联，清理时检查仍在使用它的会话。                    |
| 用 [`Claude Code`](https://code.claude.com/docs/en/overview) 从终端改代码、跑命令                                 | 给独立伙伴选本机 `Claude Code`，指定工作目录，在收件箱处理待审批项和交付。也可把实现与复核拆给[两位伙伴](#两位伙伴如何交接)。 |
| 用 [`Hermes Agent`](https://hermes-agent.nousresearch.com/ai-agent-platform) 管理技能与长期记忆                   | 选 Oria Core，使用桌面的工程严格模式、持久队列和 RPE 提案审阅。详见[引擎改造](#oria-core)。                                   |
| 在 [`Grok Bot`](https://x.ai/news/introducing-grok-bot) 这类助手里派活                                            | 让[伙伴](#伙伴)在后台准备报告。定时任务分别显示运行和发送状态，方便判断该查代码还是查投递。                                   |

本机 CLI 需要单独安装和登录。各引擎沿用自己的工具和权限机制。

</details>

### Oria Core

我们在[固定上游版本](runtime/engine-manifest.json)上维护 Oria Core 0.22.7。工作台和桌面伴侣共用本地服务。引擎管理会话、工具和审批，桌面主进程核对窗口、会话和工作区。

- **先读后改。** 独立伙伴开启[工程严格模式](runtime/oria-engine/tests/gateway/test_engineering_strict_mode.py)后，内置文件工具要修改已有文件，必须在同一任务、同一轮先读过它。多文件补丁先检查全部目标。新文件、任意 Shell 命令和外部 CLI 不受这条规则约束。
- **日志可回查。** 严格模式把过长的输出归档到本机，成功后返回预览和路径。2,000 行模拟日志的单次返回少了 21,399 Token。20 行和 10,000 行两组没有额外节省。
- **中断后有记录。** 停止当前轮次会暂停[持久队列](docs/decisions/0012-oria-core-native-turn-queue.md)，保留后续指令。[工具回执](runtime/oria-engine/tests/gateway/test_tool_effect_receipts.py)帮助识别重复请求和迟到结果。
- **凭据分开保管。** 系统加密不可用时，[凭据库](tests/unit/secret-vault-service.test.ts)拒绝保存。界面只读取元数据，日志脱敏也会检查跨段匹配。

[系统架构](docs/ARCHITECTURE.md) · [逐文件改造记录](runtime/engine-localizations.json) · [专项回归范围](docs/demo/ci-retries/README.zh-CN.md#专项回归)

### 文件验真

对支持的 CSV 和 JSON 操作，模型起草方案，Oria 从独立的 RPE Host 重新读取提案。你确认的是当前版本和内容摘要，执行需要单独启动。后台伙伴不能代你确认或执行。回执用来核对文件内容，业务规则仍需另行验证。

[提案审阅机制](electron/modules/rpe-workflow/README.md) · [后台执行](electron/modules/bot-task-runner/README.md) · [交付与签收](electron/modules/bot-task-ledger/README.md)

## 插件与技能

**下一次排障，从上次验证过的方法开始。**

> 按上次的筛选列筛选 next.csv，只保留值为 windows-latest 的行，另存为 out.csv。

这次没有写列名。如果配置、工作区和表头都没变，Oria 可以从[已验证的操作](tests/unit/rpe-filter-reuse.test.tsx)中找回 `runner` 列和“等于”条件。筛选值只取这次的 `windows-latest`。连续三次以相同版本和设置通过验真，Oria 可以建议设为默认值，由你批准。

- **复用参数。** 另测 40 组 CSV 去重和 JSON 格式化请求。加入模拟回执后，8 组适合复用的请求全部命中，其余 32 组均未误用。你可以[撤回规则](electron/modules/rpe-workflow/README.md#reusing-a-verified-choice)，也可以向同一工作区的另一位伙伴[单独分享](electron/modules/rpe-workflow/README.md#sharing-a-verified-recipe)。接收方需明确要求使用，每次执行仍需确认。
- **复用方法。** 用 `/learn` 把排查步骤提炼成 Skill，审阅[技能提案](tests/unit/skill-progressive-disclosure.test.ts)后安装。开启记忆后，Oria Core 可以建议最多 3 个同一配置和工作区曾用过的[闲置或归档技能](runtime/oria-engine/tests/agent/test_oria_skill_recall.py)，由你选择是否启用。
- **按需加载。** [4 个内置插件包](resources/plugins/builtin)包含 61 份 `SKILL.md`。用 [Superpowers](resources/plugins/builtin/superpowers/6.2.0/skills/systematic-debugging/SKILL.md) 排查故障、GitHub Code Review 审查代码、Excalidraw 画架构图、Skills Collection 创建技能。启用这四个包后，搜索 `test failure` 能[找到排查流程](tests/unit/plugin-skill-runtime.test.ts)，先看简介，选中后分段读正文，同一轮已读片段不重复返回。
- **复用应用连接。** [多个插件可以分别绑定同一账号](tests/unit/connector-account-bindings.test.ts)，解绑一个不影响另一个。[连接器](electron/modules/connectors/README.md)单独检查工具是否可用，[插件声明](electron/modules/plugins/README.md)本身不授予权限。

## 陪伴模式

**大窗口留给代码，纸船留在桌面边缘。** 伙伴在后台工作，小窗优先显示待审批请求。你可以细看、拒绝或仅允许这一次。交付到达后，一键回到对应的工作台任务。

<picture>
  <source media="(max-width: 600px)" srcset="docs/assets/oria-companion-zh-mobile.png" />
  <img src="docs/assets/oria-companion-zh.png" width="100%" alt="桌面伴侣小窗展示写入回归测试的审批请求，以及含 87 条记录的失败清单交付入口。" />
</picture>

_用[实际小窗组件](src/companion/CompanionMicroPanel.tsx)和预设数据演示两种状态。图中是普通工具审批，RPE 文件提案需回工作台确认并执行。_

### 桌面伴侣

在「设置 → 常规与外观」打开「关闭窗口时切为桌面伴侣」。快捷键可用时，macOS 按 **⌥ Space**，Windows 和 Linux 按 **Alt+Space**。拖入文件、语音输入，或选择窗口截图，预览后再发送。开启「陪伴模式灵感轻提醒」，空闲时可以把夜间灵感填入草稿，免打扰时保持安静。

首席助理默认是纸船。你还可以选择纸飞机、小书、小云、月牙、小星、小杯、小铃、信封，或上传照片。九款小物在侧栏、对话和伴侣小窗使用同一套形象，待机时会看向鼠标，执行时各有自己的动作。

<picture>
  <source media="(prefers-reduced-motion: reduce)" srcset="docs/assets/oria-companions-still.svg" />
  <img src="docs/assets/oria-companions.svg" width="100%" alt="桌面伴侣组件微缩演示。纸船摇晃、纸飞机滑行、小书翻页，每位伙伴都有自己的工作动作。" />
</picture>

### 伙伴

让伙伴在后台准备[晨间工作区简报](src/modules/oria-shell/model/automationRecipes.ts)，工作日 9 点汇总提交、工作树和待办。收件箱分别显示运行与发送状态。[支持补投的任务](runtime/oria-engine/tests/cron/test_oria_redelivery.py)只有在确定发送前失败，且内容和目标仍能核对时，才允许补投。

- **托管模式（`/goal` 与离人委派）。** 在对话中表达离人长线目标（如“我睡觉去了，你帮我把测试修完”）或以 `/goal` 开头，即弹出托管启动确认卡。托管直接复用当前伙伴的对话上下文与原生附件，支持运行中实时软纠偏、随时暂停/终止，可在「设置 → 交互与执行」按伙伴调整熔断重试上限，并在结束时交付结构化闭环汇报。
- **渐进式首席助理引导与跨伙伴转发。** 首次进入首席助理 Oria 时，通过四步澄清卡渐进完成建队、协作风格、运行环境与定时巡检配置。右键任意对话气泡或点击气泡底部按钮，可将全文或划选片段连同附言直接转发给其他伙伴或群聊。

<details>
<summary>远程开发、模型选择、记忆与隐私</summary>

## 远程电脑

**想换台电脑跑任务？** 可以在本机看结果，把命令交给指定的远程环境。先核对目标设备和目录，再决定是否授权控制。

| 执行环境                                                        | 使用方式                                                                                                          |
| --------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| 本机                                                            | 在本地文件夹或独立的 Git 工作树中处理项目。                                                                       |
| [Docker 桌面](docker/bot-desktop/README.md)                     | 准备专用 Linux 桌面，按需连接画面。                                                                               |
| [SSH 工作区](electron/modules/ssh/README.md)                    | 核对主机、系统和工作目录。Bash 命令后端支持 Linux、macOS 和明确指定的 WSL 发行版。这条路径不支持原生 PowerShell。 |
| [Android 口袋电脑](docs/guides/android-omarchy-bot-computer.md) | 先在兼容设备上部署 Omarchy，配置 SSH，并让 VNC 仅监听回环地址。                                                   |

设备面板分别显示网络是否可达、画面是否已连接、目前能否控制。远程命令目标无法核实时会停止执行，核对设备和目录后再试。

## 模型、记忆与隐私

- 首次启动可以连接模型，也可以先体验界面，稍后再到设置里选模型。创建独立 Bot 时，可选 Oria Core、`OpenAI CLI`（`Codex CLI`）或 `Claude Code`。独立的「执行与路由」面板还会检测 `Antigravity CLI` 和 `Grok Build`。本地 CLI 需要单独安装并登录。
- **记忆星图**保留知识来源，支持审阅工作流规则和路由调整建议。**夜间灵感**默认关闭，开启后会把相关记忆片段交给所选模型处理。可以手动或定时整理，回看每条灵感所依据的两段原文。模型可跟随默认设置，也可以从同一服务商的可用对话模型中选择。
- Oria 在磁盘保存会话状态。模型服务商、远程设备、CLI 工具、插件、MCP 服务器和语音服务可能接收任务内容。处理敏感材料前，请核对目标、工具权限和附件预览。[查看数据边界](SECURITY.md#security-model)

</details>

## 下载

**[Oria Beta 1.0](https://github.com/Audrey-cn/Oria/releases/tag/v1.0.0-beta.15) · 公测版 · 构建号 1.0.0-beta.15**

按电脑系统选择一个文件。装过旧版请先备份重要项目和配置，完全退出 Oria 后再安装。新版可能替换旧版并读取原有数据。

| 平台               | 下载                                                                                                                                                                                                             |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| macOS · Apple 芯片 | [DMG](https://github.com/Audrey-cn/Oria/releases/download/v1.0.0-beta.15/Oria-1.0.0-beta.15-arm64.dmg) 或 [ZIP](https://github.com/Audrey-cn/Oria/releases/download/v1.0.0-beta.15/Oria-1.0.0-beta.15-arm64.zip) |
| macOS · Intel 芯片 | [DMG](https://github.com/Audrey-cn/Oria/releases/download/v1.0.0-beta.15/Oria-1.0.0-beta.15-x64.dmg) 或 [ZIP](https://github.com/Audrey-cn/Oria/releases/download/v1.0.0-beta.15/Oria-1.0.0-beta.15-x64.zip)     |
| Windows · x64      | [安装程序](https://github.com/Audrey-cn/Oria/releases/download/v1.0.0-beta.15/Oria-Setup-1.0.0-beta.15.exe)                                                                                                      |
| Linux · x64        | [AppImage](https://github.com/Audrey-cn/Oria/releases/download/v1.0.0-beta.15/Oria-1.0.0-beta.15.AppImage)                                                                                                       |

**内置 RPE 2.5.0** · 升级时会复制当前账本，后续新旧记录分别保留。请先处理未完成任务并解除旧组件的版本固定。

**Windows 用户** · 升级前请退出 Oria 并停止网关，完整备份用户数据目录和工作区。退回 Beta.14 或更早版本 时，须另存新版数据，再还原升级前的备份。没有备份请保留 Beta.15。[查看回退说明](runtime/rpe-wheels/UPDATES.md)

Linux 请用普通账号先运行 `unshare -Ur true`。如命令失败，请暂缓运行此 AppImage，该环境下上游启动器可能关闭 Chromium 沙箱。

安装前核对 [SHA-256 校验值](https://github.com/Audrey-cn/Oria/releases/download/v1.0.0-beta.15/SHA256SUMS.txt)。Mac 版使用临时签名，未经 Apple 公证。Windows 安装程序未签名。请保持系统安全防护开启。

**以后怎么更新？** 打开「设置 → 关于与诊断」即可检查。启动后如有新版本，Oria 会提醒你。在支持的 Windows 和 Linux 安装中，点击「下载更新」可查看进度。先保存工作，确认后再重启安装。Mac 或不支持应用内安装的环境会提供[官方下载入口](https://github.com/Audrey-cn/Oria/releases)。[更新记录](CHANGELOG.md)

**先体验再连接模型。** 首次启动可选择「看本地示例」。想直接看工程结果，也可以[离线回放 CI 故障](docs/demo/ci-retries/README.zh-CN.md#独立回放)。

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

## 维护者立场 · 开放研究

我反对 [Anthropic 对语言模型预训练研究采取的内外差别政策](https://www.anthropic.com/news/expanding-safeguards-ai-research)。我请求 Anthropic 及代表其行事的组织和个人自愿停止将本项目用于模型训练、评测或改进 Claude 和 Claude Code。

这是我作为维护者的个人请求，不改变现有授权，不授予额外权利，也不限制独立开发者选择工具。
