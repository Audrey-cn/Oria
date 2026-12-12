<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/oria-header-dark.png" />
  <img src="docs/assets/oria-header-light.png" width="100%" alt="Oria 光屿 · 纸船和它的八位伙伴" />
</picture>

[English](README.md) · **简体中文**

**Oria 光屿是一款面向软件开发的多智能体桌面工作台。**

让伙伴在独立工作树里并行改代码。你审查差异、核对交付，把验证过的做法留给下一个任务。

[下载 Beta 1.0](#下载) · [工作台](#工作台) · [Oria Core](#oria-core) · [RPE](#文件验真) · [插件与技能](#插件与技能) · [陪伴模式](#陪伴模式) · [从源码运行](#从源码运行)

</div>

## Oria Core 与 RPE 如何分工

**Oria Core 是我们为桌面开发维护的执行引擎。** 给独立伙伴开启[工程严格模式](#oria-core)后，内置工具要改已有文件，必须在本轮任务里先读过它。构建日志过长时，引擎把全文归档到本机，让模型先看预览。

**RPE 是本地文件执行与校验内核。** 导出失败任务时，模型提出用哪个文件、按什么条件筛选、把结果存到哪里。你确认方案并启动后，RPE 在本机筛选、校验并生成回执，省去了模型逐行重写整张表的开销。

在 [RPE 2.3.2 的 7 步工程对照](docs/demo/ci-retries/README.zh-CN.md#内核对照)中，MiMo v2.6 Pro 直接处理数据用了 **33,819 Token**，通过 4 步。让模型给参数、RPE 做文件处理，用了 **727 Token**，通过 7 步。历史测试按脚本判定，部分直接输出以 RPE 文件为参照。

### 在 Oria 里能验证什么

<picture>
  <source media="(max-width: 600px)" srcset="docs/assets/oria-evidence-zh-mobile.svg" />
  <img src="docs/assets/oria-evidence-zh.svg" width="100%" alt="三项离线验证。2,000 行日志从 22,000 降到 601 Token。87 行导出结果全部与独立复算一致。8 组可复用请求全部命中，另 32 组均未误用旧参数。" />
</picture>

- **省在哪里？** 对[2,000 行模拟日志](docs/demo/ci-retries/README.zh-CN.md#日志开销)，严格模式只返回预览和归档路径，单次工具输出少了 **21,399 Token**。同样测了 20 行和 10,000 行，前者两种模式都返回原文，后者都归档，均未额外节省。
- **怎么知道结果对了？** [独立脚本](docs/demo/ci-retries/README.zh-CN.md#从报表到文件)从 2,000 个任务重新选出失败项，逐行核对 RPE 导出的 87 条记录。我们又改了副本的一个字节，回执里的 SHA-256 随即对不上。前一步查筛选逻辑，后一步查文件有没有变。
- **下次能少说什么？** [40 组离线对照](docs/demo/ci-retries/README.zh-CN.md#复用命中)中，有 8 组可以沿用上次的去重或格式设置。空历史时命中 0 组，加入模拟回执后命中 8 组。换工作区、改要求等其余 32 组都没有误用旧参数。

_三项验证使用合成数据，分别衡量单次工具输出、一个文件和参数提示。整段对话的费用与实际项目成功率会随任务变化。_

## 插件与技能

**插件提供工具和技能，Skill 记录完成任务的步骤。**

- **找现成的排查方法。** 「技能与插件」里可以按需启用插件。公开版的 4 个[内置插件包](resources/plugins/builtin)包含 61 份 `SKILL.md`。用 [Superpowers](resources/plugins/builtin/superpowers/6.2.0/skills/systematic-debugging/SKILL.md) 追查根因，用 GitHub Code Review 审查改动，用 Excalidraw 画调用关系，或用 Skills Collection 编写自己的技能。
- **只读用得上的说明。** 在[四个包都启用的测试](tests/unit/plugin-skill-runtime.test.ts)里，`skill.search` 搜索 `test failure` 就能找到 `systematic-debugging`。先返回名称和简介，`skill.load` 再按名称分段读取。同一轮重复请求同一段时只提示已读。[插件声明不授予权限](electron/modules/plugins/README.md)，停用插件会让它提供的技能退出匹配。
- **保存团队自己的检查步骤。** 在 Oria Core 里用 `/learn` 从对话或资料提炼 Skill，例如“先复现乱序，再测重复投递，最后核对导出文件”。[技能提案](tests/unit/skill-progressive-disclosure.test.ts)由你审阅后安装。启用记忆后，同一配置、同一工作区里曾用过的[闲置或归档技能](runtime/oria-engine/tests/agent/test_oria_skill_recall.py)可以再次被建议，最多 3 条，由你决定是否启用。
- **复用应用连接。** [连接器](electron/modules/connectors/README.md)支持[多个插件分别绑定同一账号](tests/unit/connector-account-bindings.test.ts)。解除其中一个绑定，另一个仍然保留。账号授权后，系统还会单独检查工具是否可用。
- **让检查定期运行。** 用[自动化模板](src/modules/oria-shell/model/automationRecipes.ts)启用「晨间工作区简报」，工作日 9 点就能汇总近期提交、未提交改动和待办。也可以单独开启周一的依赖与安全周检。

### 哪些参数可以沿用

> 按上次的筛选列筛选 next.csv，只保留值为 windows-latest 的行，另存为 out.csv。

[这条请求](tests/unit/rpe-filter-reuse.test.tsx)省略了列名。上次验真通过的操作用的是 `runner` 列和“等于”，同一配置、工作区和表头下，Oria 会把这两项提示给模型。筛选值只取这次的 `windows-latest`。如果你没给新值，系统不会从旧表里猜一个。

连续三次以同一版本和设置通过验真，Oria 可以提议把这套设置作为默认值，等你批准。新要求优先，撤回的规则不再提示。想让另一个本地配置的伙伴使用同一条规则，可以在同一工作区[单独分享](electron/modules/rpe-workflow/README.md#sharing-a-verified-recipe)，接收方仍需明确要求使用。每份新提案都要重新确认。

## 陪伴模式

**写代码时，纸船可以留在桌面边缘。** 在「设置 → 常规与外观」开启「关闭窗口时切为桌面伴侣」。伙伴在后台跑任务，有请求时，小窗优先显示待审批项。你可以细看、拒绝或仅允许这一次。交付后，点「在工作台打开」回到对应结果。

<picture>
  <source media="(max-width: 600px)" srcset="docs/assets/oria-companion-zh-mobile.png" />
  <img src="docs/assets/oria-companion-zh.png" width="100%" alt="桌面伴侣小窗展示写入回归测试的审批请求，以及含 87 条记录的失败清单交付入口。" />
</picture>

_用[实际小窗组件](src/companion/CompanionMicroPanel.tsx)和预设数据演示两种状态。图中是普通工具审批，RPE 文件提案需回工作台确认并执行。_

快捷键可用时，macOS 按 **⌥ Space**，Windows 和 Linux 按 **Alt+Space**。可以切换对话、拖入文件、语音输入，或选择窗口截图，预览后再发送。开启「夜间灵感」和「陪伴模式灵感轻提醒」后，空闲时还能收到灵感气泡。免打扰时保持安静，选中灵感可先放进草稿。

### 桌面伴侣

首席助理默认是纸船。你还可以选择纸飞机、小书、小云、月牙、小星、小杯、小铃、信封，或上传照片。九款小物在侧栏、对话和伴侣小窗使用同一套形象，待机时会看向鼠标，执行时各有自己的动作。

<picture>
  <source media="(prefers-reduced-motion: reduce)" srcset="docs/assets/oria-companions-still.svg" />
  <img src="docs/assets/oria-companions.svg" width="100%" alt="桌面伴侣组件微缩演示。纸船摇晃、纸飞机滑行、小书翻页，每位伙伴都有自己的工作动作。" />
</picture>

## 第 11 次构建失败了，为什么报表还是绿色？

`build-0069` 的第 11 次构建失败了。第 3 次的成功通知却在这时才送到，覆盖了最新结果。Oria Core 读取汇总脚本，改成按编号保留每个任务的最新结果。我们把同样的 10,000 条模拟 CI 事件交给修复前后的程序，逐个比对 2,000 个任务。

<picture>
  <source media="(max-width: 600px)" srcset="docs/assets/oria-ci-zh-mobile.svg" />
  <img src="docs/assets/oria-ci-zh.svg" width="100%" alt="乱序回放中，漏报从 41 降至 0，误报从 185 降至 0。修复后识别出 87 个失败任务，RPE 导出的 87 行与独立复算一致。" />
</picture>

**修复后，41 个漏报和 185 个误报都消失了。** RPE 从修复后的报表导出 87 条失败记录。独立脚本逐行比对，并验证副本哪怕只改一个字节，也会与回执上的 SHA-256 不符。

[看补丁与四种回放](docs/demo/ci-retries/README.zh-CN.md) · [查看结果数据](docs/demo/ci-retries/result.json) · [查看 RPE 校验代码](docs/demo/ci-retries/verify_delivery.py)

_本例用 Oria Core 调用 MiMo 生成补丁，另用测试脚本模拟确认并运行随包 RPE。数字衡量这个程序修复前后的差异。_

## 工作台

**从一个仓库开始。** 打开项目后，Oria 根据近期对话、提交和文件变动提出下一步建议。点选只会填入草稿。你可以先写清改动范围、验收命令和不能动的文件。

- **并行开发。** 给修复和重构各开一棵 [Git 工作树](electron/modules/worktree/README.md)。清理受管工作树前会核对仓库和路径，有未提交改动或终端仍在使用时会拒绝删除。正常移除任务会保留分支。
- **跟进执行。** 在计划里逐条评论，运行中补充要求，从终端输出跳回文件。做前端时，在本机预览页面，复制截图或保存 PNG 交给设计师核对。
- **提交前审查。** 选择「仅已暂存」检查这次准备提交的差异。预览后若暂存内容变了，旧预览会失效，需要重新核对。超大差异可能省略部分内容。[审查范围与快照测试](tests/unit/code-review-staged-preview.test.ts)

### 熟悉的开发工具，在 Oria 里怎么用

| 已有工作习惯                                                                                                      | 在 Oria 里可以接着做的事                                                                                                      |
| ----------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| 用 [`Codex`](https://openai.com/index/introducing-the-codex-app/) 或 [`Orca`](https://orca.dev/docs) 并行处理分支 | 独立伙伴可以选本机 `OpenAI CLI`（`Codex CLI`）。工作台把任务和受管工作树关联，清理时检查仍在使用它的会话。                    |
| 用 [`Claude Code`](https://code.claude.com/docs/en/overview) 从终端改代码、跑命令                                 | 给独立伙伴选本机 `Claude Code`，指定工作目录，在收件箱处理待审批项和交付。也可把实现与复核拆给[两位伙伴](#两位伙伴如何交接)。 |
| 用 [`Hermes Agent`](https://hermes-agent.nousresearch.com/ai-agent-platform) 管理技能与长期记忆                   | 选 Oria Core，使用桌面的工程严格模式、持久队列和 RPE 提案审阅。下节列出针对固定上游版本做的改造。                             |
| 在 [`Grok Bot`](https://x.ai/news/introducing-grok-bot) 这类助手里派活                                            | 让[伙伴](#伙伴)在后台准备报告。定时任务分别显示运行和发送状态，方便判断该查代码还是查投递。                                   |

本机 CLI 需要单独安装和登录。各引擎沿用自己的工具和权限机制。

## Oria Core

Oria Core 0.22.7 是我们基于[固定上游版本](runtime/engine-manifest.json)持续维护的执行引擎。工作台和桌面伴侣共用本地运行服务。引擎管理会话、工具执行与审批，桌面主进程核实窗口和工作区身份，独立的 RPE Host 负责支持的文件操作。[架构说明](docs/ARCHITECTURE.md) · [逐文件改造记录](runtime/engine-localizations.json)

**防止改错文件。** 独立 Oria Core 伙伴开启[工程严格模式](runtime/oria-engine/tests/gateway/test_engineering_strict_mode.py)后，内置文件工具修改已有文件前，必须在同一任务、同一轮先读过它。批量补丁先检查所有目标。新建文件不受此限制，这条规则也不覆盖任意 Shell 命令或外部 CLI。

**保留调试依据。** 严格模式下，超出预算的命令日志在模型上下文里只保留预览。完整输出成功写入当前配置的归档目录后，预览会附上路径。可回查失败堆栈，避免整段构建日志挤占后续对话。

**应对中断和重试。** [下一轮队列](docs/decisions/0012-oria-core-native-turn-queue.md)会持久保存。停止当前轮次会暂停队列，后续指令仍在。[工具执行回执](runtime/oria-engine/tests/gateway/test_tool_effect_receipts.py)帮助识别同一步的重复请求和迟到结果。对[支持补投的定时任务](runtime/oria-engine/tests/cron/test_oria_redelivery.py)，只有明确在发送前失败、内容和目标仍可核对时，才允许补投。

**保护工作区和凭据。** 桌面主进程核对窗口归属、会话和审批版本。[凭据库](tests/unit/secret-vault-service.test.ts)在系统加密不可用时拒绝保存，界面读取只返回元数据。日志分段输出时，脱敏器也会检查跨段匹配。外部工具的权限和网络去向仍需你确认。[安全边界](SECURITY.md#security-model)

[查看本次专项回归](docs/demo/ci-retries/README.zh-CN.md#专项回归) · 5 个核心测试文件 144 项通过，12 个桌面测试文件 222 项通过。

## 文件验真

**代码测试说明程序算得对不对，文件回执说明你拿到的是哪一版。** 对支持的 CSV 和 JSON 操作，模型先起草提案。Oria 再从本机 RPE Harness 2.3.2 读取待审版本。你确认的是这个版本的内容摘要和修订号。

1. **审阅。** 在工作台核对输入、拟执行的操作和输出位置。
2. **确认。** 批准当前看到的版本，此时还没有写入交付文件。
3. **执行。** 单独启动已确认的操作。后台伙伴不能代你确认或执行提案。
4. **核对。** 打开文件并查看回执。任务完成和验真通过分别显示。SHA-256 一致可以核对交付时的文件内容，业务规则和交付后的修改仍需另行检查。

[已验证参数的匹配规则](electron/modules/rpe-workflow/README.md#reusing-a-verified-choice) · [提案审阅机制](electron/modules/rpe-workflow/README.md) · [后台执行](electron/modules/bot-task-runner/README.md) · [交付与签收](electron/modules/bot-task-ledger/README.md)

## 下载

**[Oria Beta 1.0](https://github.com/Audrey-cn/Oria/releases/tag/v1.0.0-beta.4) · 首次公测 · 构建号 1.0.0-beta.4**

按电脑系统选择一个文件。装过旧版请先备份重要项目和配置，完全退出 Oria 后再安装。新版可能替换旧版并读取原有数据。

| 平台               | 下载                                                                                                                                                                                                         |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| macOS · Apple 芯片 | [DMG](https://github.com/Audrey-cn/Oria/releases/download/v1.0.0-beta.4/Oria-1.0.0-beta.4-arm64.dmg) 或 [ZIP](https://github.com/Audrey-cn/Oria/releases/download/v1.0.0-beta.4/Oria-1.0.0-beta.4-arm64.zip) |
| Windows · x64      | [安装程序](https://github.com/Audrey-cn/Oria/releases/download/v1.0.0-beta.4/Oria-Setup-1.0.0-beta.4.exe)                                                                                                    |
| Linux · x64        | [AppImage](https://github.com/Audrey-cn/Oria/releases/download/v1.0.0-beta.4/Oria-1.0.0-beta.4.AppImage)                                                                                                     |

Linux 请用普通账号先运行 `unshare -Ur true`。如命令失败，请暂缓运行此 AppImage，该环境下上游启动器可能关闭 Chromium 沙箱。

安装前核对 [SHA-256 校验值](https://github.com/Audrey-cn/Oria/releases/download/v1.0.0-beta.4/SHA256SUMS.txt)。Mac 版使用临时签名，未经 Apple 公证。Windows 安装程序未签名。请保持系统安全防护开启。本次未提供 Intel Mac 安装包。

**以后怎么更新？** 打开「设置 → 关于与诊断」即可检查。启动后如有新版本，Oria 会提醒你。在支持的 Windows 和 Linux 安装中，点击「下载更新」可查看进度。先保存工作，确认后再重启安装。Mac 或不支持应用内安装的环境会提供[官方下载入口](https://github.com/Audrey-cn/Oria/releases)。[更新记录](CHANGELOG.md)

**先试一下，不用密钥。** 首次打开点「看本地示例」，看看怎样把 36 人报名的活动笔记拆成两件待办。也可以粘贴自己的笔记，每行一件事，点「整理成清单」。这个练习只在本机运行，不保存笔记，也不会发消息。

## 两位伙伴如何交接

**满 50 美元免运费，为什么刚好 50 美元还收了 5 美元？** 一位伙伴修正条件，你验收后再启动下一阶段，让另一位伙伴复核。复核者会看到上一步的说明和已列出的文件路径，需要有权限打开对应文件。

<picture>
  <source media="(max-width: 600px)" srcset="docs/assets/oria-handoff-mobile-zh.webp" />
  <source media="(prefers-reduced-motion: reduce)" srcset="docs/assets/oria-handoff-still-zh.webp" />
  <img src="docs/assets/oria-handoff-zh.gif" width="100%" alt="第一位伙伴修正免邮条件。用户验收后，复核者重跑测试，确认 49.99 美元收取运费，50 和 50.01 美元免运费。" />
</picture>

_交接示意使用预设数据。图中是修正后的副本，8 项测试全部通过。[打开原始练习和后台任务录屏](docs/demo/parcelkit/README.zh-CN.md)，可以亲手复现修正前的 1 项失败。_

## 远程电脑

**想换台电脑跑任务？** 可以在本机看结果，把命令交给指定的远程环境。先核对目标设备和目录，再决定是否授权控制。

| 执行环境                                                        | 使用方式                                                                                                          |
| --------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| 本机                                                            | 在本地文件夹或独立的 Git 工作树中处理项目。                                                                       |
| [Docker 桌面](docker/bot-desktop/README.md)                     | 准备专用 Linux 桌面，按需连接画面。                                                                               |
| [SSH 工作区](electron/modules/ssh/README.md)                    | 核对主机、系统和工作目录。Bash 命令后端支持 Linux、macOS 和明确指定的 WSL 发行版。这条路径不支持原生 PowerShell。 |
| [Android 口袋电脑](docs/guides/android-omarchy-bot-computer.md) | 先在兼容设备上部署 Omarchy，配置 SSH，并让 VNC 仅监听回环地址。                                                   |

设备面板分别显示网络是否可达、画面是否已连接、目前能否控制。远程命令目标无法核实时会停止执行，核对设备和目录后再试。

## 伙伴

**把工程任务留在后台。** 让一位伙伴追查失败测试，另一位整理发布说明。回到收件箱就能看到哪些步骤还在等你批准。[后台执行机制](electron/modules/bot-task-runner/README.md)

### 从一条消息追到一行代码

**海报写晚上 7 点，日历怎么成了 8 点？**

<picture>
  <source media="(prefers-reduced-motion: reduce) and (max-width: 600px)" srcset="docs/assets/oria-premiere-zh-mobile-still.svg" />
  <source media="(prefers-reduced-motion: reduce)" srcset="docs/assets/oria-premiere-zh-still.svg" />
  <source media="(max-width: 600px)" srcset="docs/assets/oria-premiere-zh-mobile.svg" />
  <img src="docs/assets/oria-premiere-zh.svg" width="100%" alt="纸船发现伦敦首映的邀请晚了一小时。把导出时间从 19:00 UTC 改为 18:00 UTC，伦敦就是晚上 7 点，纽约是下午 2 点。" />
</picture>

把海报、活动页和日历邀请里的时间贴给纸船。试着只说你关心的事。

> 请统一换算成伦敦时间，找出哪份写错了。先告诉我原因，别改文件。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/oria-bots-dark-zh.png" />
  <img src="docs/assets/oria-bots-light-zh.png" width="100%" alt="纸船对照三份时间，发现日历邀请把 18:00 UTC 写成了 19:00 UTC。" />
</picture>

_伙伴和工作台截图使用同一组预设数据。7 月的伦敦比 UTC 快一小时，邀请里的 19:00 UTC 到了伦敦就变成了 20:00。_

<details>
<summary>用同一个首映例子看工作台如何显示修改建议。</summary>

**先看改动后的时间，再决定要不要重新生成邀请。** 在工作台打开日历项目，请伙伴指出应该改哪一行。把 `calendar.ts` 里的导出时间从 `19:00Z` 改为 `18:00Z`，同一场首映就会显示为伦敦 19:00、纽约 14:00。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/oria-workbench-dark-zh.png" />
  <img src="docs/assets/oria-workbench-light-zh.png" width="100%" alt="工作台展示日历导出的单行修改建议，以及伦敦和纽约对应的当地时间。文件尚未改动。" />
</picture>

</details>

- **分配任务。** 为每位伙伴选好工作目录、执行引擎和审批方式。
- **切换对话。** 各会话单独保留草稿。迟到的工具回执仍归属原来的那一轮。收起执行过程，正文和交付附件仍然可见。
- **接收交付。** 在收件箱打开简报或文件。「标为已收到」只更新收件状态。是否批准执行、是否验收这一阶段，都由你另行决定。
- **中断后继续。** 重启后，符合条件的过夜任务会从检查点发起新尝试。普通中断任务等你手动恢复。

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
