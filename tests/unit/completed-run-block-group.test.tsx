import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { CompletedRunBlockGroup } from '../../src/modules/chat-shell/components/CompletedRunBlockGroup';

describe('CompletedRunBlockGroup', () => {
  it('keeps grouped low-value tools available for inspection', () => {
    const html = renderToStaticMarkup(
      <CompletedRunBlockGroup
        group={{
          id: 'collapsed-read',
          kind: 'collapsed',
          summary: '2 tools',
          blocks: [
            { id: 'read', kind: 'tool', status: 'complete', title: 'filesystem.read' },
            { id: 'search', kind: 'tool', status: 'complete', title: 'filesystem.search' },
          ],
        }}
      >
        <div>original tool details</div>
      </CompletedRunBlockGroup>
    );

    expect(html).toContain('<details');
    expect(html).toContain('<summary');
    expect(html).toContain('2 tools');
    expect(html).toContain('data-tool-count="2"');
    expect(html).toContain('original tool details');
  });

  it('stays collapsed by default even when an intermediate probe errored', () => {
    const html = renderToStaticMarkup(
      <CompletedRunBlockGroup
        group={{
          id: 'collapsed-probe',
          kind: 'collapsed',
          summary: '2 个工具',
          blocks: [
            { id: 'probe', kind: 'tool', status: 'error', title: 'shell.probe', error: 'exit 1' },
            { id: 'read', kind: 'tool', status: 'complete', title: 'filesystem.read' },
          ],
        }}
      >
        <div>tool details</div>
      </CompletedRunBlockGroup>
    );

    expect(html).not.toMatch(/<details[^>]*\bopen\b/);
  });

  it('keeps the count only in the left label, with the chevron before it', () => {
    const html = renderToStaticMarkup(
      <CompletedRunBlockGroup
        group={{
          id: 'collapsed-count',
          kind: 'collapsed',
          summary: '2 个工具',
          blocks: [
            { id: 'a', kind: 'tool', status: 'complete', title: 'filesystem.read' },
            { id: 'b', kind: 'tool', status: 'complete', title: 'filesystem.search' },
          ],
        }}
      >
        <div>tool details</div>
      </CompletedRunBlockGroup>
    );
    const summary = html.match(/<summary[^>]*>([\s\S]*?)<\/summary>/)?.[1] ?? '';

    expect(summary).toContain('2 个工具');
    // No redundant trailing count span next to the label.
    expect(summary).not.toContain('tabular-nums');
    expect(summary.indexOf('lucide-chevron-right')).toBeGreaterThan(-1);
    expect(summary.indexOf('lucide-chevron-right')).toBeLessThan(summary.indexOf('2 个工具'));
  });
});
