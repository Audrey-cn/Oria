// 镜像自 Codex v26.818.41509 · 逻辑重写 / 文案逐字转录
// 契约：docs/codex-alignment/2026-08-27-open-side-chat-contract.md §1.3
// `/side` 斜杠命令：打开侧边聊天（Codex `composer.sideSlashCommand.*`）。
// 仿 parseOriaCoreProfileCommand 形态：纯函数，无副作用。

export interface OriaCoreSideChatCommand {
  kind: 'side-chat';
}

const SIDE_CHAT_COMMAND = /^\/side$/i;

/** 输入为 `/side`（忽略大小写与首尾空白）时返回命令，否则返回 null。 */
export function parseOriaCoreSideChatCommand(input: string): OriaCoreSideChatCommand | null {
  const command = input.trim();
  if (!SIDE_CHAT_COMMAND.test(command)) return null;
  return { kind: 'side-chat' };
}

/** 侧边聊天命令文案（R1 逐字：zh 源 = zh-CN-BQr_ouOR.js）。 */
export const sideChatCommandCopy = {
  zh: {
    title: '侧边',
    description: '发起临时侧边聊天',
    error: '打开侧边聊天失败',
    unavailable: '/side 在当前聊天开始前不可用',
    unavailableInSideChat: '侧边聊天中无法使用 /side。请先返回主聊天',
  },
  en: {
    title: 'Side',
    description: 'Start a temporary side chat',
    error: 'Failed to open side chat',
    unavailable: '/side is unavailable until the current chat has started',
    unavailableInSideChat: '/side is unavailable in side chats. Return to the main chat first',
  },
} as const;
