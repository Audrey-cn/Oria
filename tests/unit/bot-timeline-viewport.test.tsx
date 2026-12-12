import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { useBotTimelineViewport } from '../../src/modules/bot-shell/hooks/useBotTimelineViewport';
import { readConversationScroll, writeConversationScroll } from '../../src/modules/chat-shell';

const key = 'viewport-test:bot-1';

function Timeline() {
  const { timeline, scrolledAway } = useBotTimelineViewport(key, true, true);
  return (
    <div ref={timeline} role="log" data-following={!scrolledAway}>
      <div className="bot-messages" />
    </div>
  );
}

function mountTimeline() {
  const view = render(<Timeline />);
  const log = view.getByRole('log');
  const layout = { content: 2000, height: 400, width: 840 };
  let top = 0;
  Object.defineProperties(log, {
    scrollTop: {
      get: () => top,
      set: (next: number) => {
        top = Math.min(next, layout.content - layout.height);
      },
    },
    scrollHeight: { get: () => layout.content },
    clientHeight: { get: () => layout.height },
  });
  Object.defineProperty(log.firstElementChild!, 'clientWidth', { get: () => layout.width });
  log.scrollTop = 1600;
  fireEvent.scroll(log);
  return { log, layout, commit: () => view.rerender(<Timeline />) };
}

afterEach(() => {
  cleanup();
  writeConversationScroll(key, undefined);
});

describe('Bot timeline follow intent', () => {
  it('keeps the tail when removing an attachment clamps scrollTop before the next window resize', () => {
    const { log, layout, commit } = mountTimeline();
    layout.height += 46;
    log.scrollTop -= 46;
    commit();
    // The narrowed message column wraps before the queued scroll event runs.
    layout.width = 362;
    layout.content = 5000;
    layout.height = 300;
    fireEvent.scroll(log);
    expect(log.dataset.following).toBe('true');
    expect(readConversationScroll(key)).toBeUndefined();
    commit();
    expect(log.scrollTop).toBe(4700);
  });

  it('handles two opposite composer resizes coalesced into one frame', () => {
    const { log, layout, commit } = mountTimeline();
    layout.height += 168;
    log.scrollTop -= 168;
    commit();
    layout.height -= 168;
    commit();
    fireEvent.scroll(log);
    expect(log.dataset.following).toBe('true');
    expect(log.scrollTop).toBe(1600);
  });

  it('leaves the reader in history after an explicit upward gesture during reflow', () => {
    const { log, layout, commit } = mountTimeline();
    fireEvent.wheel(log, { deltaY: -200 });
    layout.height += 46;
    log.scrollTop = 1400;
    fireEvent.scroll(log);
    commit();
    expect(log.dataset.following).toBe('false');
    expect(log.scrollTop).toBe(1400);
    expect(readConversationScroll(key)).toBe(1400);
  });
});
