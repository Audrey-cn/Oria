import { describe, expect, it } from 'vitest';

import type { ChatSession } from '../../src/entities/session';
import { projectProfileHandoffWorkflows } from '../../src/modules/oria-shell/model/profileHandoffWorkflows';
import type {
  OriaCoreProfileHandoffCatalog,
  OriaCoreProfileHandoffReceipt,
} from '../../src/modules/oria-shell/model/types';

function session(
  id: string,
  storedSessionId: string,
  profile: string | null,
  title: string,
  handoff: Partial<
    Pick<ChatSession, 'workflowId' | 'handoffId' | 'handoffFrom' | 'handoffOrdinal'>
  > = {},
  archivedAt?: Date
): ChatSession {
  return {
    id,
    storedSessionId,
    title,
    description: '',
    updatedAt: new Date('2026-08-14T01:00:00.000Z'),
    messages: [],
    mode: 'auto',
    oriaCoreProfile: profile,
    kind: 'root',
    ...handoff,
    ...(archivedAt ? { archivedAt } : {}),
  };
}

function receipt(
  handoffId: string,
  workflowId: string,
  source: { profile: string | null; storedSessionId: string },
  target: { profile: string | null; storedSessionId: string } | null,
  handoffOrdinal: number,
  committedAt: string,
  title = 'Appointment conversion debugging'
): OriaCoreProfileHandoffReceipt {
  return {
    handoffId,
    workflowId,
    handoffOrdinal,
    source,
    targetProfile: target?.profile ?? null,
    target,
    context: {
      schemaVersion: 1,
      objective: 'Find the regression',
      originalRequest: 'Debug appointment conversion',
      facts: [],
      decisions: [],
      completed: [],
      remaining: [],
      risks: [],
      workspace: null,
      attachments: [],
    },
    packageHash: 'a'.repeat(64),
    sourceRevision: 'b'.repeat(64),
    title,
    status: target ? 'committed' : 'prepared',
    error: null,
    preparedAt: committedAt,
    committingAt: committedAt,
    committedAt: target ? committedAt : null,
    cancelledAt: null,
    recoveryRequiredAt: null,
    archived: false,
    sourceTombstoneTitle: null,
  };
}

function catalog(
  workflows: OriaCoreProfileHandoffReceipt[],
  handoffs: OriaCoreProfileHandoffReceipt[],
  tombstones: OriaCoreProfileHandoffCatalog['tombstones'] = []
): OriaCoreProfileHandoffCatalog {
  return { workflows, handoffs, tombstones };
}

describe('Oria Core profile handoff workflow projection', () => {
  it('leaves ordinary sessions ungrouped and omits catalogs with fewer than two structural segments', () => {
    const ordinary = session('ordinary', 'ordinary', null, 'Ordinary');
    const prepared = receipt(
      'h-prepared',
      'wf-prepared',
      { profile: null, storedSessionId: 'ordinary' },
      null,
      1,
      '2026-08-14T01:00:00.000Z'
    );

    expect(projectProfileHandoffWorkflows([ordinary], catalog([], []), [null])).toEqual([]);
    expect(
      projectProfileHandoffWorkflows([ordinary], catalog([prepared], [prepared]), [null])
    ).toEqual([]);
  });

  it('projects A-to-B-to-C as one flat exact-identity chain with the catalog title', () => {
    const h1 = receipt(
      'h1',
      'wf-1',
      { profile: null, storedSessionId: 'source' },
      { profile: 'compliance', storedSessionId: 'review' },
      1,
      '2026-08-14T01:00:00.000Z'
    );
    const h2 = receipt(
      'h2',
      'wf-1',
      { profile: 'compliance', storedSessionId: 'review' },
      { profile: 'qa', storedSessionId: 'verification' },
      2,
      '2026-08-14T02:00:00.000Z'
    );
    const sessions = [
      session('nav-source', 'source', null, 'Root title may change'),
      session('nav-review', 'review', 'compliance', 'Compliance assessment', {
        workflowId: 'wf-1',
        handoffId: 'h1',
        handoffFrom: { profile: null, storedSessionId: 'source' },
        handoffOrdinal: 1,
      }),
      session('nav-verification', 'verification', 'qa', 'Regression testing', {
        workflowId: 'wf-1',
        handoffId: 'h2',
        handoffFrom: { profile: 'compliance', storedSessionId: 'review' },
        handoffOrdinal: 2,
      }),
    ];

    expect(
      projectProfileHandoffWorkflows(sessions, catalog([h2], [h1, h2]), [
        null,
        'compliance',
        'qa',
      ])[0]
    ).toMatchObject({
      workflowId: 'wf-1',
      title: 'Appointment conversion debugging',
      root: { profile: null, storedSessionId: 'source' },
      segments: [
        {
          sessionId: 'nav-source',
          durable: { profile: null, storedSessionId: 'source' },
          ordinal: 0,
          profileAvailable: true,
        },
        {
          sessionId: 'nav-review',
          ordinal: 1,
          from: { profile: null, storedSessionId: 'source' },
        },
        {
          sessionId: 'nav-verification',
          ordinal: 2,
          from: { profile: 'compliance', storedSessionId: 'review' },
        },
      ],
    });
  });

  it('keeps a later branch flat in authoritative workflow-global creation order', () => {
    const h1 = receipt(
      'h1',
      'wf-branch',
      { profile: null, storedSessionId: 'root' },
      { profile: 'compliance', storedSessionId: 'review' },
      1,
      '2026-08-14T01:00:00.000Z'
    );
    const h2 = receipt(
      'h2',
      'wf-branch',
      { profile: 'compliance', storedSessionId: 'review' },
      { profile: 'qa', storedSessionId: 'verification' },
      2,
      '2026-08-14T02:00:00.000Z'
    );
    const h3 = receipt(
      'h3',
      'wf-branch',
      { profile: null, storedSessionId: 'root' },
      { profile: 'qa', storedSessionId: 'later-branch' },
      3,
      '2026-08-14T03:00:00.000Z'
    );
    const sessions = [
      session('root', 'root', null, 'Root'),
      session('review', 'review', 'compliance', 'Review', {
        workflowId: 'wf-branch',
        handoffId: 'h1',
        handoffFrom: { profile: null, storedSessionId: 'root' },
        handoffOrdinal: 1,
      }),
      session('verification', 'verification', 'qa', 'Verification', {
        workflowId: 'wf-branch',
        handoffId: 'h2',
        handoffFrom: { profile: 'compliance', storedSessionId: 'review' },
        handoffOrdinal: 2,
      }),
      session('later-branch', 'later-branch', 'qa', 'Branch from segment 1', {
        workflowId: 'wf-branch',
        handoffId: 'h3',
        handoffFrom: { profile: null, storedSessionId: 'root' },
        handoffOrdinal: 3,
      }),
    ];

    const workflow = projectProfileHandoffWorkflows(sessions, catalog([h2], [h1, h2, h3]), [
      null,
      'compliance',
      'qa',
    ])[0];

    expect(workflow?.segments.map((segment) => segment.durable.storedSessionId)).toEqual([
      'root',
      'review',
      'verification',
      'later-branch',
    ]);
    expect(workflow?.segments.map((segment) => segment.ordinal)).toEqual([0, 1, 2, 3]);
    expect(workflow?.segments[3]?.from).toEqual({ profile: null, storedSessionId: 'root' });
  });

  it('breaks invalid duplicate catalog ordinals by exact durable identity, never timestamps', () => {
    const root = { profile: null, storedSessionId: 'root' };
    const laterTimeAlphabeticallyFirst = receipt(
      'h-z',
      'wf-tie',
      root,
      { profile: 'qa', storedSessionId: 'a-target' },
      1,
      '2026-08-14T03:00:00.000Z'
    );
    const earlierTimeAlphabeticallyLast = receipt(
      'h-a',
      'wf-tie',
      root,
      { profile: 'qa', storedSessionId: 'z-target' },
      1,
      '2026-08-14T01:00:00.000Z'
    );

    const [workflow] = projectProfileHandoffWorkflows(
      [],
      catalog(
        [laterTimeAlphabeticallyFirst],
        [earlierTimeAlphabeticallyLast, laterTimeAlphabeticallyFirst]
      ),
      [null, 'qa']
    );

    expect(workflow?.segments.map((segment) => segment.durable.storedSessionId)).toEqual([
      'root',
      'a-target',
      'z-target',
    ]);
  });

  it('does not collide equal raw IDs across Profiles', () => {
    const h1 = receipt(
      'h1',
      'wf-collision',
      { profile: null, storedSessionId: 'shared' },
      { profile: 'compliance', storedSessionId: 'shared' },
      1,
      '2026-08-14T01:00:00.000Z'
    );
    const sessions = [
      session('launch-navigation', 'shared', null, 'Launch source'),
      session('named-navigation', 'shared', 'compliance', 'Named target', {
        workflowId: 'wf-collision',
        handoffId: 'h1',
        handoffFrom: { profile: null, storedSessionId: 'shared' },
        handoffOrdinal: 1,
      }),
    ];

    const [workflow] = projectProfileHandoffWorkflows(sessions, catalog([h1], [h1]), [
      null,
      'compliance',
    ]);

    expect(workflow?.segments.map((segment) => [segment.sessionId, segment.title])).toEqual([
      ['launch-navigation', 'Launch source'],
      ['named-navigation', 'Named target'],
    ]);
  });

  it('projects deleted tombstones and unavailable catalog targets without manufacturing sessions', () => {
    const h1 = receipt(
      'h1',
      'wf-missing',
      { profile: null, storedSessionId: 'deleted-source' },
      { profile: 'retired', storedSessionId: 'unavailable-target' },
      1,
      '2026-08-14T01:00:00.000Z'
    );

    const [workflow] = projectProfileHandoffWorkflows(
      [],
      catalog(
        [h1],
        [h1],
        [
          {
            profile: null,
            storedSessionId: 'deleted-source',
            title: 'Deleted source title',
            recordedAt: '2026-08-14T02:00:00.000Z',
          },
        ]
      ),
      [null]
    );

    expect(workflow?.segments).toMatchObject([
      {
        sessionId: null,
        title: 'Deleted source title',
        profileAvailable: true,
        deleted: true,
      },
      {
        sessionId: null,
        durable: { profile: 'retired', storedSessionId: 'unavailable-target' },
        profileAvailable: false,
        deleted: false,
      },
    ]);
  });

  it('retains archived live segments and keeps parentSessionId out of handoff lineage', () => {
    const h1 = receipt(
      'h1',
      'wf-archive',
      { profile: null, storedSessionId: 'source' },
      { profile: 'qa', storedSessionId: 'archived-target' },
      1,
      '2026-08-14T01:00:00.000Z'
    );
    const source = session('source-nav', 'source', null, 'Source');
    source.parentSessionId = 'unrelated-subagent-parent';
    const archived = session(
      'archived-nav',
      'archived-target',
      'qa',
      'Archived QA',
      {
        workflowId: 'wf-archive',
        handoffId: 'h1',
        handoffFrom: { profile: null, storedSessionId: 'source' },
        handoffOrdinal: 1,
      },
      new Date('2026-08-14T03:00:00.000Z')
    );

    const [workflow] = projectProfileHandoffWorkflows(
      [source, archived],
      catalog([{ ...h1, archived: true }], [h1]),
      [null, 'qa']
    );

    expect(workflow?.segments[0]?.from).toBeNull();
    expect(workflow?.segments[1]).toMatchObject({
      sessionId: 'archived-nav',
      title: 'Archived QA',
      deleted: false,
    });
    expect(workflow?.archivedAt).toBeInstanceOf(Date);
  });
});
