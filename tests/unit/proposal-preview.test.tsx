import { useState } from 'react';
import { act, cleanup, fireEvent, render, within, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ProposalPreviewModal } from '../../src/shared/ui/ProposalPreviewModal';
import type { Proposal } from '../../src/shared/lib/proposal';

vi.mock('mermaid', () => ({
  default: {
    initialize: vi.fn(),
    render: vi.fn(async (_id: string, chart: string) => ({
      svg: `<svg><text>${chart.includes('Start') ? 'Start to Finish diagram' : 'diagram'}</text></svg>`,
    })),
  },
}));
afterEach(() => {
  cleanup();
  delete window.electronAPI;
});

function Preview({
  proposal,
  onProceed = () => {},
}: {
  proposal: Proposal;
  onProceed?: () => void;
}) {
  const [selectedOptionId, onSelectOption] = useState(proposal.options?.[0]?.id);
  return (
    <ProposalPreviewModal
      proposal={proposal}
      language="en"
      sessionId="session"
      selectedOptionId={selectedOptionId}
      onSelectOption={onSelectOption}
      onClose={() => {}}
      onProceed={onProceed}
    />
  );
}

describe('proposal previews', () => {
  it('renders GFM and Mermaid and switches among three options before approval', async () => {
    const proceed = vi.fn();
    const external = vi.fn(async () => ({ success: true }));
    window.electronAPI = { openExternalUrl: external } as unknown as ElectronAPI;
    render(
      <Preview
        onProceed={proceed}
        proposal={{
          title: 'Compare',
          options: [
            {
              id: 'a',
              label: 'Markdown',
              content:
                '| Route | Risk |\n| --- | --- |\n| Canary | Low |\n\n~~obsolete~~\n\n```mermaid\ngraph TD\nStart-->Finish\n```\n\n[Docs](https://example.com/docs)',
            },
            { id: 'b', label: 'HTML', format: 'html', content: '<h1>B</h1>' },
            { id: 'c', label: 'Third', content: 'C body' },
          ],
        }}
      />
    );
    expect(screen.getByRole('table').textContent).toContain('Canary');
    expect(document.querySelector('del')?.textContent).toBe('obsolete');
    // Wait for the actual lazy import before querying the rendered diagram.
    await act(async () => {
      await import('../../src/shared/ui/MermaidDiagram');
    });
    await screen.findByText('Start to Finish diagram');
    fireEvent.click(screen.getByRole('link', { name: 'Docs' }));
    expect(external).toHaveBeenCalledWith('https://example.com/docs');
    fireEvent.click(screen.getByRole('radio', { name: 'Third' }));
    expect(screen.getByRole<HTMLInputElement>('radio', { name: 'Third' }).checked).toBe(true);
    expect(screen.getByText('C body')).toBeTruthy();
    const footer = screen.getByRole('dialog').querySelector('footer')!;
    fireEvent.click(within(footer).getByRole('button', { name: 'Proceed (Third)' }));
    expect(proceed).toHaveBeenCalledTimes(1);
  });

  it('loads file previews with a visible failure and ignores an obsolete file response', async () => {
    let resolveFirst: (result: { success: boolean; content: string }) => void = () => {};
    const readFile = vi.fn((path: string) =>
      path === '/first.md'
        ? new Promise<{ success: boolean; content: string }>((resolve) => {
            resolveFirst = resolve;
          })
        : Promise.resolve({ success: false, content: '', error: 'File denied' })
    );
    window.electronAPI = { filesystem: { readFile } } as unknown as ElectronAPI;
    render(
      <Preview
        proposal={{
          title: 'Files',
          options: [
            { id: 'a', label: 'First', artifactPath: '/first.md' },
            { id: 'b', label: 'Second', artifactPath: '/second.md' },
            { id: 'c', label: 'Inline', content: 'Inline latest' },
          ],
        }}
      />
    );
    expect(screen.getByRole('status').textContent).toContain('Loading');
    fireEvent.click(screen.getByRole('radio', { name: 'Second' }));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('File denied'));
    fireEvent.click(screen.getByRole('radio', { name: 'Inline' }));
    await act(async () => {
      resolveFirst({ success: true, content: 'Obsolete first content' });
    });
    expect(screen.getByText('Inline latest')).toBeTruthy();
    expect(screen.queryByText('Obsolete first content')).toBeNull();
  });

  it('loads artifact HTML through the session preview API into an opaque sandbox', async () => {
    window.electronAPI = {
      oriaCore: {
        resolvePreviewTarget: vi.fn(async () => ({
          kind: 'file',
          previewKind: 'text',
          content: '<main>From file</main>',
        })),
      },
    } as unknown as ElectronAPI;
    render(
      <Preview proposal={{ title: 'Artifact', format: 'html', artifactPath: '/report.html' }} />
    );
    await waitFor(() =>
      expect(screen.getByTitle('Artifact preview').getAttribute('srcdoc')).toContain('From file')
    );
    expect(screen.getByTitle('Artifact preview').getAttribute('sandbox')).toBe('allow-scripts');
    expect(screen.getByTitle('Artifact preview').getAttribute('srcdoc')).toContain(
      'Content-Security-Policy'
    );
  });
});
