import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { RunBlock } from '../../src/modules/chat-shell/components/RunBlock';
import type { RunBlock as RunBlockData } from '../../src/entities/run';

function render(status: RunBlockData['status']) {
  return renderToStaticMarkup(
    <RunBlock
      block={{
        id: `tool-${status}`,
        kind: 'tool',
        status,
        title: 'filesystem.read',
        input: { path: 'README.md' },
      }}
      language="en"
    />
  );
}

describe('RunBlock stable expansion', () => {
  it('keeps an ordinary running tool compact so completion does not collapse its height', () => {
    expect(render('running')).toContain('aria-label="Expand"');
  });

  it('keeps an error expanded for immediate attention', () => {
    expect(render('error')).toContain('aria-label="Collapse"');
  });

  it('makes expanded tool input and output visible on the first rendered frame', () => {
    const markup = renderToStaticMarkup(
      <RunBlock
        block={{
          id: 'tool-expanded',
          kind: 'tool',
          status: 'complete',
          title: 'filesystem.read',
          input: { path: 'README.md' },
          result: 'file contents',
        }}
        language="en"
        expanded
      />
    );

    expect(markup).toContain('README.md');
    expect(markup).toContain('file contents');
    expect(markup).not.toContain('max-height:0px');
  });

  it('opens a tool block on the first frame when it contains approval actions', () => {
    const markup = renderToStaticMarkup(
      <RunBlock
        block={{
          id: 'tool-approval',
          kind: 'tool',
          status: 'running',
          title: 'terminal',
        }}
        language="en"
        approvalContent={<div data-approval-actions>approval actions</div>}
      />
    );

    expect(markup).toContain('aria-label="Collapse"');
    expect(markup).toContain('data-approval-actions');
  });
});
