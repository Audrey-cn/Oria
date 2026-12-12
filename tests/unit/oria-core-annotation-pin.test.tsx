// @vitest-environment jsdom
import { act, fireEvent, render, screen } from '@testing-library/react';
import { createElement, useRef } from 'react';
import { describe, expect, it, vi } from 'vitest';

import { AnnotationOverlay } from '../../src/modules/oria-shell/components/AnnotationOverlay';
import { useOriaCoreAnnotation } from '../../src/modules/oria-shell/hooks/useOriaCoreAnnotation';

/**
 * 批注链路最后一环的交互行为测试（2026-08-27 真机走查替代锚定）：
 * 评论模式 → 点击覆盖层背景 → 草稿编辑器 → 输入 → 保存 → onBrowserEvidence 回调。
 * jsdom 确定性复现，替代在本机执行环境里不可靠的真机像素点击。
 */

function Harness({
  onEvidence,
  resolveElement,
}: {
  onEvidence: (summary: string) => void;
  resolveElement?: (
    x: number,
    y: number
  ) => Promise<{
    tagName: string;
    selector: string;
    text: string;
  } | null>;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const hook = useOriaCoreAnnotation({
    language: 'zh',
    containerRef,
    activeUrl: 'https://developer.mozilla.org/zh/',
    activeTitle: 'developer.mozilla.org',
    viewportLabel: 'Responsive',
    onBrowserEvidence: onEvidence,
    resolveElement,
  });
  return (
    <div
      ref={containerRef}
      onClick={hook.handleContainerClick}
      style={{ position: 'relative', width: 800, height: 600 }}
    >
      <button type="button" onClick={hook.toggleCommentMode}>
        toggle-comment
      </button>
      {/* 模拟 BrowserView 占位（原生视图在评论态已被 previewVisible 门隐藏） */}
      <div data-oria-core-browser-view="https://developer.mozilla.org/zh/" />
      <AnnotationOverlay
        isCommentMode={hook.isCommentMode}
        annotations={hook.annotations}
        editingAnnotation={hook.editingAnnotation}
        editingText={hook.editingText}
        onEditingTextChange={hook.setEditingText}
        onSave={hook.saveAnnotation}
        onCancel={hook.cancelEditing}
        language="zh"
      />
    </div>
  );
}

describe('批注钉点交互链（真机勘误后的行为回归）', () => {
  it('评论模式下点击背景出现浮层编辑器；保存后回调 evidence 且清空编辑态', async () => {
    const onEvidence = vi.fn();
    const resolveElement = vi.fn(async (_x: number, _y: number) => ({
      tagName: 'button',
      selector: 'main > button:nth-of-type(2)',
      text: '开始运行',
    }));
    render(createElement(Harness, { onEvidence, resolveElement }));

    // 进入评论模式
    fireEvent.click(screen.getByText('toggle-comment'));
    // 辅助文案可见（此时 overlay 渲染）
    expect(screen.getByText('点击页面添加注释')).toBeTruthy();

    // 点击覆盖层「背景」（overlay 根层自身，非标记/编辑器）→ 守卫放行，草稿出现
    const background = screen.getByText('点击页面添加注释').parentElement!.parentElement!;
    expect(background.getAttribute('data-annotation-ui')).toBeNull();
    await act(async () => {
      fireEvent.click(background);
    });

    const textarea = screen.getByPlaceholderText(
      '例如：这个按钮点击后应打开运行进度，但现在没有反馈。'
    ) as HTMLTextAreaElement;
    expect(textarea).toBeTruthy();

    // 输入并 ⌘Enter 保存
    fireEvent.change(textarea, { target: { value: '这个按钮点击后应打开运行进度' } });
    fireEvent.keyDown(textarea, { key: 'Enter', metaKey: true });

    expect(onEvidence).toHaveBeenCalledTimes(1);
    const summary = onEvidence.mock.calls[0][0] as string;
    expect(summary).toContain('[浏览器证据: 注释]');
    expect(summary).toContain('Note: 这个按钮点击后应打开运行进度');
    // 勘误 #4：摘要携带被点击的真实元素（Tag/Selector/Nearby text 行）
    expect(resolveElement).toHaveBeenCalled();
    expect(summary).toContain('Target tag: button');
    expect(summary).toContain('Target selector: main > button:nth-of-type(2)');
    expect(summary).toContain('Nearby text: 开始运行');
    // 编辑态已复位：helper 文案重新可见、textarea 移除
    expect(screen.queryByRole('textbox')).toBeNull();

    // chip 工厂端到端：该摘要应命中 annotation 类型
    // （createBrowserEvidenceChip 行为已由 oria-core-browser-evidence-chips.test.ts 锚定）
  });

  it('hitTest 补全进当前草稿：迟到的元素信息随保存一并写入摘要', async () => {
    const onEvidence = vi.fn();
    let releaseResolveElement!: (
      value: {
        tagName: string;
        selector: string;
        text: string;
      } | null
    ) => void;
    const resolveElement = vi.fn(
      () =>
        new Promise<{
          tagName: string;
          selector: string;
          text: string;
        } | null>((resolve) => {
          releaseResolveElement = resolve;
        })
    );
    render(createElement(Harness, { onEvidence, resolveElement }));
    fireEvent.click(screen.getByText('toggle-comment'));
    const background = screen.getByText('点击页面添加注释').parentElement!.parentElement!;
    fireEvent.click(background);
    const textarea = screen.getByPlaceholderText(
      '例如：这个按钮点击后应打开运行进度，但现在没有反馈。'
    );

    // 编辑器即时出现（不等探测）；放行迟到的 hitTest 并冲刷微任务 → 元素补全
    await act(async () => {
      releaseResolveElement({ tagName: 'a', selector: 'nav > a', text: '文档' });
    });

    fireEvent.change(textarea, { target: { value: '带元素' } });
    fireEvent.keyDown(textarea, { key: 'Enter', metaKey: true });

    expect(onEvidence).toHaveBeenCalledTimes(1);
    expect(onEvidence.mock.calls[0][0] as string).toContain('Target selector: nav > a');
  });

  it('点击已有标记区域不新建草稿（data-annotation-ui 守卫仍生效）', () => {
    const onEvidence = vi.fn();
    // 先注入一条既有 annotation：直接驱动 hook 的公开路径——save 一条后再次点击其标记
    const { container } = render(createElement(Harness, { onEvidence }));
    fireEvent.click(screen.getByText('toggle-comment'));
    const background = screen.getByText('点击页面添加注释').parentElement!.parentElement!;
    fireEvent.click(background);
    const textarea = screen.getByPlaceholderText(
      '例如：这个按钮点击后应打开运行进度，但现在没有反馈。'
    );
    fireEvent.change(textarea, { target: { value: 'first' } });
    fireEvent.keyDown(textarea as HTMLElement, { key: 'Enter', metaKey: true });

    // 出现标记「1」
    const marker = screen.getByText('1');
    expect(marker).toBeTruthy();
    // 点标记 → 不开新编辑器（无 textarea），仅 hover tooltip 分支
    fireEvent.click(marker);
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(container).toBeTruthy();
  });
});
