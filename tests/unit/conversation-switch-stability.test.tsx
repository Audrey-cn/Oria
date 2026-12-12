/** @vitest-environment jsdom */
import { useLayoutEffect } from 'react';
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useMainScrollController } from '../../src/modules/chat-shell/components/useMainScrollController';
import { useSwitchFrame } from '../../src/modules/chat-shell/hooks/useSwitchFrame';
import { BotGroupConversationPane } from '../../src/modules/bot-shell/components/BotGroupConversationPane';
import type { BotGroupsController } from '../../src/modules/bot-shell/hooks/useBotGroups';

const room = (id: string) => ({
  room_id: id,
  name: id,
  members: [],
  authority_gateway_id: 'gateway',
  authority_epoch: 1,
  revision: 1,
  created_at: 1,
  updated_at: 1,
});
function groupController(id: string): BotGroupsController {
  const activeGroup = room(id);
  return {
    available: true,
    groups: [activeGroup],
    activeGroupId: id,
    activeGroup,
    state: {
      room: activeGroup,
      context: { purpose: '', notes: '', routing: 'lead', lead_member_id: '' },
      driver_status: {
        running: true,
        working: false,
        blocked: false,
        counts: {},
        pending_actions: [],
        member_activity: [],
        peer_routes: [],
      },
    },
    events: [],
    loading: false,
    creating: false,
    sending: false,
    busy: false,
    error: null,
    selectGroup: vi.fn(),
    refresh: vi.fn(),
    createGroupRoom: vi.fn(),
    sendMessage: vi.fn(),
    stopRoom: vi.fn(),
    retryTask: vi.fn(),
    discardTask: vi.fn(),
    approveTask: vi.fn(),
    renameRoom: vi.fn(),
    updateContext: vi.fn(),
    disbandRoom: vi.fn(),
  } as unknown as BotGroupsController;
}
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('conversation switch stability', () => {
  it('restores a Workbench reading position in the layout phase after remount', () => {
    let observed = -1;
    function Thread() {
      const { restoreSessionScroll, scrollRef, handleScroll } = useMainScrollController({
        sessionId: 'stability-remount',
        hasMessages: true,
        bottomInset: 0,
      });
      useLayoutEffect(() => {
        restoreSessionScroll();
        observed = scrollRef.current!.scrollTop;
      }, [restoreSessionScroll, scrollRef]);
      return (
        <div
          ref={(node) => {
            scrollRef.current = node;
            if (node)
              Object.defineProperties(node, {
                scrollHeight: { value: 4000 },
                clientHeight: { value: 600 },
              });
          }}
          onScroll={handleScroll}
        />
      );
    }
    const view = render(<Thread />);
    const node = view.container.firstChild as HTMLElement;
    fireEvent.scroll(node, { target: { scrollTop: 1234 } });
    view.unmount();
    render(<Thread />);
    expect(observed).toBe(1234);
  });

  it('holds transition suppression through the switch paint', () => {
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      frames.push(cb);
      return frames.length;
    });
    vi.stubGlobal('cancelAnimationFrame', vi.fn());
    function Drawer({ id }: { id: string }) {
      return <div data-switching={useSwitchFrame(id)} />;
    }
    const view = render(<Drawer id="alpha" />);
    view.rerender(<Drawer id="beta" />);
    expect((view.container.firstChild as HTMLElement).getAttribute('data-switching')).toBe('true');
    act(() => frames.shift()!(0));
    expect((view.container.firstChild as HTMLElement).getAttribute('data-switching')).toBe('true');
    act(() => frames.shift()!(0));
    expect((view.container.firstChild as HTMLElement).getAttribute('data-switching')).toBe('false');
  });

  it('restores each group position instantly without smooth scrolling on load', () => {
    const scroll = vi.fn();
    Object.defineProperty(Element.prototype, 'scrollIntoView', {
      configurable: true,
      value: scroll,
    });
    const view = render(
      <BotGroupConversationPane language="en" controller={groupController('stability-a')} />
    );
    let log = view.getByRole('log');
    const measureScrollableLog = (node: HTMLElement) =>
      Object.defineProperties(node, {
        scrollHeight: { value: 3000 },
        clientHeight: { value: 500 },
      });
    measureScrollableLog(log);
    fireEvent.scroll(log, { target: { scrollTop: 120 } });
    view.rerender(
      <BotGroupConversationPane language="en" controller={groupController('stability-b')} />
    );
    log = view.getByRole('log');
    measureScrollableLog(log);
    fireEvent.scroll(log, { target: { scrollTop: 240 } });
    view.rerender(
      <BotGroupConversationPane language="en" controller={groupController('stability-a')} />
    );
    expect(view.getByRole('log').scrollTop).toBe(120);
    view.rerender(
      <BotGroupConversationPane language="en" controller={groupController('stability-b')} />
    );
    expect(view.getByRole('log').scrollTop).toBe(240);
    expect(scroll).not.toHaveBeenCalled();
  });

  it('restores the latest bottom after a previously bottom-aligned room grows in the background', () => {
    let height = 1000;
    vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockImplementation(() => height);
    vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(200);
    const view = render(
      <BotGroupConversationPane language="en" controller={groupController('growing-background')} />
    );
    fireEvent.scroll(view.getByRole('log'), { target: { scrollTop: 800 } });
    view.rerender(
      <BotGroupConversationPane language="en" controller={groupController('another-room')} />
    );
    height = 2600;
    view.rerender(
      <BotGroupConversationPane language="en" controller={groupController('growing-background')} />
    );
    expect(view.getByRole('log').scrollTop).toBe(2600);
  });
});
