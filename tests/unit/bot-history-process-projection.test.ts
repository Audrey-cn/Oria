import { describe, expect, it } from 'vitest';
import { historyMessage } from '../../electron/modules/oria-engine/service-parsers';
import { projectBotHistory } from '../../src/modules/bot-shell/model/botProjection';
import type { BotHistoryMessage } from '../../src/modules/bot-shell/model/types';

describe('Bot durable history identity', () => {
  it('retains message and turn identity while filtering malformed UID list entries', () => {
    expect(
      historyMessage({
        role: 'assistant',
        content: 'Done',
        message_uid: 'answer-1',
        absorbed_message_uids: ['draft-1', null, 42, 'draft-2'],
        tool_call_uids: ['tool-1', false],
        turn_id: 'turn-1',
        segment: 0,
      })
    ).toMatchObject({
      messageUid: 'answer-1',
      absorbedMessageUids: ['draft-1', 'draft-2'],
      toolCallUids: ['tool-1'],
      turnId: 'turn-1',
      segment: 0,
    });
    expect(
      historyMessage({ role: 'user', content: 'Hi', turnId: 'camel-turn', segment: 2 })
    ).toMatchObject({ turnId: 'camel-turn', segment: 2 });
  });

  it('omits malformed optional identity fields without rejecting the message', () => {
    expect(
      historyMessage({
        role: 'assistant',
        content: 'Still visible',
        message_uid: 1,
        absorbed_message_uids: 'wrong',
        tool_call_uids: {},
        turn_id: false,
        segment: -1,
      })
    ).toEqual({ role: 'assistant', content: 'Still visible' });
  });

  it('carries durable identity and readable reasoning onto the assistant bubble', () => {
    const parsed = historyMessage({
      role: 'assistant',
      content: 'Answer',
      row_id: 9,
      message_uid: 'answer',
      absorbed_message_uids: ['draft'],
      turn_id: 'turn',
      segment: 3,
      thinking: { text: 'Inspect the input' },
      reasoning: 'Inspect the input',
      reasoning_content: [{ text: 'Check the result' }, { signature: 'opaque' }],
    })!;
    expect(projectBotHistory([parsed])).toEqual([
      expect.objectContaining({
        id: 'history:9',
        messageUid: 'answer',
        absorbedMessageUids: ['draft'],
        turnId: 'turn',
        segment: 3,
        text: 'Answer',
        reasoning: 'Inspect the input\n\nCheck the result',
      }),
    ]);
  });
});

describe('Bot historical turn process', () => {
  it('hides background callbacks and assistant control text while preserving card payloads', () => {
    const card = '```oria-proposal\n{"title":"Review"}\n```';
    const history: BotHistoryMessage[] = [
      { role: 'user', content: 'Review this' },
      { role: 'user', content: '[ASYNC DELEGATION TASK FAILED — task_1]\nPrivate' },
      { role: 'user', content: '[ASYNC DELEGATION COMPLETE — task_1]\nPrivate' },
      { role: 'user', content: '[Background process proc_1 heartbeat #7 — still running]' },
      {
        role: 'assistant',
        content: `<think>Private</think>\nAnswer\nMEDIA:/tmp/file.txt\nORIA_GROUP_PROGRESS {"tools":[]}\n${card}`,
      },
    ];
    expect(projectBotHistory(history).map((message) => message.text)).toEqual([
      'Review this',
      `Answer\n${card}`,
    ]);
    expect(history.at(-1)?.content).toContain('<think>Private</think>');
  });

  it('combines assistant call aliases and completed tool rows on the following answer', () => {
    const history: BotHistoryMessage[] = [
      { role: 'user', content: 'Write the report' },
      {
        role: 'assistant',
        content: '',
        thinking: { text: 'Prepare a report' },
        tool_calls: [{ id: 'write-1', function: { name: 'write_file', arguments: '{}' } }],
        toolCalls: [{ id: 'write-1', name: 'write_file', status: 'running' }],
      },
      {
        role: 'tool',
        tool_call_id: 'write-1',
        toolName: 'write_file',
        toolStatus: 'complete',
        toolArgs: { path: '/tmp/report.md' },
        toolResult: { path: '/tmp/report.md', summary: 'Report saved' },
        content: '',
      },
      { role: 'assistant', content: 'Report ready', reasoning_content: 'Verified the output' },
    ];
    const messages = projectBotHistory(history);
    expect(messages.map((message) => message.text)).toEqual(['Write the report', 'Report ready']);
    expect(messages[1]).toMatchObject({
      reasoning: 'Prepare a report\n\nVerified the output',
      artifactPaths: ['/tmp/report.md'],
      toolSteps: [
        { id: 'write-1', name: 'write_file', status: 'complete', summary: 'Report saved' },
      ],
    });
  });

  it('keeps a failed tool receipt terminal when a duplicate assistant call follows it', () => {
    const messages = projectBotHistory([
      { role: 'user', content: 'Run it' },
      {
        role: 'tool',
        tool_call_id: 'run-1',
        toolName: 'terminal',
        is_error: true,
        content: 'Command failed',
      },
      {
        role: 'assistant',
        content: 'The command failed',
        toolCalls: [{ id: 'run-1', toolName: 'terminal', status: 'running' }],
      },
    ]);
    expect(messages[1].toolSteps).toEqual([
      { id: 'run-1', name: 'terminal', status: 'error', summary: 'Command failed' },
    ]);
  });

  it('updates an earlier visible call when its trailing result completes', () => {
    const messages = projectBotHistory([
      { role: 'user', content: 'Search for it' },
      {
        role: 'assistant',
        content: 'Searching now',
        tool_calls: [{ id: 'search-1', name: 'search', status: 'running' }],
      },
      {
        role: 'tool',
        tool_call_id: 'search-1',
        toolStatus: 'complete',
        content: 'Found a result',
      },
      { role: 'assistant', content: 'Here is the result' },
    ]);
    expect(messages[1].toolSteps).toEqual([
      { id: 'search-1', name: 'search', status: 'complete', summary: 'Found a result' },
    ]);
    expect(messages[2].toolSteps).toEqual(messages[1].toolSteps);
  });

  it('does not promote output paths from a conflicting duplicate of a failed tool receipt', () => {
    const messages = projectBotHistory([
      { role: 'user', content: 'Write a report' },
      {
        role: 'tool',
        toolId: 'write-1',
        toolName: 'write_file',
        toolStatus: 'error',
        content: 'Permission denied',
      },
      {
        role: 'tool',
        toolId: 'write-1',
        toolName: 'write_file',
        toolStatus: 'complete',
        toolArgs: { path: '/tmp/unconfirmed.md' },
        content: '',
      },
      { role: 'assistant', content: 'The write failed' },
    ]);
    expect(messages[1].toolSteps?.[0].status).toBe('error');
    expect(messages[1].artifactPaths).toBeUndefined();
  });

  it('keeps a file-only turn with an explicit owner when later user turns load', () => {
    const messages = projectBotHistory([
      { role: 'user', turnId: 'export', content: 'Export it' },
      {
        role: 'tool',
        turnId: 'export',
        toolName: 'write_file',
        toolStatus: 'complete',
        toolArgs: { path: '/tmp/guide.pdf' },
        content: '',
      },
      { role: 'user', turnId: 'other', content: 'Another question' },
      { role: 'assistant', turnId: 'other', content: 'Another answer' },
    ]);
    expect(messages[1]).toMatchObject({
      role: 'assistant',
      turnId: 'export',
      text: '',
      artifactPaths: ['/tmp/guide.pdf'],
    });
    expect(messages[3].artifactPaths).toBeUndefined();
  });

  it('does not attach orphaned tool evidence to an answer in a different user turn', () => {
    const messages = projectBotHistory([
      { role: 'user', content: 'First question' },
      { role: 'assistant', content: 'First answer' },
      { role: 'user', content: 'Second question' },
      {
        role: 'tool',
        toolId: 'orphan',
        toolName: 'write_file',
        toolStatus: 'complete',
        toolArgs: { path: '/tmp/second.md' },
        content: '',
      },
      { role: 'user', content: 'Third question' },
      { role: 'assistant', content: 'Third answer' },
    ]);
    expect(messages.filter((message) => message.role === 'assistant')).toEqual([
      expect.objectContaining({ text: 'First answer' }),
      expect.objectContaining({ text: 'Third answer' }),
    ]);
    expect(messages.flatMap((message) => message.toolSteps ?? [])).toEqual([]);
    expect(messages.flatMap((message) => message.artifactPaths ?? [])).toEqual([]);
  });

  it('attaches trailing tools only to the last assistant in the same turn', () => {
    const messages = projectBotHistory([
      { role: 'user', content: 'First question' },
      { role: 'assistant', content: 'First answer' },
      {
        role: 'tool',
        toolId: 'first-tool',
        toolName: 'search',
        toolStatus: 'complete',
        content: 'Found a source',
      },
      { role: 'user', content: 'Second question' },
      { role: 'assistant', content: 'Second answer' },
    ]);
    expect(messages[1].toolSteps).toEqual([
      { id: 'first-tool', name: 'search', status: 'complete', summary: 'Found a source' },
    ]);
    expect(messages.at(-1)?.toolSteps).toBeUndefined();
  });

  it('honors explicit turn IDs when a history window omits intervening user rows', () => {
    const messages = projectBotHistory([
      { role: 'assistant', content: 'Earlier answer', turnId: 'old' },
      {
        role: 'tool',
        toolId: 'old-tool',
        toolName: 'search',
        content: 'Earlier evidence',
        turnId: 'old',
      },
      { role: 'assistant', content: 'Later answer', turnId: 'new' },
    ]);
    expect(messages[0].toolSteps).toEqual([
      { id: 'old-tool', name: 'search', status: 'complete', summary: 'Earlier evidence' },
    ]);
    expect(messages[1].toolSteps).toBeUndefined();
  });

  it('keeps hidden callbacks out of the timeline without losing pending process evidence', () => {
    const messages = projectBotHistory([
      { role: 'user', content: 'Research this' },
      { role: 'tool', toolId: 'search-1', toolName: 'search', content: 'Found it' },
      { role: 'user', content: 'hidden control', display_kind: 'internal_notification' },
      { role: 'user', content: '[BACKGROUND TASK COMPLETE] internal callback' },
      { role: 'assistant', content: 'Research complete' },
    ]);
    expect(messages.map((message) => message.text)).toEqual(['Research this', 'Research complete']);
    expect(messages[1].toolSteps).toEqual([
      { id: 'search-1', name: 'search', status: 'complete', summary: 'Found it' },
    ]);
  });

  it('distinguishes scheduled digests from plain system messages after parsing', () => {
    const messages = [
      { role: 'system', content: 'Session notice' },
      { role: 'assistant', content: 'Daily report', source: 'scheduled.task' },
      { role: 'system', content: 'Routine report', kind: 'cron.digest' },
      { role: 'assistant', content: 'Ordinary answer' },
    ].map((message) => historyMessage(message)!);
    expect(
      projectBotHistory(messages).map(({ kind, digestSource }) => ({ kind, digestSource }))
    ).toEqual([
      { kind: 'digest', digestSource: 'system' },
      { kind: 'digest', digestSource: 'routine' },
      { kind: 'digest', digestSource: 'routine' },
      { kind: 'chat', digestSource: undefined },
    ]);
  });
});
