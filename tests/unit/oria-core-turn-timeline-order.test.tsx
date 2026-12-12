import { describe, expect, it } from 'vitest';
import { render } from '@testing-library/react';
import { OriaCoreTurnTimeline } from '../../src/modules/chat-shell/components/OriaCoreTurnTimeline';
import type { OriaCoreTurnSegment } from '../../src/shared/lib/oria-core/oriaCoreTurnSegments';
import type { RunBlock } from '../../src/entities/run/model/types';

const tools: RunBlock[] = [
  { id: 't1', kind: 'tool', status: 'completed', title: 'uname' },
  { id: 't2', kind: 'tool', status: 'completed', title: 'df' },
  { id: 't3', kind: 'tool', status: 'running', title: 'write' },
];

describe('OriaCoreTurnTimeline DOM order', () => {
  it('(a) data-segment-kind sequence matches segment array order', () => {
    const segments: OriaCoreTurnSegment[] = [
      { id: 'th1', kind: 'thinking', text: 'Plan A', running: false, elapsedMs: 2000 },
      { id: 'tx1', kind: 'text', text: '步骤 1∼2', interim: true },
      { id: 'to1', kind: 'tools', toolIds: ['t1', 't2'] },
      { id: 'th2', kind: 'thinking', text: 'Continue', running: true, startedAt: Date.now() },
      { id: 'tx2', kind: 'text', text: '步骤 3' },
      { id: 'to2', kind: 'tools', toolIds: ['t3'] },
    ];
    const { container } = render(
      <OriaCoreTurnTimeline segments={segments} runBlocks={tools} language="zh" isResponding />
    );
    const kinds = [...container.querySelectorAll('[data-segment-kind]')].map((el) =>
      el.getAttribute('data-segment-kind')
    );
    expect(kinds).toEqual(['thinking', 'text', 'tools', 'thinking', 'text', 'tools']);
    // No legacy live-stream append node
    expect(container.querySelector('[data-turn-segment="text-live"]')).toBeNull();
  });
});

it('does not invent elapsed time for a history process without timing evidence', async () => {
  const { OriaCoreTurnProcessBlock } =
    await import('../../src/modules/chat-shell/components/OriaCoreTurnProcessBlock');
  const { container } = render(
    <OriaCoreTurnProcessBlock toolCount={2} language="en">
      <span>calls</span>
    </OriaCoreTurnProcessBlock>
  );
  expect(container.querySelector('[data-process-title]')?.textContent).toBe(
    'Execution log · 2 actions'
  );
  expect(container.querySelector('details')?.hasAttribute('open')).toBe(false);
});

it('shows a single named shield only for protected execution', async () => {
  const { OriaCoreTurnProcessBlock } =
    await import('../../src/modules/chat-shell/components/OriaCoreTurnProcessBlock');
  const { container, rerender } = render(
    <OriaCoreTurnProcessBlock toolCount={1} language="en" sandboxProtected={false}>
      <span>steps</span>
    </OriaCoreTurnProcessBlock>
  );
  expect(container.querySelector('[data-sandbox-protected-icon]')).toBeNull();
  rerender(
    <OriaCoreTurnProcessBlock toolCount={1} language="en" sandboxProtected>
      <span>steps</span>
    </OriaCoreTurnProcessBlock>
  );
  const icons = container.querySelectorAll('summary [data-sandbox-protected-icon]');
  expect(icons).toHaveLength(1);
  expect(icons[0].getAttribute('title')).toBe('Sandboxed execution verified');
  expect(icons[0].getAttribute('aria-label')).toBe('Sandboxed execution verified');
  expect(icons[0].getAttribute('width')).toBe('14');
});

it.each([
  ['en', 0, 'Thought for 3s'],
  ['zh', 0, '已思考 3s'],
  ['en', 2, 'Worked for 3s · 2 steps'],
  ['zh', 2, '已执行 3s · 2 步操作'],
] as const)(
  'labels completed thinking/tool summaries in %s with %s calls',
  async (language, toolCount, title) => {
    const { OriaCoreTurnProcessBlock } =
      await import('../../src/modules/chat-shell/components/OriaCoreTurnProcessBlock');
    const { container } = render(
      <OriaCoreTurnProcessBlock elapsedMs={3000} toolCount={toolCount} language={language}>
        <span>steps</span>
      </OriaCoreTurnProcessBlock>
    );
    expect(container.querySelector('[data-process-title]')?.textContent).toBe(title);
  }
);

it('opens live thinking, advances its timer, then collapses the completed segment', async () => {
  const { act } = await import('@testing-library/react');
  const { vi } = await import('vitest');
  vi.useFakeTimers();
  vi.setSystemTime(10_000);
  try {
    const { container, rerender, unmount } = render(
      <OriaCoreTurnTimeline
        segments={[
          {
            id: 'thought',
            kind: 'thinking',
            text: 'Checking evidence',
            running: true,
            startedAt: 10_000,
          },
        ]}
        runBlocks={[]}
        language="en"
        isResponding
      />
    );
    expect(
      container.querySelector('[data-thinking-expanded]')?.getAttribute('data-thinking-expanded')
    ).toBe('true');
    act(() => {
      vi.advanceTimersByTime(3_000);
    });
    expect(container.querySelector('[data-thinking-label]')?.textContent).toBe('Thinking… 3s');
    rerender(
      <OriaCoreTurnTimeline
        segments={[
          {
            id: 'thought',
            kind: 'thinking',
            text: 'Checking evidence',
            running: false,
            elapsedMs: 3_000,
          },
        ]}
        runBlocks={[]}
        language="en"
      />
    );
    expect(
      container.querySelector('[data-thinking-expanded]')?.getAttribute('data-thinking-expanded')
    ).toBe('false');
    expect(container.querySelector('[data-thinking-label]')?.textContent).toBe('Thought for 3s');
    unmount();
  } finally {
    vi.useRealTimers();
  }
});
