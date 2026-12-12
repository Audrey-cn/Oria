import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { RunBlock } from '../../src/entities/run';
import type { OriaCoreTurnSegment } from '../../src/shared/lib/oria-core/oriaCoreTurnSegments';
import { MessageRows } from '../../src/modules/chat-shell/components/MessageRows';
import { OriaCoreTurnTimeline } from '../../src/modules/chat-shell/components/OriaCoreTurnTimeline';

afterEach(cleanup);

const thinking = (id: string, elapsedMs = 2000): OriaCoreTurnSegment => ({
  id,
  kind: 'thinking',
  text: id,
  elapsedMs,
  running: false,
});
const toolSegment = (...toolIds: string[]): OriaCoreTurnSegment => ({
  id: `tools-${toolIds.join('-')}`,
  kind: 'tools',
  toolIds,
});
const terminal: RunBlock = {
  id: 'terminal',
  kind: 'terminal',
  status: 'complete',
  title: 'ls -la',
  toolName: 'terminal',
  input: { command: 'ls -la' },
  result: 'README.md',
};
const read: RunBlock = {
  id: 'read',
  kind: 'tool',
  status: 'complete',
  title: 'read_file',
  toolName: 'read_file',
};

describe('Wave L12-B Workbench process folding', () => {
  it('folds alternating completed segments and keeps trailing live thinking expanded outside', () => {
    const { container } = render(
      <OriaCoreTurnTimeline
        segments={[
          thinking('plan'),
          toolSegment('terminal'),
          thinking('inspect', 1000),
          toolSegment('read'),
          { id: 'live', kind: 'thinking', text: 'Still working', running: true },
        ]}
        runBlocks={[terminal, read]}
        language="en"
        isResponding
      />
    );
    const folds = container.querySelectorAll<HTMLDetailsElement>('[data-oria-core-process-block]');
    expect(folds).toHaveLength(1);
    const fold = folds[0]!;
    expect(fold.open).toBe(false);
    expect(fold.querySelector('[data-process-title]')?.textContent).toBe('Worked for 3s · 2 steps');
    expect(
      [...fold.querySelectorAll('[data-segment-kind]')].map((node) =>
        node.getAttribute('data-segment-kind')
      )
    ).toEqual(['thinking', 'tools', 'thinking', 'tools']);
    const live = container.querySelector('[data-thinking-status="running"]')!;
    expect(fold.contains(live)).toBe(false);
    expect(live.getAttribute('data-thinking-expanded')).toBe('true');
    fireEvent.click(fold.querySelector('summary')!);
    expect(fold.open).toBe(true);
    expect(fold.querySelector('[data-run-step-id="terminal"]')).not.toBeNull();
  });

  it('absorbs a single completed terminal between completed thinking segments', () => {
    const { container } = render(
      <OriaCoreTurnTimeline
        segments={[thinking('before'), toolSegment('terminal'), thinking('after')]}
        runBlocks={[terminal]}
        language="en"
      />
    );
    expect(container.querySelectorAll('[data-oria-core-process-block]')).toHaveLength(1);
    const fold = container.querySelector<HTMLDetailsElement>('[data-oria-core-process-block]')!;
    expect(fold.open).toBe(false);
    expect(fold.querySelector('[data-process-title]')?.textContent).toBe('Worked for 4s · 1 step');
    expect(fold.querySelectorAll('[data-thinking-block]')).toHaveLength(2);
    expect(fold.querySelector('[data-run-step-id="terminal"]')).not.toBeNull();
  });

  it.each(['running', 'pending', 'error', 'approval', 'error-payload', 'approval-placement'])(
    'keeps %s tools outside completed process folds',
    (state) => {
      const block: RunBlock = {
        ...terminal,
        ...(state === 'running' || state === 'pending' || state === 'error'
          ? { status: state }
          : {}),
        ...(state === 'approval' ? { kind: 'approval' } : {}),
        ...(state === 'error-payload' ? { error: 'Failed' } : {}),
      };
      const { container } = render(
        <OriaCoreTurnTimeline
          segments={[
            thinking('one'),
            thinking('two'),
            toolSegment('terminal'),
            thinking('three'),
            thinking('four'),
          ]}
          runBlocks={[block]}
          language="en"
          isResponding
          canGroupTool={() => state !== 'approval-placement'}
          renderRunBlock={(tool) => <div data-evidence={tool.id}>{tool.title}</div>}
        />
      );
      expect(container.querySelectorAll('[data-oria-core-process-block]')).toHaveLength(2);
      expect(
        container.querySelector('[data-evidence]')?.closest('[data-oria-core-process-block]')
      ).toBeNull();
    }
  );

  it('keeps visible narrative between separate completed process folds', () => {
    const { container } = render(
      <OriaCoreTurnTimeline
        segments={[
          thinking('one'),
          toolSegment('terminal'),
          { id: 'narrative', kind: 'text', text: 'Progress update' },
          thinking('two'),
          toolSegment('read'),
        ]}
        runBlocks={[terminal, read]}
        language="en"
      />
    );
    expect(container.querySelectorAll('[data-oria-core-process-block]')).toHaveLength(2);
    const text = container.querySelector('[data-segment-kind="text"]')!;
    expect(text.textContent).toContain('Progress update');
    expect(text.closest('[data-oria-core-process-block]')).toBeNull();
  });

  it('gives a standalone completed terminal a collapsed disclosure through MessageRows', () => {
    const { container } = render(
      <MessageRows
        sessionId="folding"
        messages={[]}
        language="en"
        isResponding
        isStreaming
        streamingText=""
        runBlocks={[terminal]}
        liveTurnSegments={[toolSegment('terminal')]}
        oriaCoreTurnPresentation
        expandedItemState={{}}
        highlightedMessageId=""
        windowingEnabled={false}
        windowedRows={[]}
        totalHeight={0}
        copy={{ sourceNewccNative: '', sourceFallback: '', sourcePreview: '' }}
        onAssignMessageNode={() => undefined}
      />
    );
    const live = container.querySelector('[data-live-assistant-turn]')!;
    const toggle = live.querySelector<HTMLButtonElement>('[data-tool-activity-card] button')!;
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(toggle.textContent).toContain('Ran ls -la');
    expect(live.textContent).not.toContain('README.md');
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(live.textContent).toContain('README.md');
  });
});
