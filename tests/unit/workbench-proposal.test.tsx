import { buildProposalDecisionPrompt } from '../../src/shared/lib/proposal';
// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  within,
  waitFor,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Suspense } from 'react';
import { OriaCoreConversationMessageList } from '../../src/modules/oria-shell/components/OriaCoreConversationMessageList';
import { MarkdownRenderer } from '../../src/modules/chat-shell/components/MarkdownRenderer';
import { MessageList } from '../../src/modules/chat-shell/components/MessageList';
import { useOriaCorePromptSubmission } from '../../src/modules/oria-shell/hooks/useOriaCorePromptActions';

vi.mock('../../src/features/usage-tracking', () => ({ UsageWelcomeDashboard: () => null }));

HTMLElement.prototype.scrollTo ??= () => undefined;

const proposalJson = JSON.stringify({
  title: 'Ship the dashboard',
  content: 'Build the reviewed UI.',
});
const fence = '```newcc-proposal\n' + proposalJson + '\n```';

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('Workbench proposal follow-ups', () => {
  it('shows only the mounted matching receipt, and keeps review comments copyable', async () => {
    const proposal = { id: 'release', title: 'Release', status: 'approved' as const };
    const view = (comments: string, id = proposal.id) => (
      <MessageList
        sessionId="workbench"
        language="en"
        isResponding={false}
        isStreaming={false}
        streamingText=""
        onSubmitProposalDecision={vi.fn()}
        messages={[
          {
            id: 'assistant',
            role: 'assistant',
            timestamp: new Date(1),
            content: '```newcc-proposal\n' + JSON.stringify(proposal) + '\n```',
          },
          {
            id: 'user',
            role: 'user',
            timestamp: new Date(2),
            content: buildProposalDecisionPrompt({ ...proposal, id }, 'approved', { comments }),
          },
        ]}
      />
    );
    const app = render(view(''));
    await screen.findByRole('button', { name: 'Release' });
    expect(app.container.querySelector('.ncc-decision-pill')).toBeNull();
    expect(app.container.textContent).not.toContain('proposal_decision');
    app.rerender(view('', 'different'));
    expect(screen.getByText('✓ Approved · Release')).toBeTruthy();
    app.rerender(view('Check logs'));
    const summary = '✓ Approved · Release · Check logs';
    const pill = screen.getByText(summary).closest('.ncc-decision-pill')!;
    const writeText = vi.fn(async () => {});
    vi.stubGlobal(
      'navigator',
      Object.assign(Object.create(navigator), { clipboard: { writeText } })
    );
    try {
      fireEvent.click(within(pill as HTMLElement).getByRole('button', { name: 'Copy' }));
      await waitFor(() => expect(writeText).toHaveBeenCalledWith(summary));
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('rejects a delayed proposal follow-up after the active thread changes', async () => {
    const setProjection = vi.fn();
    const { result } = renderHook(() =>
      useOriaCorePromptSubmission({
        activeSessionRef: { current: 'other-thread' },
        setProjection,
        setError: vi.fn(),
      })
    );
    expect(await result.current('Proceed with this proposal', [], 'original-thread')).toBe(false);
    expect(setProjection).not.toHaveBeenCalled();
  });
  it('renders a closed proposal inline and submits the decision to the thread', async () => {
    const submit = vi.fn();
    render(
      <MarkdownRenderer
        language="en"
        sessionId="workbench"
        content={fence}
        onSubmitDecision={submit}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Proceed', exact: true }));
    await waitFor(() => expect(submit).toHaveBeenCalledOnce());
    expect(submit.mock.calls[0][0]).toContain('Ship the dashboard');
    expect((await screen.findByRole('status')).textContent).toContain('Proceeded with');
    expect(screen.queryByRole('button', { name: 'Proceed', exact: true })).toBeNull();
    expect(screen.getByRole('button', { name: 'Ship the dashboard' })).toBeTruthy();
  });

  it.each([
    '```newcc-proposal\n{"title":',
    '```newcc-proposal\n' + proposalJson,
    '```newcc-proposal\n{broken}\n```',
  ])('keeps incomplete or malformed streamed blocks as formatted text (%s)', (content) => {
    const submit = vi.fn();
    const { container } = render(
      <MarkdownRenderer language="en" content={content} isStreaming onSubmitDecision={submit} />
    );
    expect(screen.queryByRole('button', { name: 'Proceed', exact: true })).toBeNull();
    expect(container.textContent).toBeTruthy();
    expect(submit).not.toHaveBeenCalled();
  });

  it('keeps a complete proposal disabled until streaming finishes', () => {
    render(
      <MarkdownRenderer language="en" content={fence} isStreaming onSubmitDecision={vi.fn()} />
    );
    expect(
      (screen.getByRole('button', { name: 'Proceed', exact: true }) as HTMLButtonElement).disabled
    ).toBe(true);
  });

  it('passes the active thread owner to assistant messages through MessageList', async () => {
    const submit = vi.fn();
    render(
      <MessageList
        sessionId="workbench"
        language="en"
        messages={[{ id: 'a', role: 'assistant', content: fence, timestamp: new Date(1) }]}
        isResponding={false}
        isStreaming={false}
        streamingText=""
        onSubmitProposalDecision={submit}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Proceed', exact: true }));
    await waitFor(() => expect(submit).toHaveBeenCalledOnce());
    expect(submit.mock.calls[0][0]).toContain('Ship the dashboard');
    await screen.findByRole('status');
    expect(screen.queryByRole('button', { name: 'Proceed', exact: true })).toBeNull();
  });

  it('keeps an open workspace preview readable when a later user message supersedes the proposal', async () => {
    const open = vi.fn();
    const submit = vi.fn();
    const assistant = {
      id: 'a',
      role: 'assistant' as const,
      content: fence,
      timestamp: new Date(1),
    };
    const view = (withFollowUp: boolean) => (
      <OriaCoreConversationMessageList
        sessionId="workbench"
        language="en"
        workspaceAvailable
        messages={
          withFollowUp
            ? [
                assistant,
                {
                  id: 'u',
                  role: 'user',
                  content: 'Please shorten the plan.',
                  timestamp: new Date(2),
                },
              ]
            : [assistant]
        }
        isResponding={false}
        isStreaming={false}
        streamingText=""
        onSubmitProposalDecision={submit}
        onOpenProposalPreview={open}
        onOpenPreview={vi.fn()}
        onNavigateWorkspace={vi.fn()}
        onReportError={vi.fn()}
      />
    );
    const withSuspense = (followUp: boolean) => (
      <Suspense fallback={null}>{view(followUp)}</Suspense>
    );
    const { rerender } = render(withSuspense(false));
    fireEvent.click(
      await screen.findByRole('button', { name: 'Review proposal: Ship the dashboard' })
    );
    const controls = open.mock.calls[0][2];
    expect(controls.disabled).toBe(false);
    rerender(withSuspense(true));
    expect(controls.disabled).toBe(true);
    expect(screen.queryByRole('button', { name: 'Proceed', exact: true })).toBeNull();
    expect(
      screen.getByRole('button', { name: 'Review proposal: Ship the dashboard' })
    ).toBeTruthy();
    expect(submit).not.toHaveBeenCalled();
  });

  it('does not activate proposal blocks from user messages', () => {
    render(
      <MessageList
        sessionId="workbench"
        language="en"
        messages={[{ id: 'u', role: 'user', content: fence, timestamp: new Date(1) }]}
        isResponding={false}
        isStreaming={false}
        streamingText=""
        onSubmitProposalDecision={vi.fn()}
      />
    );
    expect(screen.queryByRole('button', { name: 'Proceed', exact: true })).toBeNull();
  });
});

it.each([true, false])(
  'routes proposal preview through the Hermes workspace capability (%s)',
  async (available) => {
    const open = vi.fn();
    render(
      <Suspense fallback={null}>
        <OriaCoreConversationMessageList
          sessionId="proposal-preview"
          language="en"
          workspaceAvailable={available}
          workspaceRoot="/repo"
          messages={[
            {
              id: 'a',
              role: 'assistant',
              timestamp: new Date(1),
              content:
                '```newcc-proposal\n' +
                JSON.stringify({ title: 'Review document', artifactPath: 'docs/plan.md' }) +
                '\n```',
            },
          ]}
          isResponding={false}
          isStreaming={false}
          streamingText=""
          onSubmitProposalDecision={vi.fn()}
          onOpenPreview={open}
          onNavigateWorkspace={vi.fn()}
          onReportError={vi.fn()}
        />
      </Suspense>
    );
    fireEvent.click(
      await screen.findByRole('button', { name: 'Review proposal: Review document' })
    );
    if (available) {
      await waitFor(() => expect(open).toHaveBeenCalledWith('/repo/docs/plan.md'));
      expect(screen.queryByRole('dialog')).toBeNull();
    } else {
      await screen.findByRole('dialog');
      expect(open).not.toHaveBeenCalled();
    }
  }
);
