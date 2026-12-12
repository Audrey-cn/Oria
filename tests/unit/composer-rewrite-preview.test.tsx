import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useChatStore } from '../../src/stores/useChatStore';
import type { ChatSession } from '../../src/entities/session';
import { InputArea } from '../../src/widgets/composer/ui/InputArea';

vi.mock('../../src/shared/ui/model-selector/ModelSelector', () => ({ ModelSelector: () => null }));
vi.mock('../../src/features/permission-settings', () => ({ RunModeSelector: () => null }));
const { appStore } = vi.hoisted(() => {
  const state = {
    settings: { composerTabRewriteEnabled: true },
    updateSettings: vi.fn((patch: { composerTabRewriteEnabled: boolean }) => {
      Object.assign(state.settings, patch);
    }),
  };
  return { appStore: state };
});
vi.mock('../../src/stores/useAppStore', () => ({
  useAppStore: (selector: (state: typeof appStore) => unknown) => selector(appStore),
}));

function Composer({
  initial = 'fix issue',
  onSend = vi.fn(),
  sessionId = 'session-1',
}: {
  initial?: string;
  onSend?: (draft: string) => void;
  sessionId?: string;
}) {
  const [input, setInput] = useState(initial);
  return (
    <InputArea
      sessionId={sessionId}
      input={input}
      onInputChange={setInput}
      isResponding={false}
      modelProvider="test"
      modelName="test"
      mode="act"
      runMode="standard"
      language="en"
      hasMessages
      agentStatus="configured"
      capabilities={{ runningSubmit: 'queue', attachments: true, goal: false }}
      onSend={() => {
        onSend(input);
        return true;
      }}
      onOpenSettings={vi.fn()}
      onStop={vi.fn()}
      onSteer={vi.fn()}
    />
  );
}

beforeEach(() => {
  vi.useFakeTimers();
  appStore.settings.composerTabRewriteEnabled = true;
  appStore.updateSettings.mockClear();
  localStorage.removeItem('oria:tab-rewrite-hint-seen:v1');
  useChatStore.setState({
    sessions: [
      {
        id: 'session-1',
        messages: [
          {
            id: 'reply-1',
            role: 'assistant',
            content: 'Updated the code patch.',
            timestamp: new Date(),
          },
        ],
      },
    ] as ChatSession[],
  });
  vi.stubGlobal('electronAPI', {
    oriaCore: {
      rewriteComposerPrompt: vi.fn().mockResolvedValue({ suggestion: 'Please fix the issue.' }),
      cancelComposerRewrite: vi.fn().mockResolvedValue(undefined),
    },
  });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function preview() {
  const textarea = screen.getByRole('textbox') as HTMLTextAreaElement;
  fireEvent.keyDown(textarea, { key: 'Tab' });
  await act(async () => {});
  expect(screen.getByText('Please fix the issue.')).toBeTruthy();
  expect(textarea.value).toBe('fix issue');
  return textarea;
}

describe('inline rewrite preview', () => {
  it('offers the hint after 18 characters and persists dismissal across composers', () => {
    const view = render(<Composer initial="" />);
    const textarea = screen.getByRole('textbox');
    fireEvent.change(textarea, { target: { value: 'a'.repeat(17) } });
    expect(screen.queryByText('Press Tab to polish draft')).toBeNull();
    fireEvent.change(textarea, { target: { value: 'a'.repeat(18) } });
    expect(screen.getByText('Press Tab to polish draft')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss rewrite hint' }));
    view.unmount();
    render(<Composer initial={'a'.repeat(18)} />);
    expect(screen.queryByText('Press Tab to polish draft')).toBeNull();
  });

  it('enables rewrite and persists the discovery interaction in one click', async () => {
    appStore.settings.composerTabRewriteEnabled = false;
    render(<Composer initial="Please inspect the current issue" />);
    fireEvent.click(screen.getByRole('button', { name: 'Enable Tab Rewrite' }));
    expect(appStore.updateSettings).toHaveBeenCalledWith({ composerTabRewriteEnabled: true });
    expect(screen.queryByRole('button', { name: 'Enable Tab Rewrite' })).toBeNull();
    expect(localStorage.getItem('oria:tab-rewrite-hint-seen:v1')).toBe('1');
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Tab' });
    expect(window.electronAPI!.oriaCore.rewriteComposerPrompt).toHaveBeenCalledTimes(1);
    await act(async () => {});
  });

  it('reads the active Fast Utility route again for each Tab rewrite', async () => {
    const slots = {
      fast_utility: { engine: 'oria-core', model: 'api:openrouter/vendor/fast-model' },
    };
    const getRoutingPolicy = vi
      .fn()
      .mockResolvedValueOnce({ routingEnabled: true, slots })
      .mockResolvedValueOnce({ routingEnabled: false, slots });
    Object.assign(window.electronAPI!, { cliAgentBot: { getRoutingPolicy } });
    const rewrite = vi.mocked(window.electronAPI!.oriaCore.rewriteComposerPrompt);

    render(<Composer />);
    const textarea = await preview();
    expect(rewrite).toHaveBeenLastCalledWith(
      expect.objectContaining({
        sessionId: 'session-1',
        mainModel: { provider: 'openrouter', model: 'vendor/fast-model' },
        preferMainModel: true,
      })
    );

    fireEvent.keyDown(textarea, { key: 'Escape' });
    await preview();
    expect(getRoutingPolicy).toHaveBeenCalledTimes(2);
    expect(rewrite.mock.lastCall?.[0]).not.toHaveProperty('mainModel');
  });

  it.each([
    [
      'off',
      () =>
        Promise.resolve({
          routingEnabled: false,
          slots: { fast_utility: { target: 'api:mimo/fast' } },
        }),
    ],
    ['unset', () => Promise.resolve({ routingEnabled: true, slots: {} })],
    ['unavailable', () => Promise.reject(new Error('offline'))],
  ])('keeps the draft model when Fast Utility is %s', async (_name, getRoutingPolicy) => {
    Object.assign(window.electronAPI!, { cliAgentBot: { getRoutingPolicy } });
    render(<Composer sessionId="oria-core-draft" />);
    await preview();
    const rewrite = vi.mocked(window.electronAPI!.oriaCore.rewriteComposerPrompt);
    expect(rewrite.mock.lastCall?.[0]).toMatchObject({
      profile: null,
      mainModel: { provider: 'test', model: 'test' },
    });
    expect(rewrite.mock.lastCall?.[0]).not.toHaveProperty('preferMainModel');
  });

  it('drops a pending rewrite if the draft changes during routing lookup', async () => {
    let resolvePolicy!: (policy: unknown) => void;
    const getRoutingPolicy = vi.fn(
      () =>
        new Promise((resolve) => {
          resolvePolicy = resolve;
        })
    );
    Object.assign(window.electronAPI!, { cliAgentBot: { getRoutingPolicy } });
    render(<Composer />);
    const textarea = screen.getByRole('textbox');
    fireEvent.keyDown(textarea, { key: 'Tab' });
    await act(async () => {});
    fireEvent.change(textarea, { target: { value: 'new draft' } });
    await act(async () => resolvePolicy({ routingEnabled: false }));
    expect(window.electronAPI!.oriaCore.rewriteComposerPrompt).not.toHaveBeenCalled();
  });

  it('fills an empty composer from the assistant reply without sending', () => {
    const send = vi.fn();
    render(<Composer initial="" onSend={send} />);
    const textarea = screen.getByRole('textbox') as HTMLTextAreaElement;
    expect(screen.getByText('Run the relevant tests and check git diff')).toBeTruthy();
    fireEvent.keyDown(textarea, { key: 'Tab' });
    expect(textarea.value).toBe('Run the relevant tests and check git diff');
    expect(send).not.toHaveBeenCalled();
  });
  it('dismisses the empty suggestion with Escape', () => {
    render(<Composer initial="" />);
    expect(screen.getByText('Run the relevant tests and check git diff')).toBeTruthy();
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Escape' });
    expect(screen.queryByText('Run the relevant tests and check git diff')).toBeNull();
  });
  it('keeps the suggestion dismissed after typing and restores it for a new reply', () => {
    render(<Composer initial="" />);
    const textarea = screen.getByRole('textbox') as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: 'x' } });
    fireEvent.change(textarea, { target: { value: '' } });
    expect(screen.queryByText('Run the relevant tests and check git diff')).toBeNull();
    act(() => {
      useChatStore.setState({
        sessions: [
          {
            id: 'session-1',
            messages: [
              {
                id: 'reply-2',
                role: 'assistant',
                content: 'Here is the recommended plan.',
                timestamp: new Date(),
              },
            ],
          },
        ] as ChatSession[],
      });
    });
    expect(screen.getByText('Proceed with the recommended plan')).toBeTruthy();
  });
  it('accepts the preview on Enter and sends it only on a second Enter', async () => {
    const send = vi.fn();
    render(<Composer onSend={send} />);
    const textarea = await preview();
    fireEvent.keyDown(textarea, { key: 'Enter' });
    expect(send).not.toHaveBeenCalled();
    expect(textarea.value).toBe('Please fix the issue.');
    await act(async () => fireEvent.keyDown(textarea, { key: 'Enter' }));
    expect(send).toHaveBeenCalledWith('Please fix the issue.');
    expect(document.querySelector('[data-composer-rewrite-preview]')).toBeNull();
  });
  it.each([{ metaKey: true }, { ctrlKey: true }])(
    'accepts with Tab and undoes with %j',
    async (modifier) => {
      const send = vi.fn();
      render(<Composer onSend={send} />);
      const textarea = await preview();
      fireEvent.keyDown(textarea, { key: 'Tab' });
      expect(send).not.toHaveBeenCalled();
      expect(textarea.value).toBe('Please fix the issue.');
      expect(document.querySelector('[data-composer-rewrite-preview]')).toBeNull();
      expect(fireEvent.keyDown(textarea, { key: 'z', ...modifier })).toBe(false);
      expect(textarea.value).toBe('fix issue');
    }
  );
  it('dismisses with Escape without changing the draft', async () => {
    render(<Composer />);
    const textarea = await preview();
    fireEvent.keyDown(textarea, { key: 'Escape' });
    expect(textarea.value).toBe('fix issue');
    expect(screen.queryByText('Please fix the issue.')).toBeNull();
  });
  it('clears a stale preview when the draft changes', async () => {
    render(<Composer />);
    const textarea = await preview();
    fireEvent.change(textarea, { target: { value: 'new draft' } });
    expect(textarea.value).toBe('new draft');
    expect(screen.queryByText('Please fix the issue.')).toBeNull();
  });
});
