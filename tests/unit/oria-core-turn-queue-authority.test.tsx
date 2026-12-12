import { renderToStaticMarkup } from 'react-dom/server';
import { act, create, type RenderedTree } from '../helpers/render-tree';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { TurnQueuePanel } from '../../src/modules/oria-shell/components/TurnQueuePanel';
import {
  acceptedOriaCoreTurnControl,
  OriaCoreTurnQueueAuthority,
  matchOriaCoreTurnQueueEventTarget,
  projectOriaCoreTurnQueueNavigationTargets,
  selectOriaCoreTurnQueueTargets,
  useOriaCoreTurnQueue,
  type OriaCoreTurnQueueAuthorityPorts,
  type OriaCoreTurnQueueTarget,
} from '../../src/modules/oria-shell/hooks/useOriaCoreTurnQueue';
import { OriaCoreHostEventRelay } from '../../src/modules/oria-shell/hooks/useOriaCoreChat';
import type {
  OriaCoreTurnQueueResultView,
  OriaCoreTurnQueueSnapshotView,
} from '../../src/modules/oria-shell/model/types';

// The server-rendered queue must serialize DOM attributes like the real Reorder components.
vi.unmock('motion/react');

const launchTarget: OriaCoreTurnQueueTarget = { sessionId: 'shared-public-id', profile: null };
const workTarget: OriaCoreTurnQueueTarget = { sessionId: 'shared-public-id', profile: 'work' };

function snapshot(
  revision: number,
  overrides: Partial<OriaCoreTurnQueueSnapshotView> = {}
): OriaCoreTurnQueueSnapshotView {
  return {
    profile: null,
    storedSessionId: 'shared-public-id',
    state: 'active',
    revision,
    pauseReason: null,
    items: [],
    ...overrides,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (cause: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

function ports(
  overrides: Partial<OriaCoreTurnQueueAuthorityPorts> = {}
): OriaCoreTurnQueueAuthorityPorts {
  const unavailable = vi.fn().mockRejectedValue(new Error('not configured'));
  return {
    listTurnQueue: vi.fn().mockResolvedValue({ ok: true, value: snapshot(0) }),
    enqueueTurn: unavailable,
    editQueuedTurn: unavailable,
    moveQueuedTurn: unavailable,
    removeQueuedTurn: unavailable,
    sendQueuedTurnNow: unavailable,
    resumeTurnQueue: unavailable,
    createIdempotencyKey: () => 'queue-key-1',
    reportError: vi.fn(),
    ...overrides,
  };
}

describe('OriaCoreTurnQueueAuthority', () => {
  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  });

  it('commits an accepted enqueue snapshot and returns true so the caller clears its draft', async () => {
    const accepted = snapshot(4, {
      items: [
        {
          queueItemId: 'queue-1',
          position: 0,
          text: 'Run the focused tests',
          status: 'queued',
          dispatchToken: null,
          turnId: null,
          createdAt: 1,
          updatedAt: 1,
        },
      ],
    });
    const authorityPorts = ports({
      listTurnQueue: vi.fn().mockResolvedValue({ ok: true, value: snapshot(3) }),
      enqueueTurn: vi.fn().mockResolvedValue({ ok: true, value: accepted }),
    });
    const authority = new OriaCoreTurnQueueAuthority(authorityPorts);
    await authority.refresh(launchTarget);
    let draft = 'Run the focused tests';

    if (await authority.enqueue(launchTarget, draft)) draft = '';

    expect(draft).toBe('');
    expect(authorityPorts.enqueueTurn).toHaveBeenCalledWith({
      sessionId: launchTarget.sessionId,
      expectedRevision: 3,
      text: 'Run the focused tests',
      idempotencyKey: 'queue-key-1',
    });
    expect(authority.getSnapshot(launchTarget)).toEqual(accepted);
  });

  it('returns false for a rejected enqueue and preserves the caller draft and prior snapshot', async () => {
    const prior = snapshot(7);
    const authorityPorts = ports({
      listTurnQueue: vi.fn().mockResolvedValue({ ok: true, value: prior }),
      enqueueTurn: vi.fn().mockRejectedValue(new Error('Gateway unavailable')),
    });
    const authority = new OriaCoreTurnQueueAuthority(authorityPorts);
    await authority.refresh(launchTarget);
    let draft = 'Keep this exact draft';

    if (await authority.enqueue(launchTarget, draft)) draft = '';

    expect(draft).toBe('Keep this exact draft');
    expect(authority.getSnapshot(launchTarget)).toEqual(prior);
    expect(authorityPorts.reportError).toHaveBeenLastCalledWith('Gateway unavailable');
  });

  it('does not let an older refresh response replace the newer authoritative snapshot', async () => {
    const older =
      deferred<
        ReturnType<OriaCoreTurnQueueAuthorityPorts['listTurnQueue']> extends Promise<infer T>
          ? T
          : never
      >();
    const newer =
      deferred<
        ReturnType<OriaCoreTurnQueueAuthorityPorts['listTurnQueue']> extends Promise<infer T>
          ? T
          : never
      >();
    const authority = new OriaCoreTurnQueueAuthority(
      ports({
        listTurnQueue: vi
          .fn()
          .mockReturnValueOnce(older.promise)
          .mockReturnValueOnce(newer.promise),
      })
    );

    const oldRefresh = authority.refresh(launchTarget);
    const newRefresh = authority.refresh(launchTarget);
    newer.resolve({ ok: true, value: snapshot(2) });
    await newRefresh;
    older.resolve({ ok: true, value: snapshot(1) });
    await oldRefresh;

    expect(authority.getSnapshot(launchTarget)).toEqual(snapshot(2));
  });

  it('does not report a refresh rejection after the target generation is invalidated', async () => {
    const pending = deferred<OriaCoreTurnQueueResultView>();
    const authorityPorts = ports({ listTurnQueue: vi.fn(() => pending.promise) });
    const authority = new OriaCoreTurnQueueAuthority(authorityPorts);
    const refresh = authority.refresh(launchTarget);

    authority.invalidate(launchTarget);
    pending.reject(new Error('closed owner refresh failed'));

    await expect(refresh).resolves.toBe(false);
    expect(authorityPorts.reportError).not.toHaveBeenCalled();
  });

  it('commits a higher-revision mutation success after a newer refresh generation', async () => {
    const enqueueResult = deferred<OriaCoreTurnQueueResultView>();
    const accepted = snapshot(2, {
      items: [
        {
          queueItemId: 'queue-1',
          position: 0,
          text: 'Preserve the mutation authority',
          status: 'queued',
          dispatchToken: null,
          turnId: null,
          createdAt: 1,
          updatedAt: 1,
        },
      ],
    });
    const authority = new OriaCoreTurnQueueAuthority(
      ports({
        listTurnQueue: vi.fn().mockResolvedValue({ ok: true, value: snapshot(1) }),
        enqueueTurn: vi.fn().mockReturnValue(enqueueResult.promise),
      })
    );
    authority.adoptSnapshot(launchTarget, snapshot(0));

    const enqueue = authority.enqueue(launchTarget, 'Preserve the mutation authority');
    await authority.refresh(launchTarget);
    enqueueResult.resolve({ ok: true, value: accepted });

    await expect(enqueue).resolves.toBe(true);
    expect(authority.getSnapshot(launchTarget)).toEqual(accepted);
  });

  it('commits and reports a higher-revision mutation conflict after a newer refresh generation', async () => {
    const enqueueResult = deferred<OriaCoreTurnQueueResultView>();
    const conflict = snapshot(2, {
      state: 'paused-by-error',
      pauseReason: 'revision-conflict',
    });
    const authorityPorts = ports({
      listTurnQueue: vi.fn().mockResolvedValue({ ok: true, value: snapshot(1) }),
      enqueueTurn: vi.fn().mockReturnValue(enqueueResult.promise),
    });
    const authority = new OriaCoreTurnQueueAuthority(authorityPorts);
    authority.adoptSnapshot(launchTarget, snapshot(0));

    const enqueue = authority.enqueue(launchTarget, 'Keep the conflict feedback');
    await authority.refresh(launchTarget);
    enqueueResult.resolve({
      ok: false,
      error: {
        kind: 'turn_queue_revision_conflict',
        message: 'Queue changed in another window.',
        queue: conflict,
      },
    });

    await expect(enqueue).resolves.toBe(false);
    expect(authority.getSnapshot(launchTarget)).toEqual(conflict);
    expect(authorityPorts.reportError).toHaveBeenLastCalledWith('Queue changed in another window.');
  });

  it('adopts the server conflict snapshot and reports the plain bridge error message', async () => {
    const latest = snapshot(9, { state: 'paused-by-stop', pauseReason: 'user-stopped' });
    const authorityPorts = ports({
      listTurnQueue: vi.fn().mockResolvedValue({ ok: true, value: snapshot(8) }),
      enqueueTurn: vi.fn().mockResolvedValue({
        ok: false,
        error: {
          kind: 'turn_queue_revision_conflict',
          message: 'Queue changed in another window.',
          queue: latest,
        },
      }),
    });
    const authority = new OriaCoreTurnQueueAuthority(authorityPorts);
    await authority.refresh(launchTarget);

    await expect(authority.enqueue(launchTarget, 'Do not lose this')).resolves.toBe(false);

    expect(authority.getSnapshot(launchTarget)).toEqual(latest);
    expect(authorityPorts.reportError).toHaveBeenLastCalledWith('Queue changed in another window.');
  });

  it('keeps the same public ID isolated across launch and named profile scopes', async () => {
    const launch = deferred<{ ok: true; value: OriaCoreTurnQueueSnapshotView }>();
    const work = deferred<{ ok: true; value: OriaCoreTurnQueueSnapshotView }>();
    const authority = new OriaCoreTurnQueueAuthority(
      ports({
        listTurnQueue: vi
          .fn()
          .mockReturnValueOnce(launch.promise)
          .mockReturnValueOnce(work.promise),
      })
    );

    const launchRefresh = authority.refresh(launchTarget);
    const workRefresh = authority.refresh(workTarget);
    work.resolve({
      ok: true,
      value: snapshot(12, { profile: 'work', storedSessionId: 'stored-work' }),
    });
    await workRefresh;
    launch.resolve({
      ok: true,
      value: snapshot(5, { profile: null, storedSessionId: 'stored-launch' }),
    });
    await launchRefresh;

    expect(authority.getSnapshot(launchTarget)).toEqual(
      snapshot(5, { profile: null, storedSessionId: 'stored-launch' })
    );
    expect(authority.getSnapshot(workTarget)).toEqual(
      snapshot(12, { profile: 'work', storedSessionId: 'stored-work' })
    );
    expect(authority.getSnapshots()).toHaveLength(2);
    expect(authority.getSnapshots()).toEqual(
      expect.arrayContaining([
        {
          target: launchTarget,
          snapshot: snapshot(5, { profile: null, storedSessionId: 'stored-launch' }),
        },
        {
          target: workTarget,
          snapshot: snapshot(12, { profile: 'work', storedSessionId: 'stored-work' }),
        },
      ])
    );
  });

  it('refreshes only a host queue event matching the public session and profile', async () => {
    const listTurnQueue = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, value: snapshot(1) })
      .mockResolvedValueOnce({ ok: true, value: snapshot(2) });
    const authority = new OriaCoreTurnQueueAuthority(ports({ listTurnQueue }));
    await authority.refresh(launchTarget);

    await authority.reportEvent(launchTarget, {
      ownerId: 7,
      receivedAt: 1,
      type: 'session.queue.updated',
      session_id: launchTarget.sessionId,
      payload: snapshot(2),
    });
    await authority.reportEvent(launchTarget, {
      ownerId: 7,
      receivedAt: 2,
      type: 'session.queue.updated',
      session_id: launchTarget.sessionId,
      payload: snapshot(3, { profile: 'work', storedSessionId: 'stored-work' }),
    });

    expect(listTurnQueue).toHaveBeenCalledTimes(2);
    expect(authority.getSnapshot(launchTarget)).toEqual(snapshot(2));
  });

  it('treats the Gateway canonical default profile as the launch UI scope', async () => {
    const canonical = snapshot(3, { profile: 'default', storedSessionId: 'stored-default' });
    const listTurnQueue = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, value: snapshot(2) })
      .mockResolvedValueOnce({ ok: true, value: canonical });
    const authority = new OriaCoreTurnQueueAuthority(ports({ listTurnQueue }));
    await authority.refresh(launchTarget);

    await authority.reportEvent(launchTarget, {
      ownerId: 7,
      receivedAt: 1,
      type: 'session.queue.updated',
      session_id: launchTarget.sessionId,
      payload: canonical,
    });

    expect(listTurnQueue).toHaveBeenCalledTimes(2);
    expect(authority.getSnapshot(launchTarget)).toEqual(canonical);
  });

  it('never lets an older host event temporarily regress a newer revision', async () => {
    const refreshed = deferred<{ ok: true; value: OriaCoreTurnQueueSnapshotView }>();
    const listTurnQueue = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, value: snapshot(5) })
      .mockReturnValueOnce(refreshed.promise);
    const authority = new OriaCoreTurnQueueAuthority(ports({ listTurnQueue }));
    await authority.refresh(launchTarget);

    const eventRefresh = authority.reportEvent(launchTarget, {
      ownerId: 7,
      receivedAt: 1,
      type: 'session.queue.updated',
      session_id: launchTarget.sessionId,
      payload: snapshot(4),
    });

    expect(authority.getSnapshot(launchTarget)).toEqual(snapshot(5));
    refreshed.resolve({ ok: true, value: snapshot(6) });
    await eventRefresh;
    expect(authority.getSnapshot(launchTarget)).toEqual(snapshot(6));
  });

  it('keeps CAS movement in server order until the authoritative response returns', async () => {
    const first = {
      queueItemId: 'queue-1',
      position: 0,
      text: 'First',
      status: 'queued' as const,
      dispatchToken: null,
      turnId: null,
      createdAt: 1,
      updatedAt: 1,
    };
    const second = { ...first, queueItemId: 'queue-2', position: 1, text: 'Second' };
    const moved = deferred<{ ok: true; value: OriaCoreTurnQueueSnapshotView }>();
    const authority = new OriaCoreTurnQueueAuthority(
      ports({
        listTurnQueue: vi
          .fn()
          .mockResolvedValue({ ok: true, value: snapshot(10, { items: [first, second] }) }),
        moveQueuedTurn: vi.fn().mockReturnValue(moved.promise),
      })
    );
    await authority.refresh(launchTarget);

    const movement = authority.move(launchTarget, second.queueItemId, 'up');
    expect(authority.getSnapshot(launchTarget)?.items.map((item) => item.queueItemId)).toEqual([
      first.queueItemId,
      second.queueItemId,
    ]);
    moved.resolve({
      ok: true,
      value: snapshot(11, {
        items: [
          { ...second, position: 0 },
          { ...first, position: 1 },
        ],
      }),
    });
    await movement;

    expect(authority.getSnapshot(launchTarget)?.items.map((item) => item.queueItemId)).toEqual([
      second.queueItemId,
      first.queueItemId,
    ]);
  });
});

describe('Hermes queue shell integration', () => {
  it('relays each host event through the existing Hermes subscription and can unsubscribe', () => {
    const relay = new OriaCoreHostEventRelay();
    const listener = vi.fn();
    const event = {
      ownerId: 7,
      receivedAt: 1,
      type: 'session.queue.updated',
      session_id: launchTarget.sessionId,
      payload: snapshot(2),
    };
    const unsubscribe = relay.subscribe(listener);

    relay.publish(event);
    unsubscribe();
    relay.publish({ ...event, receivedAt: 2 });

    expect(listener).toHaveBeenCalledOnce();
    expect(listener).toHaveBeenCalledWith(event);
  });

  it('adopts an accepted Stop receipt queue immediately and rejects truthfully', () => {
    const paused = snapshot(9, {
      state: 'paused-by-stop',
      pauseReason: 'user-stopped',
    });
    const reportError = vi.fn();
    const authority = new OriaCoreTurnQueueAuthority(ports());

    expect(authority.adoptSnapshot(launchTarget, paused)).toBe(true);
    expect(authority.getSnapshot(launchTarget)).toEqual(paused);
    expect(
      authority.adoptSnapshot(
        launchTarget,
        snapshot(10, { profile: 'work', storedSessionId: 'stored-work' })
      )
    ).toBe(false);
    expect(authority.getSnapshot(launchTarget)).toEqual(paused);
    expect(
      acceptedOriaCoreTurnControl(
        { accepted: false, status: 'rejected', reason: 'Turn is already idle.' },
        reportError
      )
    ).toBe(false);
    expect(reportError).toHaveBeenCalledWith('Turn is already idle.');
  });

  it('matches background queue events to the exact listed profile-qualified target', () => {
    expect(
      matchOriaCoreTurnQueueEventTarget([launchTarget, workTarget], {
        ownerId: 7,
        receivedAt: 1,
        type: 'session.queue.updated',
        session_id: workTarget.sessionId,
        payload: snapshot(4, { profile: 'work', storedSessionId: 'stored-work' }),
      })
    ).toEqual(workTarget);
    expect(
      matchOriaCoreTurnQueueEventTarget([launchTarget], {
        ownerId: 7,
        receivedAt: 2,
        type: 'session.queue.updated',
        session_id: launchTarget.sessionId,
        payload: snapshot(5, { profile: 'default', storedSessionId: 'stored-default' }),
      })
    ).toEqual(launchTarget);
  });

  it('excludes only an unhydrated active transient while retaining durable background targets', () => {
    const transient = { sessionId: 'created-public', profile: 'work' };
    const durableBackground = { sessionId: 'durable-background', profile: 'work' };

    expect(
      selectOriaCoreTurnQueueTargets(transient.sessionId, launchTarget, transient.sessionId, [
        launchTarget,
        transient,
        durableBackground,
      ])
    ).toEqual({
      activeTarget: null,
      navigationTargets: [launchTarget, durableBackground],
    });
    expect(
      selectOriaCoreTurnQueueTargets(transient.sessionId, transient, transient.sessionId, [
        launchTarget,
        transient,
        durableBackground,
      ])
    ).toEqual({
      activeTarget: transient,
      navigationTargets: [launchTarget, transient, durableBackground],
    });
    expect(
      selectOriaCoreTurnQueueTargets(null, null, transient.sessionId, [
        launchTarget,
        transient,
        durableBackground,
      ])
    ).toEqual({
      activeTarget: null,
      navigationTargets: [launchTarget, durableBackground],
    });
  });

  it('hydrates every listed navigation target into the shared queue snapshot cache', async () => {
    const active = { sessionId: 'launch-public', profile: null };
    const background = {
      sessionId: 'oria-core-profile:work:work-public',
      profile: 'work',
    };
    const listTurnQueue = vi.fn(async (sessionId: string) => ({
      ok: true as const,
      value:
        sessionId === active.sessionId
          ? snapshot(2, { storedSessionId: 'stored-launch' })
          : snapshot(7, { profile: 'work', storedSessionId: 'stored-work' }),
    }));
    const unavailable = vi.fn().mockRejectedValue(new Error('not used'));
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('window', {
      electronAPI: {
        oriaCore: {
          listTurnQueue,
          enqueueTurn: unavailable,
          editQueuedTurn: unavailable,
          moveQueuedTurn: unavailable,
          removeQueuedTurn: unavailable,
          sendQueuedTurnNow: unavailable,
          resumeTurnQueue: unavailable,
        },
      },
    });
    let latest!: ReturnType<typeof useOriaCoreTurnQueue>;
    function Probe() {
      latest = useOriaCoreTurnQueue(active.sessionId, active.profile, vi.fn(), [
        active,
        background,
      ]);
      return null;
    }
    let renderer!: RenderedTree;

    await act(async () => {
      renderer = create(<Probe />);
    });

    expect(listTurnQueue).toHaveBeenCalledTimes(2);
    expect(new Set(listTurnQueue.mock.calls.map(([sessionId]) => sessionId))).toEqual(
      new Set([active.sessionId, background.sessionId])
    );
    expect(latest.snapshots).toEqual(
      expect.arrayContaining([
        { target: active, snapshot: snapshot(2, { storedSessionId: 'stored-launch' }) },
        {
          target: background,
          snapshot: snapshot(7, { profile: 'work', storedSessionId: 'stored-work' }),
        },
      ])
    );
    await act(async () => renderer.unmount());
    vi.unstubAllGlobals();
  });

  it('drops a late refresh rejection after its background target leaves navigation', async () => {
    const active = { sessionId: 'launch-public', profile: null };
    const background = {
      sessionId: 'oria-core-profile:work:closed-public',
      profile: 'work',
    };
    const backgroundRefresh = deferred<OriaCoreTurnQueueResultView>();
    const reportError = vi.fn();
    const listTurnQueue = vi.fn((sessionId: string) => {
      if (sessionId === background.sessionId) return backgroundRefresh.promise;
      return Promise.resolve({
        ok: true as const,
        value: snapshot(2, { storedSessionId: 'stored-launch' }),
      });
    });
    const unavailable = vi.fn().mockRejectedValue(new Error('not used'));
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('window', {
      electronAPI: {
        oriaCore: {
          listTurnQueue,
          enqueueTurn: unavailable,
          editQueuedTurn: unavailable,
          moveQueuedTurn: unavailable,
          removeQueuedTurn: unavailable,
          sendQueuedTurnNow: unavailable,
          resumeTurnQueue: unavailable,
        },
      },
    });
    let latest!: ReturnType<typeof useOriaCoreTurnQueue>;
    function Probe({
      navigationTargets,
    }: {
      navigationTargets: readonly OriaCoreTurnQueueTarget[];
    }) {
      latest = useOriaCoreTurnQueue(
        active.sessionId,
        active.profile,
        reportError,
        navigationTargets
      );
      return null;
    }
    let renderer!: RenderedTree;

    await act(async () => {
      renderer = create(<Probe navigationTargets={[active, background]} />);
    });
    await act(async () => {
      renderer.update(<Probe navigationTargets={[active]} />);
    });
    await act(async () => {
      backgroundRefresh.reject(new Error('closed owner refresh failed'));
      await backgroundRefresh.promise.catch(() => undefined);
    });

    expect(reportError).not.toHaveBeenCalledWith('closed owner refresh failed');

    listTurnQueue.mockRejectedValueOnce(new Error('current owner refresh failed'));
    await act(async () => {
      await latest.refresh();
    });
    expect(reportError).toHaveBeenLastCalledWith('current owner refresh failed');

    await act(async () => renderer.unmount());
    vi.unstubAllGlobals();
  });
});

describe('TurnQueuePanel', () => {
  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  });

  const queued = snapshot(3, {
    items: [
      {
        queueItemId: 'queue-1',
        position: 0,
        text: 'Run verification',
        status: 'queued',
        dispatchToken: null,
        turnId: null,
        createdAt: 1,
        updatedAt: 1,
      },
      {
        queueItemId: 'queue-2',
        position: 1,
        text: 'Write the report',
        status: 'queued',
        dispatchToken: null,
        turnId: null,
        createdAt: 2,
        updatedAt: 2,
      },
    ],
  });
  const callbacks = {
    onEditQueuedTurn: vi.fn(async () => true),
    onMoveQueuedTurn: vi.fn(async () => true),
    onRemoveQueuedTurn: vi.fn(async () => true),
    onSendQueuedTurnNow: vi.fn(async () => true),
    onResumeQueue: vi.fn(async () => true),
  };
  const dispatching = {
    ...queued.items[0],
    queueItemId: 'dispatching',
    status: 'dispatching' as const,
    dispatchToken: 'dispatch-1',
  };

  it('exposes every queued mutation with an accessible region and idle-only send-now', () => {
    const html = renderToStaticMarkup(
      <TurnQueuePanel
        snapshot={queued}
        pendingAction={null}
        language="en"
        isTurnRunning={false}
        {...callbacks}
      />
    );

    expect(html).toContain('role="region"');
    expect(html).toContain('aria-label="Oria Core queued turns"');
    expect(html).toContain('Queued turns · 2');
    expect(html.match(/role="listitem"/g)).toHaveLength(2);
    expect(html).toContain('aria-label="Edit message"');
    expect(html).toContain('aria-label="Move queued turn up"');
    expect(html).toContain('aria-label="Move queued turn down"');
    expect(html).toContain('aria-label="Delete queued message"');
    expect(html).toContain('aria-label="Send queued turn now"');
  });

  it('disables every mutation for a dispatching row and announces its live state', async () => {
    let renderer!: RenderedTree;
    await act(async () => {
      renderer = create(
        <TurnQueuePanel
          snapshot={snapshot(4, {
            items: [
              {
                ...queued.items[0],
                status: 'dispatching',
                dispatchToken: 'dispatch-1',
              },
            ],
          })}
          pendingAction={null}
          language="en"
          isTurnRunning={false}
          {...callbacks}
        />
      );
    });

    expect(renderer.root.findAllByType('button').every((button) => button.props.disabled)).toBe(
      true
    );
    expect(renderer.root.findByProps({ 'aria-live': 'polite' }).children.join('')).toContain(
      'Dispatching'
    );
  });

  it.each([
    {
      placement: 'before the queued rows',
      items: [dispatching, ...queued.items],
      queueItemId: 'queue-1',
      action: 'Move queued turn up',
    },
    {
      placement: 'after the queued rows',
      items: [...queued.items, dispatching],
      queueItemId: 'queue-2',
      action: 'Move queued turn down',
    },
  ])(
    'uses queued-only movement boundaries when a dispatching row appears $placement',
    async (example) => {
      let renderer!: RenderedTree;
      await act(async () => {
        renderer = create(
          <TurnQueuePanel
            snapshot={snapshot(4, { items: example.items })}
            pendingAction={null}
            language="en"
            isTurnRunning={false}
            {...callbacks}
          />
        );
      });

      const row = renderer.root.findByProps({
        'data-oria-core-turn-queue-item': example.queueItemId,
      });
      expect(row.findByProps({ 'aria-label': example.action }).props.disabled).toBe(true);
    }
  );

  it.each([
    {
      language: 'en' as const,
      state: 'paused-by-stop' as const,
      reason: 'user-stopped',
      copy: 'Queue paused because you interrupted',
      action: 'Resume',
    },
    {
      language: 'zh' as const,
      state: 'paused-by-error' as const,
      reason: 'Gateway unavailable',
      copy: '这条排队中的消息未能发送：Gateway unavailable',
      remedy: '重试、编辑或删除该消息以继续发送排队的消息',
      action: '继续',
    },
    {
      language: 'en' as const,
      state: 'paused-by-error' as const,
      reason: 'Gateway unavailable',
      copy: 'This queued message could not be sent: Gateway unavailable',
      remedy: 'Retry, edit, or delete it to continue the queue',
      action: 'Resume',
    },
  ])('shows a localized pause reason and resume action in $language', (example) => {
    const html = renderToStaticMarkup(
      <TurnQueuePanel
        snapshot={snapshot(8, {
          state: example.state,
          pauseReason: example.reason,
          items: queued.items,
        })}
        pendingAction={null}
        language={example.language}
        isTurnRunning={false}
        {...callbacks}
      />
    );

    expect(html).toContain(example.copy);
    if (example.remedy) expect(html).toContain(example.remedy);
    expect(html).toContain(`aria-label="${example.action}"`);
  });

  it('keeps an empty paused controller visible so it can be resumed', () => {
    const html = renderToStaticMarkup(
      <TurnQueuePanel
        snapshot={snapshot(8, {
          state: 'paused-by-stop',
          pauseReason: 'user-stopped',
        })}
        pendingAction={null}
        language="en"
        isTurnRunning={false}
        {...callbacks}
      />
    );

    expect(html).toContain('Queued turns · 0');
    expect(html).toContain('aria-label="Resume"');
  });

  it('keeps Continue enabled while a paused dispatching row stays immutable', async () => {
    let renderer!: RenderedTree;
    await act(async () => {
      renderer = create(
        <TurnQueuePanel
          snapshot={snapshot(8, {
            state: 'paused-by-error',
            pauseReason: 'uncertain-dispatch',
            items: [
              {
                ...queued.items[0],
                status: 'dispatching',
                dispatchToken: 'dispatch-1',
              },
            ],
          })}
          pendingAction={null}
          language="en"
          isTurnRunning={false}
          {...callbacks}
        />
      );
    });

    expect(renderer.root.findByProps({ 'aria-label': 'Resume' }).props.disabled).toBe(false);
    expect(
      renderer.root
        .findAllByType('button')
        .filter((button) => button.props['aria-label'] !== 'Resume')
        .every((button) => button.props.disabled)
    ).toBe(true);
  });

  it('submits inline edits through the authoritative callback', async () => {
    const onEditQueuedTurn = vi.fn(async () => true);
    let renderer!: RenderedTree;
    await act(async () => {
      renderer = create(
        <TurnQueuePanel
          snapshot={queued}
          pendingAction={null}
          language="en"
          isTurnRunning={false}
          {...callbacks}
          onEditQueuedTurn={onEditQueuedTurn}
        />
      );
    });
    await act(async () => {
      renderer.root.findAllByProps({ 'aria-label': 'Edit message' })[0].props.onClick();
    });
    const input = renderer.root.findByProps({ 'aria-label': 'Edit queued turn text' });
    await act(async () => {
      input.props.onChange({ target: { value: 'Run focused and affected verification' } });
    });
    await act(async () => {
      renderer.root.findByProps({ 'aria-label': 'Edit queued turn text' }).props.onKeyDown({
        key: 'Enter',
        preventDefault: vi.fn(),
      });
    });

    expect(onEditQueuedTurn).toHaveBeenCalledWith(
      'queue-1',
      'Run focused and affected verification'
    );
  });

  it('projects every authoritative session as a turn-queue navigation target', () => {
    expect(
      projectOriaCoreTurnQueueNavigationTargets([
        { sessionId: 'durable-launch', profile: null },
        { sessionId: 'durable-existing', profile: null },
        { sessionId: 'work-existing', profile: 'work' },
      ])
    ).toEqual([
      { sessionId: 'durable-launch', profile: null },
      { sessionId: 'durable-existing', profile: null },
      { sessionId: 'work-existing', profile: 'work' },
    ]);
  });
});

describe('Hermes queue runtime lifecycle gate (Line N)', () => {
  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  });

  it('suppresses lifecycle rejections from background reads but keeps them for user refreshes', async () => {
    const wrappedNotReady =
      "Error invoking remote method 'oria-engine:list-turn-queue': Error: Hermes Gateway is not ready (stopped)";
    const authorityPorts = ports({
      listTurnQueue: vi.fn().mockRejectedValue(new Error(wrappedNotReady)),
    });
    const authority = new OriaCoreTurnQueueAuthority(authorityPorts);

    await expect(authority.refresh(launchTarget, () => true, { background: true })).resolves.toBe(
      false
    );
    expect(authorityPorts.reportError).not.toHaveBeenCalled();

    await expect(authority.refresh(launchTarget, () => true)).resolves.toBe(false);
    expect(authorityPorts.reportError).toHaveBeenCalledTimes(1);
    expect(authorityPorts.reportError).toHaveBeenCalledWith(wrappedNotReady);
  });

  it('still reports genuine non-lifecycle background read failures', async () => {
    const authorityPorts = ports({
      listTurnQueue: vi.fn().mockRejectedValue(new Error('connection reset while reading queue')),
    });
    const authority = new OriaCoreTurnQueueAuthority(authorityPorts);

    await expect(authority.refresh(launchTarget, () => true, { background: true })).resolves.toBe(
      false
    );
    expect(authorityPorts.reportError).toHaveBeenCalledWith('connection reset while reading queue');
  });

  it('never reports a stale-target failure, lifecycle or not', async () => {
    const authorityPorts = ports({
      listTurnQueue: vi.fn().mockRejectedValue(new Error('Hermes Gateway is not ready (stopped)')),
    });
    const authority = new OriaCoreTurnQueueAuthority(authorityPorts);

    await expect(authority.refresh(launchTarget, () => false, { background: true })).resolves.toBe(
      false
    );
    await expect(authority.refresh(launchTarget, () => false)).resolves.toBe(false);
    expect(authorityPorts.reportError).not.toHaveBeenCalled();
  });

  it('keeps the host-event snapshot committed when its follow-up read races a stop', async () => {
    const authorityPorts = ports({
      listTurnQueue: vi
        .fn()
        .mockResolvedValueOnce({ ok: true, value: snapshot(1) })
        .mockRejectedValueOnce(new Error('Hermes Gateway stopped')),
    });
    const authority = new OriaCoreTurnQueueAuthority(authorityPorts);
    await authority.refresh(launchTarget);

    await authority.reportEvent(launchTarget, {
      ownerId: 7,
      receivedAt: 1,
      type: 'session.queue.updated',
      session_id: launchTarget.sessionId,
      payload: snapshot(2),
    });

    expect(authority.getSnapshot(launchTarget)).toEqual(snapshot(2));
    expect(authorityPorts.reportError).not.toHaveBeenCalled();
  });

  function stubQueueWindow(oriaCore: Record<string, unknown>) {
    vi.stubGlobal('window', { electronAPI: { oriaCore } });
  }

  function queueOriaCoreBridge(overrides: Record<string, unknown> = {}) {
    const listTurnQueue = vi.fn(async () => ({ ok: true as const, value: snapshot(1) }));
    const statusListeners = new Set<(status: { state?: string }) => void>();
    const unavailable = vi.fn().mockRejectedValue(new Error('not used'));
    return {
      listTurnQueue,
      statusListeners,
      oriaCore: {
        getStatus: vi.fn(async () => ({ state: 'starting' })),
        onStatus: (listener: (status: { state?: string }) => void) => {
          statusListeners.add(listener);
          return () => statusListeners.delete(listener);
        },
        listTurnQueue,
        enqueueTurn: unavailable,
        editQueuedTurn: unavailable,
        moveQueuedTurn: unavailable,
        removeQueuedTurn: unavailable,
        sendQueuedTurnNow: unavailable,
        resumeTurnQueue: unavailable,
        ...overrides,
      },
    };
  }

  function mountQueueProbe(reportError: (message: string | null) => void = vi.fn()) {
    const active = { sessionId: 'launch-public', profile: null };
    let latest!: ReturnType<typeof useOriaCoreTurnQueue>;
    function Probe() {
      latest = useOriaCoreTurnQueue(active.sessionId, active.profile, reportError, [active]);
      return null;
    }
    return { active, reportError, latest: () => latest, Probe };
  }

  it('holds background queue reads until the runtime reports ready, then refreshes', async () => {
    const { listTurnQueue, statusListeners, oriaCore } = queueOriaCoreBridge();
    stubQueueWindow(oriaCore);
    const probe = mountQueueProbe();

    let renderer!: RenderedTree;
    await act(async () => {
      renderer = create(<probe.Probe />);
    });
    // The first status report has not arrived — nothing must fire yet.
    expect(listTurnQueue).not.toHaveBeenCalled();

    await act(async () => {
      for (const listener of statusListeners) listener({ state: 'ready' });
    });
    expect(listTurnQueue).toHaveBeenCalledTimes(1);
    expect(listTurnQueue).toHaveBeenCalledWith(probe.active.sessionId);

    await act(async () => {
      for (const listener of statusListeners) listener({ state: 'stopped' });
    });
    expect(listTurnQueue).toHaveBeenCalledTimes(1);

    await act(async () => {
      for (const listener of statusListeners) listener({ state: 'ready' });
    });
    expect(listTurnQueue).toHaveBeenCalledTimes(2);

    await act(async () => renderer.unmount());
    vi.unstubAllGlobals();
  });

  it('still serves explicit user refreshes while the runtime is down and reports their failures', async () => {
    const { listTurnQueue, statusListeners, oriaCore } = queueOriaCoreBridge();
    stubQueueWindow(oriaCore);
    const probe = mountQueueProbe();

    let renderer!: RenderedTree;
    await act(async () => {
      renderer = create(<probe.Probe />);
    });
    await act(async () => {
      for (const listener of statusListeners) listener({ state: 'stopped' });
    });
    expect(listTurnQueue).not.toHaveBeenCalled();

    listTurnQueue.mockRejectedValueOnce(
      new Error(
        "Error invoking remote method 'oria-engine:list-turn-queue': Error: Hermes Gateway stopped"
      )
    );
    await act(async () => {
      await probe.latest().refresh();
    });
    expect(listTurnQueue).toHaveBeenCalledTimes(1);
    expect(probe.reportError).toHaveBeenCalledTimes(1);

    await act(async () => renderer.unmount());
    vi.unstubAllGlobals();
  });

  it('does not let a stale getStatus snapshot overwrite a newer ready event', async () => {
    let resolveStatus: (value: { state: string }) => void = () => {};
    const pending = new Promise<{ state: string }>((resolve) => {
      resolveStatus = resolve;
    });
    const { listTurnQueue, statusListeners, oriaCore } = queueOriaCoreBridge({
      getStatus: vi.fn(() => pending),
    });
    stubQueueWindow(oriaCore);
    const probe = mountQueueProbe();

    let renderer!: RenderedTree;
    await act(async () => {
      renderer = create(<probe.Probe />);
    });
    expect(listTurnQueue).not.toHaveBeenCalled();

    await act(async () => {
      for (const listener of statusListeners) listener({ state: 'ready' });
    });
    expect(listTurnQueue).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolveStatus({ state: 'starting' });
      await pending;
    });
    expect(listTurnQueue).toHaveBeenCalledTimes(1);

    await act(async () => renderer.unmount());
    vi.unstubAllGlobals();
  });

  it('keeps the legacy always-refresh behavior when the status probe throws or is absent', async () => {
    // Absent bridge — covered by the legacy tests above; here the throwing probe.
    const { listTurnQueue, oriaCore } = queueOriaCoreBridge({
      getStatus: vi.fn().mockRejectedValue(new Error('bridge down')),
    });
    stubQueueWindow(oriaCore);
    const probe = mountQueueProbe();

    let renderer!: RenderedTree;
    await act(async () => {
      renderer = create(<probe.Probe />);
    });
    expect(listTurnQueue).toHaveBeenCalledTimes(1);

    await act(async () => renderer.unmount());
    vi.unstubAllGlobals();
  });
});
