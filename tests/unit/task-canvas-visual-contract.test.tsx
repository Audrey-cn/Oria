import { renderToStaticMarkup } from 'react-dom/server';
import { act } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { MessageBubble } from '../../src/modules/chat-shell/components/MessageBubble';
import { RunBlock } from '../../src/modules/chat-shell/components/RunBlock';

describe('Task Canvas visual semantics', () => {
  it('keeps user and assistant content while exposing distinct task-turn surfaces', () => {
    const user = renderToStaticMarkup(
      <MessageBubble
        message={{
          id: 'user',
          role: 'user',
          content: 'Inspect the task',
          timestamp: new Date('2026-07-31T00:00:01.000Z'),
        }}
        language="en"
      />
    );
    const assistant = renderToStaticMarkup(
      <MessageBubble
        message={{
          id: 'assistant',
          role: 'assistant',
          content: 'Inspection complete',
          timestamp: new Date('2026-07-31T00:00:02.000Z'),
        }}
        language="en"
      />
    );

    expect(user).toContain('data-task-canvas-turn="user"');
    expect(user).toContain('task-canvas-user-turn');
    expect(user).toContain('Inspect the task');
    expect(assistant).toContain('data-task-canvas-turn="assistant"');
    expect(assistant).toContain('task-canvas-assistant-turn');
    expect(assistant).toContain('Inspection complete');
    expect(user).toContain('task-canvas-message-meta');
  });

  it.each([
    ['running', 'Running'],
    ['error', 'Failed'],
  ] as const)('renders %s as visible text and structured state', (status, label) => {
    const html = renderToStaticMarkup(
      <RunBlock
        block={{
          id: `tool-${status}`,
          kind: 'tool',
          status,
          title: 'filesystem.read',
          input: { path: 'README.md' },
          result: status === 'error' ? 'Permission denied' : undefined,
        }}
        language="en"
      />
    );

    expect(html).toContain('task-canvas-run');
    expect(html).toContain(`data-run-block-status="${status}"`);
    expect(html).toContain('task-canvas-run-status');
    expect(html).toContain('task-canvas-run-detail');
    expect(html).toContain(label);
  });

  it('keeps summary-only completed tool details discoverable', () => {
    const uniqueSummary = 'Unique summary-only completion evidence';
    const block = {
      id: 'tool-complete-summary-only',
      kind: 'tool' as const,
      status: 'complete' as const,
      title: 'filesystem.inspect',
      summary: uniqueSummary,
    };
    const collapsed = renderToStaticMarkup(
      <RunBlock block={block} language="en" expanded={false} />
    );
    const expanded = renderToStaticMarkup(<RunBlock block={block} language="en" expanded={true} />);

    expect(collapsed).toContain('lucide-chevron-down');
    expect(collapsed.match(/<button[\s\S]*?<\/button>/)?.[0]).not.toContain(uniqueSummary);
    expect(expanded).toContain('task-canvas-run-detail');
    expect(expanded).toContain(uniqueSummary);
  });

  // Codex "branch to new chat"（G13）：assistant 气泡 meta 行的分支入口，
  // 与复制按钮同区；user 气泡与未接线时不得出现。
  it('exposes the branch-to-new-chat action on assistant bubbles only', async () => {
    const { create } = await import('../helpers/render-tree');
    const message = {
      id: 'assistant-1',
      role: 'assistant' as const,
      content: 'Inspection complete',
      timestamp: new Date('2026-07-31T00:00:02.000Z'),
    };

    const onBranchToNewChat = vi.fn();
    let renderer!: ReturnType<typeof create>;
    await act(async () => {
      renderer = create(
        <MessageBubble message={message} language="en" onBranchToNewChat={onBranchToNewChat} />
      );
    });

    const branchButton = renderer.root.findAllByType('button').find((candidate) => {
      const { 'aria-label': label } = candidate.props as Record<string, unknown>;
      return label === 'Branch to new chat';
    });
    expect(branchButton).toBeTruthy();

    await act(async () => {
      branchButton!.props.onClick();
    });
    expect(onBranchToNewChat).toHaveBeenCalledWith('assistant-1');

    // user 气泡不提供分支入口（SSR 快照断言）
    const userHtml = renderToStaticMarkup(
      <MessageBubble
        message={{ ...message, id: 'user-1', role: 'user', content: 'question' }}
        language="en"
        onBranchToNewChat={onBranchToNewChat}
      />
    );
    expect(userHtml).not.toContain('Branch to new chat');
  });
});
