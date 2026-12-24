// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RpeProposalReview, RpeTaskView } from '../../electron/shared/rpe-workflow';
import { MarkdownRenderer } from '../../src/modules/chat-shell/components/MarkdownRenderer';
import { FullAccessConfirmDialog } from '../../src/modules/oria-shell/components/FullAccessConfirmDialog';
import { OriaCoreDesktopWorkspace } from '../../src/modules/oria-shell/components/OriaCoreDesktopWorkspace';
import { PermissionModeSelector } from '../../src/modules/oria-shell/components/PermissionModeSelector';
import { useRpeProposalReviews } from '../../src/modules/oria-shell/components/RpeProposalReviews';
import { useOriaCorePromptSubmission } from '../../src/modules/oria-shell/hooks/useOriaCorePromptActions';
import { emptyOriaCoreChatProjection } from '../../src/modules/oria-shell/model/projectOriaCoreEvent';
import type { OriaCoreChatProjection } from '../../src/modules/oria-shell/model/types';
import { executeFileOpen } from '../../src/shared/lib/fileOpenRouting';
import { LatexPreview } from '../../src/shared/ui/LatexPreview';
import { InputArea } from '../../src/widgets/composer/ui/InputArea';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('local file and Markdown links', () => {
  it('opens externally routed local paths through the file bridge', () => {
    const openFilePath = vi.fn(async () => ({ ok: true }));
    const openExternalUrl = vi.fn();
    vi.stubGlobal('electronAPI', { openFilePath, openExternalUrl });
    const path = '/tmp/report.';

    executeFileOpen(path);

    expect(openFilePath).toHaveBeenCalledWith(path);
    expect(openExternalUrl).not.toHaveBeenCalled();
  });

  it('opens a compiled PDF through the file bridge', async () => {
    const pdfPath = '/tmp/compiled report.pdf';
    const openFilePath = vi.fn(async () => ({ ok: true }));
    const openExternalUrl = vi.fn();
    vi.stubGlobal('electronAPI', {
      latex: { compile: async () => ({ success: true, pdfPath }) },
      openFilePath,
      openExternalUrl,
    });
    render(<LatexPreview source="Document source" />);

    fireEvent.click(screen.getByRole('button', { name: 'Compile' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Open PDF' }));

    expect(openFilePath).toHaveBeenCalledWith(pdfPath);
    expect(openExternalUrl).not.toHaveBeenCalled();
  });

  it.each([
    [
      'https://en.wikipedia.org/wiki/Electron_(software)',
      'https://en.wikipedia.org/wiki/Electron_(software)',
    ],
    ['https://example.test/docs)', 'https://example.test/docs'],
    ['https://example.test/docs[1]]', 'https://example.test/docs%5B1%5D'],
  ])('normalizes the Markdown destination %s', (destination, expected) => {
    const openExternalUrl = vi.fn();
    vi.stubGlobal('electronAPI', { openExternalUrl });
    render(<MarkdownRenderer content={`[Documentation](<${destination}>)`} language="en" />);

    const link = screen.getByRole('link', { name: 'Documentation' });
    expect(link.getAttribute('href')).toBe(expected);
    fireEvent.click(link);
    expect(openExternalUrl).toHaveBeenCalledWith(expected);
  });

  it('lets fragment links navigate natively', () => {
    const openExternalUrl = vi.fn();
    vi.stubGlobal('electronAPI', { openExternalUrl });
    render(<MarkdownRenderer content="[Section](#section)" language="en" />);

    const link = screen.getByRole('link', { name: 'Section' });
    expect(link.getAttribute('href')).toBe('#section');
    expect(fireEvent.click(link)).toBe(true);
    expect(openExternalUrl).not.toHaveBeenCalled();
  });

  it('disables file links when there is no file opener', () => {
    render(<MarkdownRenderer content="[Report](/tmp/report.pdf)" language="en" />);

    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Report' }).disabled).toBe(true);
  });
});

describe('composer attachment imports', () => {
  function renderComposer() {
    return render(
      <InputArea
        sessionId="composer-attachments"
        input=""
        isResponding={false}
        modelProvider="ollama"
        modelName="qwen2.5"
        mode="agent"
        runMode="standard"
        language="en"
        hasMessages={false}
        agentStatus="configured"
        onInputChange={vi.fn()}
        onSend={vi.fn().mockResolvedValue(true)}
        onOpenSettings={vi.fn()}
        onStop={vi.fn()}
        onSteer={vi.fn()}
      />
    );
  }

  function dropFiles(container: HTMLElement, ...files: File[]) {
    const composer = container.querySelector('[data-task-canvas-composer="true"]');
    if (!composer) throw new Error('Composer surface is missing.');
    fireEvent.drop(composer, { dataTransfer: { files, getData: () => '' } });
  }

  it('reports oversized files before reading their contents', async () => {
    const oversized = new File([], 'oversized.png', { type: 'image/png' });
    Object.defineProperty(oversized, 'size', { value: 16 * 1024 * 1024 + 1 });
    const arrayBuffer = vi.spyOn(oversized, 'arrayBuffer');
    const saveClipboardFile = vi.fn();
    vi.stubGlobal('electronAPI', { filesystem: { saveClipboardFile } });
    const { container } = renderComposer();

    dropFiles(container, oversized);

    expect((await screen.findByRole('alert')).textContent).toContain('16 MB');
    expect(arrayBuffer).not.toHaveBeenCalled();
    expect(saveClipboardFile).not.toHaveBeenCalled();
  });

  it('revokes a replaced preview and releases the remaining URL on unmount', async () => {
    const createObjectURL = vi
      .fn()
      .mockReturnValueOnce('blob:first')
      .mockReturnValueOnce('blob:second');
    const revokeObjectURL = vi.fn();
    const TestUrl = class extends URL {};
    Object.assign(TestUrl, { createObjectURL, revokeObjectURL });
    vi.stubGlobal('URL', TestUrl);
    vi.stubGlobal('electronAPI', {
      filesystem: {
        saveClipboardFile: async () => ({ success: true, filePath: '/attachments/repeated.png' }),
      },
    });
    const file = new File(['image'], 'repeated.png', { type: 'image/png' });
    const { container, unmount } = renderComposer();

    dropFiles(container, file, file);

    expect((await screen.findByRole('img', { name: file.name })).getAttribute('src')).toBe(
      'blob:second'
    );
    expect(revokeObjectURL).toHaveBeenCalledExactlyOnceWith('blob:first');
    unmount();
    expect(revokeObjectURL.mock.calls).toEqual([['blob:first'], ['blob:second']]);
  });
});

describe('permission confirmation', () => {
  it('applies Full Auto only after confirmation', async () => {
    const onSelect = vi.fn(async () => true);
    render(
      <PermissionModeSelector
        state={{
          currentModeId: 'default',
          availableModes: [
            { id: 'default', name: 'Default', description: 'Ask for approval' },
            { id: 'dont_ask', name: 'Full access', description: 'Allow full access' },
          ],
        }}
        language="en"
        pending={false}
        disabled={false}
        allowFullAutoMode
        onSelect={onSelect}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: 'Ask for approval' }));
    fireEvent.click(screen.getByRole('menuitemradio', { name: /^Full Auto/ }));
    const dialog = screen.getByRole('dialog');
    expect(onSelect).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Confirm' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(onSelect).toHaveBeenCalledExactlyOnceWith('dont_ask', 'full-auto');
  });

  it.each([false, new Error('Permission service unavailable')])(
    'shows a confirmation failure inside the dialog (%s)',
    async (failure) => {
      const onClose = vi.fn();
      const onConfirm = async () => {
        if (failure instanceof Error) throw failure;
        return failure;
      };
      render(
        <FullAccessConfirmDialog isOpen language="en" onClose={onClose} onConfirm={onConfirm} />
      );

      const dialog = within(screen.getByRole('dialog'));
      const confirm = dialog.getByRole('button', { name: 'Confirm' }) as HTMLButtonElement;
      fireEvent.click(confirm);

      const alert = await dialog.findByRole('alert');
      expect(alert.textContent).toContain(
        failure instanceof Error ? failure.message : 'Could not change permissions'
      );
      expect(confirm.disabled).toBe(false);
      expect(onClose).not.toHaveBeenCalled();
    }
  );
});

it('submits plan approval and revisions through the chat projection', async () => {
  const sessionId = 'plan-session';
  const submitPrompt = vi.fn(async () => ({ accepted: true }));
  const noop = vi.fn();
  vi.stubGlobal('electronAPI', { oriaCore: { submitPrompt } });
  const { result } = renderHook(() => {
    const [projection, setProjection] = useState<OriaCoreChatProjection>(() => ({
      ...emptyOriaCoreChatProjection({ state: 'ready', version: '', commit: '' }),
      activeSessionId: sessionId,
      streamingText: 'Previous stream',
      streamSegmentId: 2,
    }));
    const submit = useOriaCorePromptSubmission({
      activeSessionRef: { current: sessionId },
      setProjection,
      setError: noop,
    });
    return { projection, submit };
  });
  render(
    <OriaCoreDesktopWorkspace
      sessionId={sessionId}
      cwd={null}
      language="en"
      state={{
        activeView: 'preview',
        previewTabs: [],
        activePreviewId: null,
        agentTerminals: [],
        activeTerminalId: null,
      }}
      tabs={[
        {
          kind: 'plan',
          id: 'plan',
          title: 'Plan',
          source: 'manual',
          closable: true,
          createdAt: 0,
          updatedAt: 0,
        },
      ]}
      activeTabId="plan"
      width={600}
      minWidth={320}
      maxWidth={800}
      closeThreshold={200}
      isFullWidth
      planSteps={[{ id: 'step', description: 'Update the workspace', completed: false }]}
      onSubmitPlanPrompt={async (prompt) => {
        await result.current.submit(prompt, [], sessionId);
      }}
      onActivateTab={noop}
      onCloseTab={noop}
      onRequestClose={noop}
      onWidthChange={noop}
      onSelectTerminal={noop}
      onCloseTerminal={noop}
      onOpenPreview={vi.fn().mockResolvedValue(undefined)}
    />
  );

  fireEvent.click(screen.getByRole('button', { name: 'Proceed' }));
  await screen.findByText('Execution approved');
  expect(result.current.projection).toMatchObject({
    messages: [{ role: 'user', content: 'Plan approved. Please proceed with execution.' }],
    activeTurnStatus: 'running',
    streamingText: '',
    streamSegmentId: 0,
  });

  fireEvent.click(screen.getByRole('button', { name: 'Comment on step 1' }));
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Keep the layout' } });
  fireEvent.click(screen.getByRole('button', { name: 'Request changes' }));
  await screen.findByText('Feedback sent');
  expect(result.current.projection.messages.at(-1)).toMatchObject({
    role: 'user',
    content: expect.stringContaining('Keep the layout'),
  });
  expect(submitPrompt).toHaveBeenCalledTimes(2);
});

describe('RPE proposal reviews', () => {
  const proposal: RpeProposalReview = {
    hostProposalId: 'host-release',
    id: 'release-review',
    title: 'Release workflow',
    summary: 'Review the release',
    content: 'Deploy the release.',
    status: 'pending',
    operationId: 'release-operation',
    state: 'awaiting_confirmation',
    digest: 'release-digest',
    generation: 2,
    confirmationId: null,
    runId: null,
    errors: [],
  };

  const reviewBinding = {
    sessionId: 'release-session',
    reviewId: 'release-review',
    proposalId: 'host-release',
    digest: 'release-digest',
    confirmationId: null,
  };
  function Reviews() {
    return useRpeProposalReviews('release-session', 'en');
  }

  it('rejects only after the reviewer confirms the identified pending proposal', async () => {
    const cancelTask = vi.fn(async () => ({ status: 'cancelled' }));
    const listReviews = vi
      .fn()
      .mockResolvedValueOnce([proposal])
      .mockResolvedValue([{ ...proposal, status: 'rejected', state: 'cancelled' }]);
    vi.stubGlobal('electronAPI', { rpeWorkflow: { cancelTask, listReviews } });
    render(<Reviews />);

    fireEvent.click(await screen.findByRole('button', { name: 'Reject proposal' }));
    expect(cancelTask).not.toHaveBeenCalled();
    expect(screen.getByText(/release-operation/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Confirm withdrawal' }));

    await screen.findByText('Changes requested');
    expect(cancelTask).toHaveBeenCalledExactlyOnceWith({
      operationId: 'release-operation',
      expectedGeneration: 2,
      reviewBinding,
      reason: undefined,
    });
    expect(screen.queryByRole('button', { name: 'Reject proposal' })).toBeNull();
  });

  it('sends review feedback as the rejection reason and shows failures in the modal footer', async () => {
    const receipt = Promise.withResolvers<Pick<RpeTaskView, 'status' | 'errors'>>();
    const cancelTask = vi.fn(() => receipt.promise);
    vi.stubGlobal('electronAPI', {
      rpeWorkflow: { cancelTask, listReviews: async () => [proposal] },
    });
    render(<Reviews />);
    fireEvent.click(
      await screen.findByRole('button', { name: 'Review proposal: Release workflow' })
    );
    const modal = screen.getByRole('dialog');
    const dialog = within(modal);
    fireEvent.click(dialog.getByRole('button', { name: /^Add comment:/ }));
    fireEvent.change(dialog.getByRole('textbox', { name: 'Comment' }), {
      target: { value: '  Start with a canary.  ' },
    });
    fireEvent.click(dialog.getByRole('button', { name: 'Save comment' }));
    const submit = dialog.getByRole<HTMLButtonElement>('button', { name: 'Submit Review (1)' });
    fireEvent.click(submit);

    expect(submit.disabled).toBe(true);
    expect(cancelTask).toHaveBeenCalledExactlyOnceWith({
      operationId: 'release-operation',
      expectedGeneration: 2,
      reviewBinding,
      reason:
        'Document feedback: Release workflow\n\n1.\n> Deploy the release.\n\nStart with a canary.',
    });
    await act(async () => receipt.resolve({ status: 'forbidden', errors: ['Proposal changed'] }));

    expect(dialog.getByRole('alert').closest('footer')).toBe(modal.querySelector('footer'));
    expect(dialog.getByRole('alert').textContent).toBe('Proposal changed');
    expect(submit.disabled).toBe(false);
  });
});
