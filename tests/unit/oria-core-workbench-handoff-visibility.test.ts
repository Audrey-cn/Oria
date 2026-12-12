import { projectProfileSessionPartitions } from '../../src/modules/oria-shell/hooks/useOriaCoreChatAuthority';
import { expect, it } from 'vitest';
import type { ChatSession, ConversationProfileHandoffWorkflow } from '../../src/entities/session';
import { projectOriaCoreWorkbenchSessions } from '../../src/modules/oria-shell/hooks/useOriaCoreShellSessions';

it('restores live named stages of a main Profile handoff on a blank workbench without exposing unrelated Bot sessions', () => {
  const root = { profile: null, storedSessionId: 'root' };
  const durable = { profile: 'qa', storedSessionId: 'stored-qa' };
  const qa: ChatSession = {
    id: 'public-qa',
    storedSessionId: durable.storedSessionId,
    oriaCoreProfile: 'qa',
    title: 'QA',
    description: '',
    messages: [],
    mode: 'auto',
    updatedAt: new Date(0),
  };
  const target = {
    durable,
    sessionId: qa.id,
    ordinal: 1,
    from: root,
    handoffId: 'handoff',
    title: qa.title,
    deleted: false,
    profileAvailable: true,
  };
  const workflow: ConversationProfileHandoffWorkflow = {
    root,
    segments: [
      { ...target, ordinal: 0, from: null, handoffId: null, durable: root, sessionId: 'root' },
      target,
    ],
    workflowId: 'workflow',
    title: 'Review',
    archivedAt: null,
  };
  const sessions = [
    { ...qa, id: 'root', storedSessionId: 'root', oriaCoreProfile: null },
    qa,
    { ...qa, id: 'unrelated' },
  ];
  const ids = (group: ConversationProfileHandoffWorkflow) =>
    projectOriaCoreWorkbenchSessions(sessions, null, null, [group]).map((session) => session.id);
  expect(ids(workflow)).toEqual(['root', 'public-qa']);
  expect(ids({ ...workflow, archivedAt: new Date() })).toEqual(['root']);
  expect(ids({ ...workflow, root: durable })).toEqual(['root']);
  for (const mismatch of [
    { deleted: true },
    { profileAvailable: false },
    { handoffId: null },
    { durable: { ...durable, profile: 'work' } },
    { durable: { ...durable, storedSessionId: 'other' } },
  ]) {
    expect(ids({ ...workflow, segments: [{ ...target, ...mismatch }] })).toEqual(['root']);
  }
  expect(
    projectOriaCoreWorkbenchSessions([{ ...qa, discoveryOwner: 'bot' }], null, null, [workflow])
  ).toEqual([]);
});

it('keeps archived sessions out of recents when aggregate and named catalogs overlap', () => {
  type Session = Parameters<typeof projectProfileSessionPartitions>[0][number];
  const row = (profile: string, storedSessionId: string, sessionId: string) =>
    ({ profile, storedSessionId, sessionId }) as Session;
  const active = row('qa', 'active', 'shared');
  const archived = row('compliance', 'archived', 'shared');
  const second = row('qa', 'saved', 'saved');
  expect(
    projectProfileSessionPartitions(
      [active, { ...active }],
      [archived, second, { ...archived }, { ...second }]
    )
  ).toEqual({
    sessions: [active],
    archivedSessions: [{ ...archived, sessionId: 'oria-core-profile:compliance:shared' }, second],
  });
});
