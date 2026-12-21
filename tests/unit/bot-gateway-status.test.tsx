import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BotListSidebar } from '../../src/modules/bot-shell/components/BotListSidebar';
import { BotOrb } from '../../src/modules/bot-shell/components/BotOrb';
import type { BotGroupsController } from '../../src/modules/bot-shell/hooks/useBotGroups';
import type { BotCardView } from '../../src/modules/bot-shell/model/types';

type Status = { state: string; version: string; commit: string };
const snapshot = (state: string): Status => ({ state, version: 'fixture', commit: 'fixture' });
const card: BotCardView = {
  id: 'alpha',
  profile: 'alpha',
  displayName: 'Alpha',
  subtitle: 'Assistant',
  updatedAt: null,
  running: false,
  motionState: 'idle',
  linkedSessionCount: 0,
  linkedRoutineCount: 0,
  kind: 'direct',
};

function sidebar(collapsed = false) {
  return (
    <BotListSidebar
      language="en"
      cards={[card]}
      selectedProfile="alpha"
      search=""
      onSearch={vi.fn()}
      onSelect={vi.fn()}
      onCreate={vi.fn(async () => true)}
      canCreate
      creating={false}
      loading={false}
      onSwitchToWorkbench={vi.fn()}
      collapsed={collapsed}
    />
  );
}

function bridge(getStatus: () => Promise<Status>) {
  const listeners = new Set<(status: Status) => void>();
  Object.defineProperty(window, 'electronAPI', {
    configurable: true,
    value: {
      oriaCore: {
        getStatus,
        onStatus: (listener: (status: Status) => void) => {
          listeners.add(listener);
          return () => {
            listeners.delete(listener);
          };
        },
      },
    },
  });
  return {
    listeners,
    emit: (state: string) => act(() => listeners.forEach((listener) => listener(snapshot(state)))),
  };
}

const bot = () => screen.getByRole('button', { name: 'Select Bot Alpha' });
const presence = (label: string) => within(bot()).getByRole('status', { name: label });

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('Bot gateway availability', () => {
  it('keeps idle presence quiet with an omitted or ready gateway status', () => {
    const { rerender } = render(<BotOrb slug="alpha" language="en" />);
    expect(screen.queryByRole('status')).toBeNull();
    rerender(<BotOrb slug="alpha" language="en" gatewayStatus="ready" />);
    expect(screen.queryByRole('status')).toBeNull();
  });

  it.each([
    ['stopped', 'Offline'],
    ['crashed', 'Offline'],
    ['starting', 'Unavailable'],
    ['restarting', 'Unavailable'],
    ['stopping', 'Unavailable'],
    ['invalid', 'Unavailable'],
    ['unknown', 'Unavailable'],
  ])('does not advertise an idle Bot as online when the gateway is %s', (gatewayStatus, label) => {
    const { container } = render(
      <BotOrb slug="alpha" language="en" gatewayStatus={gatewayStatus} />
    );
    const status = screen.getByRole('status', { name: label });
    expect(status.title).toContain(label);
    expect(status.style.background).toBe('var(--oria-text-muted-bot)');
    expect(status.style.boxShadow).toBe('none');
    expect(container.querySelector<HTMLElement>('.bot-orb')?.style.filter).toBe('grayscale(1)');
  });

  it('gives unavailable gateway status priority over stale running activity', () => {
    const { container } = render(
      <BotOrb slug="alpha" language="zh" running motionState="executing" gatewayStatus="stopped" />
    );
    expect(screen.getByRole('status', { name: '离线' })).toBeTruthy();
    expect(container.querySelector('.bot-orb')?.getAttribute('data-motion-state')).toBe(
      'executing'
    );
  });

  it('updates the card and collapsed bio from gateway events and unsubscribes', async () => {
    const runtime = bridge(async () => snapshot('ready'));
    const { rerender, unmount } = render(sidebar());
    await waitFor(() =>
      expect(bot().querySelector('[data-gateway-state]')?.getAttribute('data-gateway-state')).toBe(
        'ready'
      )
    );
    // Calm UI: idle online cards stay quiet until unread, running, or awaiting approval.
    expect(bot().querySelector('.bot-card-online')).toBeNull();
    runtime.emit('stopped');
    expect(presence('Offline')).toBeTruthy();
    expect(bot().querySelector('.bot-card-online')).toBeNull();
    rerender(sidebar(true));
    fireEvent.focus(bot());
    expect(within(screen.getByRole('tooltip')).getByText('Offline')).toBeTruthy();
    runtime.emit('ready');
    expect(bot().querySelector('[data-gateway-state]')?.getAttribute('data-gateway-state')).toBe(
      'ready'
    );
    expect(bot().querySelector('.bot-orb-presence')).toBeNull();
    expect(screen.getByRole('tooltip').querySelector('.bot-bio-status')).toBeNull();
    unmount();
    expect(runtime.listeners.size).toBe(0);
  });

  it.each(['resolve', 'reject'] as const)(
    'keeps a newer status event over a pending initial read that will %s',
    async (outcome) => {
      let resolve!: (status: Status) => void;
      let reject!: (error: Error) => void;
      const pending = new Promise<Status>((yes, no) => {
        resolve = yes;
        reject = no;
      });
      const runtime = bridge(() => pending);
      render(sidebar());
      expect(presence('Unavailable')).toBeTruthy();
      expect(bot().querySelector('.bot-card-online')).toBeNull();
      runtime.emit('ready');
      await act(async () => {
        if (outcome === 'resolve') resolve(snapshot('stopped'));
        else reject(new Error('Status read failed'));
        await pending.catch(() => undefined);
      });
      expect(bot().querySelector('[data-gateway-state]')?.getAttribute('data-gateway-state')).toBe(
        'ready'
      );
    }
  );

  it('shows a failed status read as unavailable and recovers on a ready event', async () => {
    const runtime = bridge(async () => {
      throw new Error('Bridge unavailable');
    });
    render(sidebar());
    await act(async () => {});
    expect(presence('Unavailable')).toBeTruthy();
    expect(bot().querySelector('.bot-card-online')).toBeNull();
    runtime.emit('ready');
    expect(bot().querySelector('[data-gateway-state]')?.getAttribute('data-gateway-state')).toBe(
      'ready'
    );
  });

  it('applies availability to the member Bots shown in a room avatar', async () => {
    let resolveStatus!: (status: Status) => void;
    bridge(
      () =>
        new Promise<Status>((resolve) => {
          resolveStatus = resolve;
        })
    );
    const groupsController = {
      available: true,
      groups: [
        {
          room_id: 'room',
          name: 'Research',
          authority_gateway_id: 'desktop',
          authority_epoch: 1,
          revision: 1,
          created_at: 1,
          updated_at: 1,
          members: [
            { member_id: 'alpha', profile: 'alpha', display_name: 'Alpha', handle: 'alpha' },
          ],
        },
      ],
      activeGroupId: null,
    } as unknown as BotGroupsController;
    render(
      <BotListSidebar
        language="en"
        cards={[]}
        selectedProfile={undefined}
        search=""
        onSearch={vi.fn()}
        onSelect={vi.fn()}
        onCreate={vi.fn(async () => true)}
        canCreate
        creating={false}
        loading={false}
        onSwitchToWorkbench={vi.fn()}
        groupsController={groupsController}
      />
    );
    const room = screen.getByRole('button', { name: 'Select Group Research' });
    // Both the pending and stopped states are gray; wait for the status read itself.
    expect(room.title).toBe('Unavailable');
    await act(async () => resolveStatus(snapshot('stopped')));
    expect(room.title).toBe('Offline');
    expect(room.querySelector<HTMLElement>('.bot-orb')?.style.filter).toBe('grayscale(1)');
  });

  it('does not overwrite a status supplied synchronously by subscription', async () => {
    Object.defineProperty(window, 'electronAPI', {
      configurable: true,
      value: {
        oriaCore: {
          getStatus: async () => snapshot('stopped'),
          onStatus: (listener: (status: Status) => void) => {
            listener(snapshot('ready'));
            return () => undefined;
          },
        },
      },
    });
    render(sidebar());
    await act(async () => {});
    expect(bot().querySelector('[data-gateway-state]')?.getAttribute('data-gateway-state')).toBe(
      'ready'
    );
  });

  it('does not treat an unrecognized status as ready', async () => {
    bridge(async () => snapshot('future-status'));
    render(sidebar());
    await act(async () => {});
    expect(presence('Unavailable')).toBeTruthy();
  });

  it('refreshes status when the bridge cannot deliver events and clears its poll on unmount', async () => {
    vi.useFakeTimers();
    let state = 'stopped';
    let reads = 0;
    Object.defineProperty(window, 'electronAPI', {
      configurable: true,
      value: {
        oriaCore: {
          getStatus: async () => {
            reads += 1;
            return snapshot(state);
          },
        },
      },
    });
    const { unmount } = render(sidebar());
    await act(async () => {});
    expect(presence('Offline')).toBeTruthy();
    state = 'ready';
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15_000);
    });
    expect(bot().querySelector('[data-gateway-state]')?.getAttribute('data-gateway-state')).toBe(
      'ready'
    );
    unmount();
    const readsAtUnmount = reads;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15_000);
    });
    expect(reads).toBe(readsAtUnmount);
  });

  it('resumes polling after a stalled status read and ignores its late response', async () => {
    vi.useFakeTimers();
    const stale = Promise.withResolvers<Status>();
    const getStatus = vi.fn(async () => snapshot('ready')).mockReturnValueOnce(stale.promise);
    const { listeners } = bridge(getStatus);
    const { unmount } = render(sidebar());
    await act(() => vi.advanceTimersByTimeAsync(15_000));
    expect(getStatus).toHaveBeenCalledTimes(2);
    await act(async () => stale.resolve(snapshot('stopped')));
    expect(bot().querySelector('[data-gateway-state]')?.getAttribute('data-gateway-state')).toBe(
      'ready'
    );
    unmount();
    expect(listeners.size).toBe(0);
    // Unmount can queue a jsdom style refresh for the next rendering frame.
    // Neither the 6 s bridge deadline nor the 15 s poll can expire in one frame.
    await vi.advanceTimersByTimeAsync(Math.ceil(1000 / 60));
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(getStatus).toHaveBeenCalledTimes(2);
  });

  it('still reads status when event subscription throws and tolerates a throwing cleanup', async () => {
    Object.defineProperty(window, 'electronAPI', {
      configurable: true,
      value: {
        oriaCore: {
          getStatus: async () => snapshot('stopped'),
          onStatus: () => {
            throw new Error('Subscription unavailable');
          },
        },
      },
    });
    const first = render(sidebar());
    await waitFor(() => expect(presence('Offline')).toBeTruthy());
    first.unmount();
    Object.assign(window.electronAPI.oriaCore, {
      onStatus: () => () => {
        throw new Error('Cleanup unavailable');
      },
    });
    const second = render(sidebar());
    await waitFor(() => expect(presence('Offline')).toBeTruthy());
    expect(() => second.unmount()).not.toThrow();
  });
});
