import { act, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { useOriaCoreHistoryPagination } from '../../src/modules/oria-shell/hooks/useOriaCoreHistoryPagination';
import { emptyOriaCoreChatProjection } from '../../src/modules/oria-shell/model/projectOriaCoreEvent';
import { projectOriaCoreHistory } from '../../src/modules/oria-shell/model/projectOriaCoreProductShell';
import type { OriaCoreChatStatePorts } from '../../src/modules/oria-shell/hooks/oriaCoreChatPorts';
import type { OriaCoreHistoryMessageView } from '../../src/modules/oria-shell/model/types';

const original = Object.getOwnPropertyDescriptor(window, 'electronAPI');
afterEach(() => {
  if (original) Object.defineProperty(window, 'electronAPI', original);
  else Reflect.deleteProperty(window, 'electronAPI');
});

it('reprojects loaded history pages together while retaining live rows and stable final IDs', async () => {
  const history: OriaCoreHistoryMessageView[] = [
    { role: 'user', content: 'Inspect', rowId: 1 },
    { role: 'assistant', content: 'Checking', rowId: 2, reasoning: 'Plan' },
    {
      role: 'tool',
      content: 'contents',
      tool_call_id: 'read',
      toolName: 'read_file',
      toolArgs: { path: 'a.ts' },
    },
    { role: 'assistant', content: 'Done', rowId: 4 },
  ];
  const recent = history.slice(2);
  const live = { id: 'live', role: 'assistant' as const, content: 'New live reply' };
  const projected = projectOriaCoreHistory(recent, 's');
  const finalId = projected.messages[0]?.id;
  let projection = {
    ...emptyOriaCoreChatProjection({ state: 'ready', version: 'test', commit: 'test' }),
    activeSessionId: 's',
    ...projected,
    hiddenMessageCount: 1,
    messages: [...projected.messages, live],
  };
  const readWindow = vi
    .fn()
    .mockResolvedValue({ messages: history.slice(0, 2), previousCursor: null });
  Object.defineProperty(window, 'electronAPI', {
    configurable: true,
    value: { oriaCore: { getHistoryWindow: readWindow } },
  });
  const ports: Parameters<typeof useOriaCoreHistoryPagination>[0] = {
    activeSessionRef: { current: 's' },
    sessionTimestampRef: { current: new Map() },
    cachedHistoryRef: { current: new Map([['s', recent]]) },
    historyPageRef: { current: { sessionId: 's', cursor: 2, pending: false } },
    setProjection: ((next) => {
      projection = typeof next === 'function' ? next(projection) : next;
    }) as OriaCoreChatStatePorts['setProjection'],
    setError: vi.fn(),
  };
  const { result } = renderHook(() => useOriaCoreHistoryPagination(ports));
  await act(async () => {
    expect(await result.current()).toBe(true);
  });
  const final = projection.messages.find((message) => message.rowId === 4);
  expect(final?.id).toBe(finalId);
  expect(final?.turnSegments?.map((segment) => segment.kind)).toEqual([
    'thinking',
    'text',
    'tools',
    'text',
  ]);
  expect(final?.runBlocks?.map((block) => block.id)).toEqual(['read']);
  expect(projection.messages.at(-1)).toBe(live);
  expect(ports.cachedHistoryRef.current.get('s')).toHaveLength(4);
  expect(projection.hiddenMessageCount).toBe(0);
});
