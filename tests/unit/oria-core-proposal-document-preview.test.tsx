import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { proposalDocumentTarget } from '../../src/modules/oria-shell/model/oriaCoreProposalPreview';
import { reduceOriaCoreDesktopWorkspaceState } from '../../src/modules/oria-shell/model/desktop-workspace-state';
import { FilePreview } from '../../src/modules/oria-shell/components/FilePreview';

describe('inline proposal right-panel documents', () => {
  it('opens full selected proposal content as a rendered read-only right-panel document', () => {
    const target = proposalDocumentTarget(
      {
        id: 'p1',
        title: 'Release plan',
        content: 'Default',
        options: [
          { id: 'safe', label: 'Safe', content: '# Safe plan\n\nAll implementation details.' },
        ],
      },
      'safe'
    );
    const state = reduceOriaCoreDesktopWorkspaceState(
      {},
      {
        type: 'preview.open',
        sessionId: 's',
        target,
        focus: true,
      }
    );
    expect(state.s.activeView).toBe('preview');
    expect(state.s.previewTabs[0].target).toMatchObject({
      content: '# Safe plan\n\nAll implementation details.',
      virtual: true,
    });
    const html = renderToStaticMarkup(
      <FilePreview
        language="en"
        target={target}
        sessionId="s"
        workspaceRoot="/workspace"
        onSendToAI={() => {}}
        proposalReview={{
          selectOption: () => {},
          controls: {
            disabled: false,
            selectOption: () => {},
            submitDecision: async () => {},
          },
        }}
      />
    );
    expect(html).toContain('All implementation details.');
    expect(html).not.toContain('>Edit</button>');
    expect(html).not.toContain('Reveal in Finder');
    const pane = document.createElement('div');
    pane.innerHTML = html;
    const article = pane.querySelector('article')!;
    const footer = pane.querySelector('[data-proposal-review-footer]')!;
    expect(article.className).toContain('flex-1 overflow-auto');
    expect(footer.previousElementSibling?.contains(article)).toBe(true);
    expect(footer.className).toContain('shrink-0');
    expect(footer.textContent).toContain('Proceed');
  });
  it('keeps distinct proposal options in separate tabs and preserves HTML format', () => {
    const proposal = {
      id: 'p2',
      title: 'Design',
      options: [
        { id: 'a', label: 'A', content: 'First' },
        { id: 'b', label: 'B', format: 'html' as const, content: '<h1>Second</h1>' },
      ],
    };
    let state = reduceOriaCoreDesktopWorkspaceState(
      {},
      {
        type: 'preview.open',
        sessionId: 's',
        target: proposalDocumentTarget(proposal, 'a'),
        focus: true,
      }
    );
    state = reduceOriaCoreDesktopWorkspaceState(state, {
      type: 'preview.open',
      sessionId: 's',
      target: proposalDocumentTarget(proposal, 'b'),
      focus: true,
    });
    expect(state.s.previewTabs).toHaveLength(2);
    expect(state.s.previewTabs[1].target).toMatchObject({
      language: 'html',
      content: '<h1>Second</h1>',
    });
  });
});
