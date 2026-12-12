// openSideChat 契约测试（2026-08-27）：/side 命令解析 + 关闭确认域（R1 五键）
// 契约：docs/codex-alignment/2026-08-27-open-side-chat-contract.md
import { describe, expect, it, vi } from 'vitest';

import {
  parseOriaCoreSideChatCommand,
  sideChatCommandCopy,
} from '../../src/modules/oria-shell/model/parseOriaCoreSideChatCommand';
import {
  readSideChatCloseSkipConfirm,
  sideChatCloseConfirmCopy,
  sideChatCloseConfirmT,
  writeSideChatCloseSkipConfirm,
} from '../../src/widgets/side-chat/model/sideChatCloseConfirm';

describe('parseOriaCoreSideChatCommand', () => {
  it('识别 /side（含首尾空白与大小写）', () => {
    expect(parseOriaCoreSideChatCommand('/side')).toEqual({ kind: 'side-chat' });
    expect(parseOriaCoreSideChatCommand('  /side  ')).toEqual({ kind: 'side-chat' });
    expect(parseOriaCoreSideChatCommand('/SIDE')).toEqual({ kind: 'side-chat' });
  });

  it('拒绝非命令输入', () => {
    expect(parseOriaCoreSideChatCommand('')).toBeNull();
    expect(parseOriaCoreSideChatCommand('/side extra')).toBeNull();
    expect(parseOriaCoreSideChatCommand('side')).toBeNull();
    expect(parseOriaCoreSideChatCommand('/profile default')).toBeNull();
    expect(parseOriaCoreSideChatCommand('帮我开 /side')).toBeNull();
  });

  it('命令文案逐字锚定（zh/en 五键，契约 §1.3）', () => {
    expect(sideChatCommandCopy.zh.title).toBe('侧边');
    expect(sideChatCommandCopy.zh.description).toBe('发起临时侧边聊天');
    expect(sideChatCommandCopy.zh.error).toBe('打开侧边聊天失败');
    expect(sideChatCommandCopy.zh.unavailable).toBe('/side 在当前聊天开始前不可用');
    expect(sideChatCommandCopy.zh.unavailableInSideChat).toBe(
      '侧边聊天中无法使用 /side。请先返回主聊天'
    );
    expect(sideChatCommandCopy.en.title).toBe('Side');
    expect(sideChatCommandCopy.en.unavailableInSideChat).toBe(
      '/side is unavailable in side chats. Return to the main chat first'
    );
  });
});

describe('sideChatCloseConfirm（R1 五键 + 不再询问记忆位）', () => {
  it('关闭确认五键逐字锚定（契约 §1.1）', () => {
    expect(sideChatCloseConfirmCopy.zh).toEqual({
      title: '关闭侧边聊天？',
      description: '这个侧边聊天将被删除，且无法恢复。你确定吗？',
      confirm: '关闭侧边聊天',
      cancel: '取消',
      dontAskAgain: '不再询问',
    });
    expect(sideChatCloseConfirmCopy.en).toEqual({
      title: 'Close side chat?',
      description: 'This side chat will be deleted and cannot be recovered. Are you sure?',
      confirm: 'Close side chat',
      cancel: 'Cancel',
      dontAskAgain: "Don't ask again",
    });
  });

  it('T() 按语言分派', () => {
    expect(sideChatCloseConfirmT('zh').title).toBe('关闭侧边聊天？');
    expect(sideChatCloseConfirmT('en').title).toBe('Close side chat?');
  });

  it('「不再询问」记忆位读写 + 降级（无 window 不抛）', () => {
    // 共享 jsdom setup 注入 window；本用例显式移除它来验证生产降级路径。
    vi.stubGlobal('window', undefined);
    try {
      expect(readSideChatCloseSkipConfirm()).toBe(false);
      expect(() => writeSideChatCloseSkipConfirm(true)).not.toThrow();
      expect(readSideChatCloseSkipConfirm()).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
