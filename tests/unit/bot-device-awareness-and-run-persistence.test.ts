import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  botShellPromptWithContext,
  botShellVisiblePrompt,
} from '../../src/modules/bot-shell/hooks/useBotShellPromptContext';
import { projectBotHistory } from '../../src/modules/bot-shell/model/botProjection';
import { BotTurnProcessRow } from '../../src/modules/bot-shell/components/BotTurnProcessRow';

const devices = {
  assignedScreenDevice: {
    alias: 'lab-wsl',
    sshHost: 'lab-wsl',
    terminalRoutedToSsh: true,
    bindingMode: 'default' as const,
    capabilities: ['screen'],
    defaultReferenceRule: 'assigned host',
  },
  auxiliarySshDevices: [{ alias: 'other', host: 'other' }],
};
describe('device awareness and live persistence', () => {
  it.each([null, 'specialist'])('includes and hides device context for %s', (profile) => {
    const prompt = botShellPromptWithContext('hello', profile, true, [], 'en', devices);
    expect(prompt).toContain('lab-wsl');
    expect(prompt).toContain('auxiliarySshDevices');
    expect(botShellVisiblePrompt(prompt)).toBe('hello');
  });
  it('retains a tool-only turn', () => {
    const messages = projectBotHistory([
      { role: 'user', content: 'work' },
      {
        role: 'assistant',
        content: '',
        tool_calls: [{ id: 't1', function: { name: 'terminal', arguments: '{}' } }],
      },
    ]);
    expect(messages.at(-1)?.toolSteps?.[0]?.id).toBe('t1');
  });
  it('opens running tool details', () => {
    const html = renderToStaticMarkup(
      createElement(BotTurnProcessRow, {
        language: 'en',
        message: {
          id: 'x',
          role: 'assistant',
          text: '',
          toolSteps: [{ id: 't', name: 'terminal', status: 'running' }],
        },
      })
    );
    expect(html).toContain('aria-expanded="true"');
  });
});

import {
  persistBotRuntimeThread,
  persistDetachedBotRuntimeEvent,
  readBotRuntimePersistence,
  resetBotRuntimePersistence,
} from '../../src/modules/bot-shell/model/botRuntimePersistence';
describe('detached event persistence', () => {
  it.each(['tool.progress', 'tool.complete'])('%s retains an active detached turn', (type) => {
    resetBotRuntimePersistence();
    persistBotRuntimeThread('session', { running: true, draft: 'partial', messages: [] });
    persistDetachedBotRuntimeEvent({
      ownerId: 1,
      receivedAt: Date.now(),
      session_id: 'session',
      type,
      payload: { tool_id: 'tool', name: 'terminal' },
    });
    expect(readBotRuntimePersistence().session.thread).toMatchObject({
      running: true,
      draft: 'partial',
      draftToolSteps: [{ id: 'tool', status: type === 'tool.complete' ? 'complete' : 'running' }],
    });
  });
  it.each(['tool.progress', 'tool.complete'])('%s alone cannot reopen an idle session', (type) => {
    resetBotRuntimePersistence();
    persistBotRuntimeThread('session', { running: false, draft: '', messages: [] });
    const before = { ...readBotRuntimePersistence().session.thread };
    persistDetachedBotRuntimeEvent({
      ownerId: 1,
      receivedAt: Date.now(),
      session_id: 'session',
      type,
      payload: { tool_id: 'tool', name: 'terminal' },
    });
    expect(readBotRuntimePersistence().session.thread).toEqual(before);
  });
  it('records detached interim text before clearing the draft', () => {
    resetBotRuntimePersistence();
    persistBotRuntimeThread('session', { running: true, draft: 'partial', messages: [] });
    persistDetachedBotRuntimeEvent({
      ownerId: 1,
      receivedAt: Date.now(),
      session_id: 'session',
      type: 'message.interim',
      payload: { text: 'partial' },
    });
    expect(readBotRuntimePersistence().session.thread.messages?.at(-1)?.text).toBe('partial');
    expect(readBotRuntimePersistence().session.thread.draft).toBe('');
  });
});
