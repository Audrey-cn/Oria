// B5 契约测试（docs/codex-alignment/2026-08-29-thread-batch5-contract.md）
// I 组：源码静态锚（气泡形态 / 容器宽度 / 轮间距 / 接线分支）
// II 组：toolCardPropsFromBlock 数据映射（契约 §2.3）
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createElement } from 'react';
import { toolCardPropsFromBlock } from '../../src/modules/chat-shell/components/MessageRows';
import { MessageBubble } from '../../src/modules/chat-shell/components/MessageBubble';
import { isNearScrollBottom } from '../../src/modules/chat-shell/components/useMainScrollController';
import type { RunBlock } from '../../src/entities/run';

const REPO_ROOT = join(__dirname, '../..');
const readSrc = (relPath: string) => readFileSync(join(REPO_ROOT, relPath), 'utf8');

afterEach(cleanup);

function makeBlock(overrides: Partial<RunBlock> = {}): RunBlock {
  return {
    id: 'block-1',
    kind: 'tool',
    status: 'complete',
    title: 'read',
    toolName: 'read',
    input: { path: 'src/auth/login.ts' },
    result: 'export const ok = true;',
    ...overrides,
  };
}

describe('B5 I 组：源码静态锚', () => {
  it('用户气泡容器仅保留 bg-text/5 等价背景（无 border/box-shadow）', () => {
    const css = readSrc('src/index.css');
    const rule = css.match(/\.task-canvas-user-turn \{[^}]*\}/)?.[0] ?? '';
    expect(rule).toContain('var(--oria-surface-user-bubble)');
    expect(rule).not.toContain('border:');
    expect(rule).not.toContain('box-shadow');
  });

  it('编辑态容器保留 rounded-3xl 并使用语义背景 token', () => {
    render(
      createElement(MessageBubble, {
        message: {
          id: 'user-editor',
          role: 'user',
          content: 'Edit this request',
          timestamp: new Date(0),
        },
        language: 'en',
        onEditAndRegenerate: () => undefined,
      })
    );
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    const editor = screen.getByRole('textbox').parentElement!;
    expect(editor.classList.contains('rounded-3xl')).toBe(true);
    expect(editor.classList.contains('bg-control')).toBe(true);
  });

  it('caps the default thread at 840px or the full available width', () => {
    const css = readSrc('src/index.css');
    expect(css).toContain('--thread-content-max-width: min(52.5rem, 100%)');
    expect(css).not.toContain('--thread-content-max-width: 42rem');
  });

  it('窗口化轮间距 ROW_GAP = 24（Codex gap-6）', () => {
    const ts = readSrc('src/modules/chat-shell/components/useMessageWindowing.ts');
    expect(ts).toMatch(/const ROW_GAP = 24/);
  });

  it('renderRunBlock 存在 ToolCard 接线分支并保留滚动锚点', () => {
    const tsx = readSrc('src/modules/chat-shell/components/MessageRows.tsx');
    expect(tsx).toContain('usesToolCard');
    expect(tsx).toContain('<ToolCard');
    expect(tsx).toContain('data-run-step-id={block.id}');
    expect(tsx).toContain('data-approval-gate={block.approvalGate}');
    expect(tsx.replace(/\s+/g, ' ')).toContain(
      "data-run-block-status={ block.approvalGate === 'pending' ? 'pending' : block.approvalGate ? 'error' : block.status }"
    );
  });

  it('B6-1 跟随阈值 = 64px（Codex thread-scroll-layout be=64）', () => {
    expect(isNearScrollBottom({ scrollHeight: 1000, clientHeight: 400, scrollTop: 536 })).toBe(
      true
    );
    expect(isNearScrollBottom({ scrollHeight: 1000, clientHeight: 400, scrollTop: 535 })).toBe(
      false
    );
  });

  it('B6-2 jump 按钮 label R1 迁移（Scroll to latest message）', () => {
    const tsx = readSrc('src/modules/chat-shell/components/MessageList.tsx');
    expect(tsx).toContain("'Scroll to latest message'");
    expect(tsx).toContain('\\u6eda\\u52a8\\u5230\\u6700\\u65b0\\u6d88\\u606f');
    expect(tsx).not.toContain("'Jump to latest'");
  });

  it('B6-3 滚动容器禁用原生锚定（overflow-anchor:none）', () => {
    const tsx = readSrc('src/modules/chat-shell/components/MessageList.tsx');
    expect(tsx).toContain('[overflow-anchor:none]');
  });

  it('非窗口化轮间距 gap-6 与 Codex 零差异（契约 §5.1 已核实）', () => {
    const tsx = readSrc('src/modules/chat-shell/components/MessageRows.tsx');
    expect(tsx).toContain("'flex flex-1 flex-col gap-6'");
  });

  it('§7.1 落库贴底为无条件跟随判定（col-reverse 行为等价）', () => {
    const tsx = readSrc('src/modules/chat-shell/components/MessageList.tsx');
    expect(tsx).toContain('const shouldFollowLatest = userJustSent || followLatestRef.current;');
    expect(tsx).not.toContain('followLatestRef.current && isNearBottom()');
  });

  it('§7.2 滚动容器可聚焦（tabIndex + focus:outline-none，Codex thread-scroll 同款）', () => {
    const tsx = readSrc('src/modules/chat-shell/components/MessageList.tsx');
    expect(tsx).toMatch(/data-message-scroll[\s\S]*?tabIndex=\{0\}/);
    expect(tsx).toContain('focus:outline-none');
  });
});

describe('B5 II 组：toolCardPropsFromBlock 映射（契约 §2.3）', () => {
  it('complete → isComplete，input/result 透传', () => {
    const props = toolCardPropsFromBlock(makeBlock());
    expect(props).toEqual({
      toolName: 'read',
      toolInput: { path: 'src/auth/login.ts' },
      toolOutput: 'export const ok = true;',
      isRunning: false,
      isComplete: true,
      isError: false,
    });
  });

  it('pending 与 running 均并入 running 相位（§5 备案 2）', () => {
    expect(toolCardPropsFromBlock(makeBlock({ status: 'pending' })).isRunning).toBe(true);
    expect(toolCardPropsFromBlock(makeBlock({ status: 'running' })).isRunning).toBe(true);
  });

  it('error → isError，且 toolOutput 取 error 优先于 result', () => {
    const props = toolCardPropsFromBlock(
      makeBlock({ status: 'error', error: 'boom', result: 'stale' })
    );
    expect(props.isError).toBe(true);
    expect(props.isComplete).toBe(false);
    expect(props.toolOutput).toBe('boom');
  });

  it('toolName 缺失回退空串（ToolCard unknown → 命令状态机）', () => {
    const props = toolCardPropsFromBlock(makeBlock({ toolName: undefined }));
    expect(props.toolName).toBe('');
  });
});
