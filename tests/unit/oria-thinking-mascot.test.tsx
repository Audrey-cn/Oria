import '@testing-library/jest-dom/vitest';
import { act, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { RunThreadView } from '../../src/features/run-activity';
import { MessageList } from '../../src/modules/chat-shell/components/MessageList';
import { RunNarrativeHeader } from '../../src/modules/chat-shell/components/RunNarrativeHeader';
import { ThinkingBlock } from '../../src/modules/chat-shell/components/ThinkingBlock';
import { BotLiveStatusStrip } from '../../src/modules/bot-shell/components/BotLiveStatusStrip';
import { saveBotAppearance } from '../../src/shared/lib/botAppearance';
import { ActivityProfileContext, OriaThinkingMascot } from '../../src/shared/ui/OriaThinkingMascot';

describe('OriaThinkingMascot', () => {
  afterEach(() => localStorage.removeItem('oria:bot-appearance:v1'));

  it.each([
    ['thinking', 'observe'],
    ['tool', 'act'],
    ['writing', 'speak'],
  ] as const)('renders %s on the chief portrait with the %s gesture', (state, pose) => {
    render(<OriaThinkingMascot state={state} label="Oria activity" size={18} />);
    const mascot = screen.getByRole('img', { name: 'Oria activity' });
    expect(mascot).toHaveStyle({ width: '18px', height: '18px' });
    expect(mascot.querySelector('[data-object-companion="paper-boat"]')).toHaveAttribute(
      'data-pose',
      pose
    );
  });

  it('uses the current conversation or explicit member and refreshes a changed portrait', () => {
    saveBotAppearance('author', { persona: 'paper-book' });
    const photo = 'data:image/png;base64,YQ==';
    const view = (profile?: string | null) => (
      <ActivityProfileContext.Provider value="author">
        <OriaThinkingMascot profile={profile} className="custom-mascot" />
      </ActivityProfileContext.Provider>
    );
    const { container, rerender } = render(view());
    const mascot = container.querySelector('.custom-mascot')!;
    expect(mascot).toHaveAttribute('aria-hidden', 'true');
    expect(mascot.querySelector('[data-object-companion="paper-book"]')).toBeTruthy();
    act(() => saveBotAppearance('author', { photoDataUrl: photo }));
    expect(mascot.querySelector('img')).toHaveAttribute('src', photo);
    rerender(view(null));
    expect(mascot.querySelector('[data-object-companion="paper-boat"]')).toBeTruthy();
  });

  it('uses the profile of the open workbench session for its running narrative', () => {
    saveBotAppearance('reviewer', { persona: 'desk-bell' });
    saveBotAppearance(null, { persona: 'paper-book' });
    const session = (profile: string) => (
      <MessageList
        sessionId={profile}
        messages={[{ id: 'question', role: 'user', content: 'Review the draft', timestamp: 1 }]}
        isResponding
        isStreaming
        streamingText=""
        language="en"
        oriaCoreProfile={profile}
        oriaCoreTurnPresentation
        runThreadView={{
          id: 'run',
          status: 'running',
          title: 'Working',
          completedCount: 0,
          totalCount: 1,
          hiddenCount: 0,
          hasActivity: true,
          hasChanges: false,
          hasErrors: false,
          items: [],
        }}
      />
    );
    const { container, rerender } = render(session('reviewer'));
    const figure = () =>
      container.querySelector('[data-oria-mascot-state="tool"] [data-object-companion]');
    expect(figure()).toHaveAttribute('data-object-companion', 'desk-bell');
    rerender(session('default'));
    expect(figure()).toHaveAttribute('data-object-companion', 'paper-book');
  });

  it('mounts next to the running ThinkingBlock label and disappears when complete', () => {
    const { rerender } = render(<ThinkingBlock text="" isThinking language="en" />);
    const mascot = screen.getByText(/Thinking…/).previousElementSibling;
    expect(mascot).toHaveAttribute('data-oria-mascot-state', 'thinking');
    expect(mascot).toHaveStyle({ width: '15px' });
    rerender(<ThinkingBlock text="" isThinking={false} language="en" />);
    expect(screen.getByText('Thought').previousElementSibling).toBeNull();
  });

  it('shows the tool mascot in a running run narrative and restores the completion icon', () => {
    const thread: RunThreadView = {
      id: 'run-1',
      status: 'complete',
      title: 'Checked the file',
      completedCount: 1,
      totalCount: 1,
      hiddenCount: 0,
      hasActivity: true,
      hasChanges: false,
      hasErrors: false,
      items: [],
    };
    const { container, rerender } = render(
      <RunNarrativeHeader threadView={thread} isRunning language="en" />
    );
    const mascot = container.querySelector('[data-run-narrative-header] [data-oria-mascot]');
    expect(mascot).toHaveAttribute('data-oria-mascot-state', 'tool');
    expect(mascot).toHaveStyle({ width: '15px' });
    rerender(<RunNarrativeHeader threadView={thread} isRunning={false} language="en" />);
    expect(container.querySelector('[data-oria-mascot]')).toBeNull();
    expect(container.querySelector('[data-run-narrative-header] svg')).toBeTruthy();
  });

  it('tracks thinking, writing, and tool work in the live Bot strip', () => {
    const { rerender } = render(<BotLiveStatusStrip motionState="thinking" language="en" />);
    const mascot = () => screen.getByRole('status').querySelector('[data-oria-mascot]');
    expect(mascot()).toHaveAttribute('data-oria-mascot-state', 'thinking');
    expect(mascot()).toHaveStyle({ width: '16px' });

    rerender(<BotLiveStatusStrip motionState="thinking" language="en" streamingReply />);
    expect(mascot()).toHaveAttribute('data-oria-mascot-state', 'writing');
    expect(screen.getByRole('status')).toHaveTextContent('Writing reply…');

    rerender(<BotLiveStatusStrip motionState="executing" language="en" streamingReply />);
    expect(mascot()).toHaveAttribute('data-oria-mascot-state', 'tool');
    expect(screen.getByRole('status')).toHaveTextContent('Running tools…');

    rerender(<BotLiveStatusStrip motionState="idle" language="en" />);
    expect(screen.queryByRole('status')).toBeNull();
  });
});
