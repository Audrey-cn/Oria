// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useBotTasks } from '../../src/modules/bot-shell/hooks/useBotTasks';
import { useBotQueueAndSubmit } from '../../src/modules/bot-shell/hooks/useBotQueueAndSubmit';
import {
  botComposerQueues,
  queueDispatching,
  queueFailed,
  queueReady,
  queueRunning,
  readBotComposerDraft,
  readBotComposerMode,
  useBotComposerDraft,
  writeBotComposerDraft,
  writeBotComposerMode,
  writeBotQueues,
} from '../../src/modules/bot-shell/hooks/botComposerStores';
import {
  enqueueBotMessage,
  popNextQueuedBotMessage,
} from '../../src/modules/bot-shell/model/botQueueState';
import {
  resolveBotPromptDispatch,
  suggestBotPromptTier,
} from '../../src/modules/bot-shell/model/botPromptRouter';
import type { BotShellController } from '../../src/modules/bot-shell/hooks/useBotShell';
import type { BotTasksController } from '../../src/modules/bot-shell/hooks/useBotTasks';
import type { BotAttachment } from '../../src/modules/bot-shell/model/botAttachments';
import {
  clearBotHostedSubmission,
  resolveBotHostedSubmission,
} from '../../src/modules/bot-shell/hooks/useBotQueueAndSubmit';

describe('useBotTasks enabled gate', () => {
  const unsubscribe = vi.fn();
  const ledger = {
    overview: vi.fn(async () => ({ tasks: [], recoveryBackupPath: null })),
    list: vi.fn(async () => []),
    onChanged: vi.fn(() => unsubscribe),
  };

  beforeEach(() => {
    vi.clearAllMocks();
    (window as unknown as { electronAPI: unknown }).electronAPI = { botTaskLedger: ledger };
  });
  afterEach(() => {
    delete (window as unknown as { electronAPI?: unknown }).electronAPI;
  });

  it('makes no IPC fetch or subscription when disabled', () => {
    const { result } = renderHook(() => useBotTasks('zh-CN', false));
    expect(result.current.loading).toBe(false);
    expect(ledger.overview).not.toHaveBeenCalled();
    expect(ledger.list).not.toHaveBeenCalled();
    expect(ledger.onChanged).not.toHaveBeenCalled();
  });

  it('fetches once, subscribes once and unsubscribes on unmount when enabled', async () => {
    const { unmount } = renderHook(() => useBotTasks('zh-CN', true));
    await waitFor(() => expect(ledger.overview).toHaveBeenCalledTimes(1));
    expect(ledger.onChanged).toHaveBeenCalledTimes(1);
    unmount();
    expect(unsubscribe).toHaveBeenCalledTimes(1);
  });
});

describe('bot composer draft scoping', () => {
  const botKey = JSON.stringify(['bot', 'bot:a', 'session-1']);
  const groupKey = JSON.stringify(['group', 'group:g']);

  afterEach(() => {
    sessionStorage.clear();
  });

  it('keeps bot and group drafts in their own scopes', () => {
    writeBotComposerDraft(botKey, 'private bot question');
    writeBotComposerDraft(groupKey, 'group question');
    expect(readBotComposerDraft(botKey)).toBe('private bot question');
    expect(readBotComposerDraft(groupKey)).toBe('group question');
    writeBotComposerDraft(botKey, '');
    expect(readBotComposerDraft(botKey)).toBe('');
    expect(readBotComposerDraft(groupKey)).toBe('group question');
  });

  it('restores a draft from its own scope without touching other scopes', () => {
    writeBotComposerDraft(botKey, 'saved');
    writeBotComposerDraft(groupKey, 'group saved');
    const { result, unmount } = renderHook(() => useBotComposerDraft(botKey));
    expect(result.current[0]).toBe('saved');
    act(() => result.current[1]('updated'));
    unmount();
    const { result: next } = renderHook(() => useBotComposerDraft(botKey));
    expect(next.current[0]).toBe('updated');
    expect(readBotComposerDraft(groupKey)).toBe('group saved');
    writeBotComposerDraft(botKey, '');
    writeBotComposerDraft(groupKey, '');
    expect(readBotComposerDraft(botKey)).toBe('');
    expect(readBotComposerDraft(groupKey)).toBe('');
  });
});

describe('resolveBotPromptDispatch', () => {
  it('keeps short prompts in chat', () => {
    expect(resolveBotPromptDispatch('你好').route).toBe('chat');
  });
  it('never auto-hosts keyword prompts, negations, questions or quotes', () => {
    expect(resolveBotPromptDispatch('请后台跑 全仓重构').route).toBe('chat');
    expect(resolveBotPromptDispatch('run this overnight').route).toBe('chat');
    expect(resolveBotPromptDispatch('不要后台执行，只解释方案。').route).toBe('chat');
    expect(resolveBotPromptDispatch('怎么把任务放到后台跑？').route).toBe('chat');
    expect(resolveBotPromptDispatch('「过夜托管」是什么意思？').route).toBe('chat');
  });
  it('hosts only when the composer mode is explicit', () => {
    expect(resolveBotPromptDispatch('整理报名页', 0, 'long-running').route).toBe('hosted-task');
    expect(resolveBotPromptDispatch('整理报名页', 0, 'overnight').tier).toBe('overnight');
  });
  it('keeps hosted choices in hosted-task even when attachments are present', () => {
    expect(resolveBotPromptDispatch('请后台跑 全仓重构', 1).route).toBe('chat');
    expect(resolveBotPromptDispatch('run this overnight', 2, 'overnight')).toMatchObject({
      route: 'hosted-task',
      tier: 'overnight',
    });
  });
  it('trims the prompt', () => {
    expect(resolveBotPromptDispatch('  hi  ').prompt).toBe('hi');
  });
});

describe('suggestBotPromptTier', () => {
  it('suggests background intent for plain directives', () => {
    expect(suggestBotPromptTier('把周报整理好，放到后台跑')?.tier).toBe('long-running');
    expect(suggestBotPromptTier('今晚后台把备份做完')?.tier).toBe('overnight');
  });
  it('stays silent for negations, questions and quoted keywords', () => {
    expect(suggestBotPromptTier('不要后台执行，只解释方案。')).toBeNull();
    expect(suggestBotPromptTier('怎么把任务放到后台跑？')).toBeNull();
    expect(suggestBotPromptTier('「过夜托管」是什么意思？')).toBeNull();
    expect(suggestBotPromptTier('不用挂机跑，先给我方案')).toBeNull();
    expect(suggestBotPromptTier('do not run this in the background')).toBeNull();
  });
});

describe('queued dispatch choice', () => {
  it('carries the explicit mode captured at enqueue time', () => {
    const queueKey = 'bot:queue-mode';
    const state = enqueueBotMessage({}, queueKey, {
      id: 'queued:1',
      text: '整理报名页',
      createdAt: 1,
      mode: 'long-running',
    });
    expect(popNextQueuedBotMessage(state, queueKey).message?.mode).toBe('long-running');
  });
  it('keeps choices per conversation key and restores the draft match', () => {
    writeBotComposerMode('bot:a:session-1', 'overnight');
    expect(readBotComposerMode('bot:a:session-1')).toBe('overnight');
    expect(readBotComposerMode('bot:a:session-2')).toBe('chat');
    writeBotComposerMode('bot:a:session-1', 'chat');
    expect(readBotComposerMode('bot:a:session-1')).toBe('chat');
  });
  it('drops a leftover choice when its draft no longer exists', () => {
    writeBotComposerMode('bot:a:orphan', 'overnight');
    writeBotComposerDraft('bot:a:orphan', '草稿');
    writeBotComposerDraft('bot:a:orphan', '');
    expect(readBotComposerMode('bot:a:orphan')).toBe('chat');
  });
});

describe('hosted submission receipt helpers', () => {
  afterEach(() => {
    window.localStorage.clear();
  });

  it('reuses an unconfirmed submission id across restarts and clears it only on confirmation', async () => {
    const fingerprint = 'fp-1';
    const first = await resolveBotHostedSubmission({
      fingerprint,
      create: async () => undefined,
    });
    expect(first?.submissionId).toBeTruthy();

    const second = await resolveBotHostedSubmission({
      fingerprint,
      create: async () => ({ id: 'task-9' }),
    });
    expect(second?.submissionId).toBe(first?.submissionId);
    expect(second?.task?.id).toBe('task-9');
    clearBotHostedSubmission(fingerprint, second!.submissionId);

    const third = await resolveBotHostedSubmission({
      fingerprint,
      create: async () => ({ id: 'task-10' }),
    });
    expect(third?.submissionId).not.toBe(first?.submissionId);
  });

  it('issues a fresh id for a new submission and never reuses a confirmed one', async () => {
    const fingerprint = 'fp-2';
    const one = await resolveBotHostedSubmission({
      fingerprint,
      create: async () => ({ id: 'task-a' }),
    });
    clearBotHostedSubmission(fingerprint, one!.submissionId);
    const two = await resolveBotHostedSubmission({
      fingerprint,
      create: async () => ({ id: 'task-b' }),
    });
    expect(two?.submissionId).not.toBe(one?.submissionId);
    expect(two?.task?.id).toBe('task-b');
    clearBotHostedSubmission(fingerprint, two!.submissionId);
  });
});

describe('useBotQueueAndSubmit dispatch choice lifecycle', () => {
  const queueKey = JSON.stringify(['bot', 'bot-1']);
  const makeController = () => ({
    selectedBot: { id: 'bot-1', profile: null, displayName: '纸船' },
    activeSessionId: 'session-1',
    sendPrompt: vi.fn(async () => true),
    clearContext: vi.fn(async () => true),
  });
  const makeLedger = () => ({ createTask: vi.fn(async () => ({ id: 'task-1' })) });

  function mount(options: {
    controller: ReturnType<typeof makeController>;
    ledger: { createTask: (...args: unknown[]) => Promise<unknown> };
    modeKey: string;
    responding?: boolean;
    draft?: string;
    setDraft?: (update: string | ((value: string) => string)) => void;
    attachments?: BotAttachment[];
    attachmentsRef?: { current: BotAttachment[] };
    notifyComposer?: (text: string) => void;
    sendAttachedPrompt?: (text: string) => Promise<boolean>;
  }) {
    return renderHook(() =>
      useBotQueueAndSubmit({
        controller: options.controller as unknown as BotShellController,
        taskLedger: options.ledger as unknown as BotTasksController,
        language: 'zh',
        modeKey: options.modeKey,
        notifyComposer: options.notifyComposer ?? vi.fn(),
        aliveRef: { current: true },
        draft: options.draft ?? '',
        setDraft: options.setDraft ?? vi.fn(),
        attachments: options.attachments ?? [],
        attachmentsRef: options.attachmentsRef ?? { current: options.attachments ?? [] },
        setAttachments: vi.fn(),
        sendAttachedPrompt: options.sendAttachedPrompt ?? vi.fn(async () => true),
        responding: options.responding ?? false,
        composerDisabled: false,
        clearContextDisabled: false,
        collecting: 0,
        voice: { listening: false, finishing: false, cancel: vi.fn() },
        pendingPrompt: null,
        currentApprovalsCount: 0,
      })
    );
  }

  afterEach(() => {
    // Unsubscribe mounted hooks before resetting the shared queue.
    cleanup();
    writeBotQueues({});
    queueReady.clear();
    queueRunning.clear();
    queueDispatching.clear();
    queueFailed.clear();
  });

  it('uses the selected background mode for one send, then starts the next draft in chat', async () => {
    const modeKey = 'bot:consume-mode';
    const controller = makeController();
    const ledger = makeLedger();
    let draft = '整理报名页';
    const setDraft = vi.fn((update: string | ((value: string) => string)) => {
      draft = typeof update === 'function' ? update(draft) : update;
    });
    const sendAttachedPrompt = vi.fn(async () => true);
    const { result } = mount({ controller, ledger, modeKey, draft, setDraft, sendAttachedPrompt });

    act(() => writeBotComposerMode(modeKey, 'overnight'));
    expect(result.current.mode).toBe('overnight');

    await act(async () => {
      await result.current.submit(undefined, { text: '整理报名页' });
    });
    expect(ledger.createTask).toHaveBeenCalledWith(expect.objectContaining({ tier: 'overnight' }));
    expect(draft).toBe('');
    expect(readBotComposerMode(modeKey)).toBe('chat');

    await act(async () => {
      await result.current.submit(undefined, { text: '新的问题' });
    });
    // The follow-up after a hosted send is a normal chat turn.
    expect(sendAttachedPrompt).toHaveBeenCalledWith('新的问题');
    expect(ledger.createTask).toHaveBeenCalledTimes(1);
  });

  it('keeps a failed hosted draft but never leaks its mode into the next draft', async () => {
    const modeKey = 'bot:consume-fail';
    const controller = makeController();
    const ledger = { createTask: vi.fn(async () => null) };
    let draft = '整理报名页';
    const setDraft = vi.fn((update: string | ((value: string) => string)) => {
      draft = typeof update === 'function' ? update(draft) : update;
    });
    const sendAttachedPrompt = vi.fn(async () => true);
    const { result } = mount({ controller, ledger, modeKey, draft, setDraft, sendAttachedPrompt });

    act(() => writeBotComposerMode(modeKey, 'long-running'));
    await act(async () => {
      await result.current.submit(undefined, { text: '整理报名页' });
    });
    expect(draft).toBe('整理报名页');
    expect(readBotComposerMode(modeKey)).toBe('chat');

    await act(async () => {
      await result.current.submit(undefined, { text: '新的问题' });
    });
    expect(sendAttachedPrompt).toHaveBeenCalledWith('新的问题');
    expect(ledger.createTask).toHaveBeenCalledTimes(1);
  });

  it('queues in order, forces voice to chat and resets the composer to chat', async () => {
    const modeKey = 'bot:queue-voice';
    const controller = makeController();
    const ledger = makeLedger();
    writeBotComposerMode(modeKey, 'overnight');
    const { result } = mount({
      controller,
      ledger,
      modeKey,
      responding: true,
      setDraft: vi.fn(),
    });
    expect(result.current.mode).toBe('overnight');

    // Dictation arrives with an explicit chat override while a reply is running.
    await act(async () => {
      await result.current.submit(undefined, { text: '第一条', mode: 'chat' });
    });
    expect(result.current.mode).toBe('chat');

    await act(async () => {
      await result.current.submit(undefined, { text: '第二条' });
    });
    expect(botComposerQueues.get(queueKey)?.map(({ text, mode }) => [text, mode])).toEqual([
      ['第一条', 'chat'],
      ['第二条', 'chat'],
    ]);
    expect(result.current.queuedItems).toEqual(botComposerQueues.get(queueKey));
  });

  it('preserves attachments on a queued hosted message without downgrading mode', async () => {
    const modeKey = 'bot:queue-attachments';
    const controller = makeController();
    const ledger = makeLedger();
    const attachment = { id: 'a1', kind: 'file', name: '报名页.png' } as unknown as BotAttachment;
    const notifyComposer = vi.fn();
    writeBotComposerMode(modeKey, 'overnight');
    const { result } = mount({
      controller,
      ledger,
      modeKey,
      responding: true,
      attachments: [attachment],
      attachmentsRef: { current: [attachment] },
      notifyComposer,
    });

    await act(async () => {
      await result.current.submit(undefined, { text: '带附件的任务' });
    });
    expect(botComposerQueues.get(queueKey)?.[0]?.mode).toBe('overnight');
    expect(botComposerQueues.get(queueKey)?.[0]?.attachments).toHaveLength(1);
    expect(result.current.queuedItems).toEqual(botComposerQueues.get(queueKey));
    expect(notifyComposer).not.toHaveBeenCalled();
    expect(result.current.mode).toBe('chat');
  });
});
