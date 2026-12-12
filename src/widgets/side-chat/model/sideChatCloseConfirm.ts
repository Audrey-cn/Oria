// 镜像自 Codex v26.818.41509 · 逻辑重写 / 文案逐字转录
// 契约：docs/codex-alignment/2026-08-27-open-side-chat-contract.md §1.1 / §2.3
// 关闭确认域：`localConversation.sideChat.closeConfirmation.*` 5 键（R1 逐字，
// zh 源 = zh-CN-BQr_ouOR.js；en = app-initial defaultMessage）。
import type { AppSettings } from '../../../types';

export const sideChatCloseConfirmCopy = {
  zh: {
    title: '关闭侧边聊天？',
    description: '这个侧边聊天将被删除，且无法恢复。你确定吗？',
    confirm: '关闭侧边聊天',
    cancel: '取消',
    dontAskAgain: '不再询问',
  },
  en: {
    title: 'Close side chat?',
    description: 'This side chat will be deleted and cannot be recovered. Are you sure?',
    confirm: 'Close side chat',
    cancel: 'Cancel',
    dontAskAgain: "Don't ask again",
  },
} as const;

export function sideChatCloseConfirmT(language: AppSettings['language']) {
  return language === 'zh' ? sideChatCloseConfirmCopy.zh : sideChatCloseConfirmCopy.en;
}

const SKIP_CONFIRM_KEY = 'new-cc-side-chat-skip-close-confirm';

/** 「不再询问」记忆位：勾选后关闭不再弹确认（§2.3 状态机）。 */
export function readSideChatCloseSkipConfirm(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.localStorage.getItem(SKIP_CONFIRM_KEY) === 'true';
  } catch {
    return false;
  }
}

export function writeSideChatCloseSkipConfirm(value: boolean): void {
  if (typeof window === 'undefined') return;
  try {
    if (value) window.localStorage.setItem(SKIP_CONFIRM_KEY, 'true');
    else window.localStorage.removeItem(SKIP_CONFIRM_KEY);
  } catch {
    // localStorage 不可用 —— 记忆位退化为「每次询问」，不影响关闭行为。
  }
}
