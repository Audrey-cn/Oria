# Bot & Workbench 交互卡片统一设计规范

所有内联交互卡片（`ProposalCard`、`ApprovalCard`、`BotPendingPromptCard / Clarify`、`HumanTakeoverCard`、`VaultSecretCard`、`SudoPrivilegeCard`、`BotDraftCard`）必须严格消费 [obsidian-tokens.css](../src/styles/obsidian-tokens.css) 中的统一卡片 Token，严禁在局部样式中写死宽度、色值或圆角。

## 1. 心智分层：气泡内融合 vs 独立卡片

- **属于「伙伴说话的一部分」→ 直接融进当前助手气泡内**（无额外外框、无系统表单头）：
  - `Clarify`（`BotPendingPromptCard` `kind === 'clarify'`）
  - Harness `ClarificationQuestionCard`（`pendingQuestion`）
  - 若上一条消息为助手气泡，直接在气泡下半段用 `1px solid var(--oria-border-hairline)` 轻分割衔接选项与确认按钮；若无铺垫句，则由一个标准 `.bot-message--assistant` 气泡自然承载问题与选项。
- **属于「系统安全边界 / 独立可审阅对象」→ 独立卡片（与气泡严格等宽）**：
  - `ApprovalCard`（高风险审批）、`SudoPrivilegeCard`（提权）、`VaultSecretCard`（密钥保险库）、`HumanTakeoverCard`（远端桌面接管）、`ProposalCard`（深度方案决策）、`BotDraftCard` / `GroupDraftCard`。
  - 在 Bot 面板中，所有独立卡片必须直接挂载在 `.bot-turn--assistant` 容器内，设置 `width: 100%; max-width: 100%;`，与 `.bot-message--assistant` 对话气泡左右边缘完全对齐。
- **阶段连贯**：等待用户输入（`clarify` / `question` / `sudo` / `secret`）时，自动隐藏上方的 `LiveThinking` 动态条，避免中间留白与独立底部 dock 截断滚动条。

## 2. 统一几何与表面 Token（Single Source of Truth）

| Token                           | 默认值                                                                 | 用途                                 |
| :------------------------------ | :--------------------------------------------------------------------- | :----------------------------------- |
| `--oria-card-radius`            | `var(--oria-radius-md)` (`12px`)                                       | 卡片外框圆角（与对话气泡一致）       |
| `--oria-card-radius-inner`      | `8px`                                                                  | 内部选项行、输入框、代码块圆角       |
| `--oria-card-radius-control`    | `6px`                                                                  | 卡片内操作按钮圆角                   |
| `--oria-card-padding`           | `12px 16px`                                                            | 与助手气泡水平 `16px` 内边距垂直对齐 |
| `--oria-card-surface`           | `var(--oria-surface-card)`                                             | 卡片实底（气泡为 `58%` 半透底）      |
| `--oria-card-border`            | `var(--oria-border-subtle)`                                            | 默认描边                             |
| `--oria-card-border-hover`      | `color-mix(in srgb, var(--oria-border), var(--oria-text-primary) 10%)` | 悬停 / 聚焦描边                      |
| `--oria-card-icon-badge-size`   | `28px`                                                                 | 头部左侧图标徽标尺寸                 |
| `--oria-card-icon-badge-radius` | `7px`                                                                  | 头部左侧图标徽标圆角                 |
| `--oria-card-action-height`     | `28px`                                                                 | 卡片操作按钮统一高度                 |

## 3. 控件与收拢态原则

- **图标**：统一使用 `lucide-react` 线框图标（`strokeWidth={1.75}`），头部图标 `14px` 配 `.ncc-card-icon-badge` 徽标，右侧状态标统一 `11px` 胶囊。
- **表单控件**：禁止直接暴露浏览器原生 `radio` / `checkbox` 外观（使用 `.sr-only` 保留键盘与读屏无障碍能力，视觉上使用自定义字母徽标 + `Check` 图标 + 淡强调底色）。
- **完结收拢态**：提案（批准 / 跳过 / 拒绝）、审批、补充信息、接管在结束后统一收拢为静默单行回执条（图标 + 结果摘要），不保留展开态大框。
