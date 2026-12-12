import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { AdvisoryRunCard } from '../../src/modules/chat-shell/components/AdvisoryRunCard';
import type { RunBlock } from '../../src/entities/run';

describe('AdvisoryRunCard', () => {
  it('renders normalized findings without exposing raw JSON', () => {
    const block: RunBlock = {
      id: 'advisory-1',
      kind: 'tool',
      status: 'complete',
      title: 'Codex · Read-only investigation',
      input: { advisoryAgentId: 'codex', mode: 'read-only-advisory' },
      result: JSON.stringify({
        agentId: 'codex',
        status: 'completed',
        summary: 'One race found.',
        findings: [{ title: 'Shared state', detail: 'The update is not guarded.' }],
        usage: { inputTokens: 1200, outputTokens: 80, costUsd: 0.0123 },
        durationMs: 1250,
      }),
    };

    const html = renderToStaticMarkup(<AdvisoryRunCard block={block} language="en" />);
    expect(html).toContain('Read-only investigation');
    expect(html).toContain('Investigation complete');
    expect(html).toContain('One race found.');
    expect(html).toContain('Shared state');
    expect(html).toContain('1,200 input tokens');
    expect(html).toContain('80 output tokens');
    expect(html).toContain('$0.0123');
    expect(html).not.toContain('&quot;findings&quot;');
  });
});
