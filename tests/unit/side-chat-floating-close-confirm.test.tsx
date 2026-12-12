// SideChatPanel 浮层形态关闭确认门（2026-08-27 补批，契约 §2.3 / §4.1）
// 门状态机：浮层（embedded=false）× / 拖拽阈值 → 确认弹窗；嵌入形态直关（shell 层 tab 门负责）。
// ConfirmDialog 内部依赖 DOM effects（focus trap / rAF），node 环境以 mock 替身断言门行为；
// R1 文案逐字锚定见 open-side-chat-contract.test.ts。
import { act, create, type RenderedTree } from '../helpers/render-tree';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SideChatPanel } from '../../src/widgets/side-chat/ui/SideChatPanel';

vi.mock('../../src/shared/ui/ConfirmDialog', () => ({
  ConfirmDialog: (props: {
    title?: string;
    onConfirm: (dontAskAgain?: boolean) => void;
    onCancel: () => void;
  }) => (
    <div data-mock-confirm title={props.title}>
      <button type="button" data-mock-confirm-ok onClick={() => props.onConfirm(undefined)}>
        ok
      </button>
      <button type="button" data-mock-confirm-ok-dont-ask onClick={() => props.onConfirm(true)}>
        ok-dont-ask
      </button>
      <button type="button" data-mock-cancel onClick={() => props.onCancel()}>
        cancel
      </button>
    </div>
  ),
}));

const memory = new Map<string, string>();
vi.stubGlobal('window', {
  localStorage: {
    getItem: (key: string) => memory.get(key) ?? null,
    setItem: (key: string, value: string) => void memory.set(key, value),
    removeItem: (key: string) => void memory.delete(key),
  },
});

const baseProps = {
  language: 'zh' as const,
  parentTitle: '主聊天',
  messages: [],
  input: '',
  isResponding: false,
  streamingText: '',
  onInputChange: () => undefined,
  onSend: () => undefined,
  onClear: () => undefined,
};

function renderPanel(onClose: () => void, embedded: boolean): RenderedTree {
  let renderer: RenderedTree | undefined;
  act(() => {
    renderer = create(<SideChatPanel {...baseProps} embedded={embedded} onClose={onClose} />);
  });
  if (!renderer) throw new Error('renderer not created');
  return renderer;
}

function clickCloseButton(renderer: RenderedTree) {
  const close = renderer.root.findByProps({ 'data-side-chat-tab-close': true });
  act(() => {
    close.props.onClick();
  });
}

function hasConfirm(renderer: RenderedTree) {
  return renderer.root.findAllByProps({ 'data-mock-confirm': true }).length > 0;
}

afterEach(() => {
  memory.clear();
});

describe('SideChatPanel 关闭确认门', () => {
  it('浮层形态：× 触发确认门，取消不关闭', () => {
    const onClose = vi.fn();
    const renderer = renderPanel(onClose, false);
    clickCloseButton(renderer);
    expect(hasConfirm(renderer)).toBe(true);
    expect(onClose).not.toHaveBeenCalled();
    act(() => {
      renderer.root.findByProps({ 'data-mock-cancel': true }).props.onClick();
    });
    expect(hasConfirm(renderer)).toBe(false);
    expect(onClose).not.toHaveBeenCalled();
  });

  it('浮层形态：确认 → onClose 且门收起', () => {
    const onClose = vi.fn();
    const renderer = renderPanel(onClose, false);
    clickCloseButton(renderer);
    act(() => {
      renderer.root.findByProps({ 'data-mock-confirm-ok': true }).props.onClick();
    });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(hasConfirm(renderer)).toBe(false);
  });

  it('嵌入形态：无面板内 × 与门（关闭全走 shell 层 tab 门，不双弹）', () => {
    const onClose = vi.fn();
    const renderer = renderPanel(onClose, true);
    expect(renderer.root.findAllByProps({ 'data-side-chat-tab-close': true })).toHaveLength(0);
    expect(hasConfirm(renderer)).toBe(false);
    expect(onClose).not.toHaveBeenCalled();
  });

  it('「不再询问」记忆位：勾选确认后浮层 × 直关', () => {
    const onClose = vi.fn();
    const renderer = renderPanel(onClose, false);
    clickCloseButton(renderer);
    // 勾选「不再询问」后确认
    act(() => {
      renderer.root.findByProps({ 'data-mock-confirm-ok-dont-ask': true }).props.onClick();
    });
    expect(memory.get('new-cc-side-chat-skip-close-confirm')).toBe('true');
    const secondClose = vi.fn();
    const renderer2 = renderPanel(secondClose, false);
    clickCloseButton(renderer2);
    expect(secondClose).toHaveBeenCalledTimes(1);
    expect(hasConfirm(renderer2)).toBe(false);
  });
});
