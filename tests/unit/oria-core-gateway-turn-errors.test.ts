import { visibleBotAssistantText } from '../../src/modules/bot-shell/model/botProjection';
import { describe, expect, it } from 'vitest';
import {
  formatBotTurnError,
  formatBotUserError,
} from '../../src/modules/bot-shell/model/botErrorFormatting';
import {
  formatOriaCoreChatProjectionErrors,
  formatOriaCoreDesktopError,
} from '../../src/modules/oria-shell/hooks/oriaCoreDesktopErrorFormatting';
import {
  emptyOriaCoreChatProjection,
  projectOriaCoreEvent,
} from '../../src/modules/oria-shell/model/projectOriaCoreEvent';

const disk =
  'The disk is full, so Hermes could not save the turn. Your message was not answered.\nDetails: synthetic failure\nFree some space, then /retry.';
const gateway =
  'Hermes hit an internal error while running this turn. Your message was not answered.\nDetails: synthetic failure\nSend /retry; type /logs for the trace.';
const init =
  'Hermes could not start the assistant for this session. Details: synthetic failure. Check the model and provider with /model, or run `hermes setup` in a terminal to reconfigure.';
const lock =
  'Hermes could not start the assistant for this session. Details: Timed out waiting for auth store lock. Wait for the other process to release the lock (or exit it — check for a running dashboard or background hermes process), then retry.';
const wrapInit = (reason: string) =>
  `The request failed. Your message was not answered.\nDetails: ${reason}\nSend /retry, or switch with /model.`;
const runtime =
  'The local model server is not running. Your message was not answered.\nStart the local model server (Hermes desktop app, or `hermes model` → Local models), or switch with /model.';
const state = () => ({
  ...emptyOriaCoreChatProjection({ state: 'ready', version: '', commit: '' }),
  activeSessionId: 'demo',
});

describe('gateway failures in the desktop transcript and Bot errors', () => {
  it.each([
    [disk, '释放磁盘空间', 'Free up space'],
    [gateway, '诊断日志', 'diagnostic logs'],
    [wrapInit(init), '模型设置', 'Model Settings'],
    [init, '模型设置', 'Model Settings'],
    [wrapInit(lock), '其他进程', 'Another process'],
    [runtime, '启动本地模型服务', 'Start it'],
    [
      disk.replace('turn.', 'turn (custom).').replace('\nDetails: synthetic failure', ''),
      '释放磁盘空间',
      'Free up space',
    ],
  ])('translates only known recovery steps, without raw details (%#)', (text, zh, en) => {
    for (const [language, recovery] of [
      ['zh', zh],
      ['en', en],
    ] as const) {
      const formatted = formatOriaCoreDesktopError(text, language);
      expect(formatted).toContain(recovery);
      expect(formatted).not.toMatch(/Hermes|synthetic failure|\/retry|\/model|\/logs/i);
      expect(formatBotUserError(new Error(text), language)).toBe(formatted);
      expect(
        formatOriaCoreDesktopError(
          `Error invoking remote method 'oria-engine:send-message': Error: ${text}`,
          language
        )
      ).toBe(formatted);
    }
  });

  it.each([disk, gateway, wrapInit(init)])(
    'keeps live, cached, and streamed projections consistent (%#)',
    (text) => {
      const live = projectOriaCoreEvent(state(), {
        ownerId: 1,
        session_id: 'demo',
        receivedAt: 100000,
        type: 'message.complete',
        payload: { text, status: 'error', error: 'synthetic failure' },
      });
      const segment = { id: 'text', kind: 'text' as const, text };
      const display = formatOriaCoreChatProjectionErrors(
        {
          ...live,
          messages: [...live.messages, { id: 'u', role: 'user', content: text }],
          streamingText: text,
          turnSegments: [segment],
        },
        'zh'
      );
      const formatted = formatOriaCoreDesktopError(text, 'zh');
      expect(display.messages[0]).toMatchObject({
        status: 'error',
        content: formatted,
        turnSegments: [expect.objectContaining({ text: formatted })],
      });
      expect(display.messages[1]?.content).toBe(text);
      expect(display.streamingText).toBe(formatted);
      expect(display.turnSegments).toEqual([{ ...segment, text: formatted }]);
      expect(live.messages[0]?.content).toBe(text);
      expect(formatOriaCoreChatProjectionErrors(display, 'zh')).toBe(display);
    }
  );

  it.each([
    'Third-party importer: Hermes Gateway or Oria Core Gateway.',
    'Use `hermes model in a terminal` to configure Hermes.',
    "Model 'Hermes' is not available in this vendor example.",
    'The provider returned HTTP 404: Model not exist. Here is why.',
    '~~~text\n' + gateway + '\n~~~',
    '```python\n    print("Model not found")\n```',
    '> ' + gateway,
    '    HTTP 404: Model not exist.',
    '```text\nHermes Gateway stopped\n```',
    '    print("Hermes")\n',
    'Saved one result.\n' + disk,
    disk + '\nPartial result follows.',
    gateway.replace('Send /retry', 'Unknown hint'),
    wrapInit('An unrelated failure.'),
  ])('preserves authored prose and embedded examples (%#)', (text) => {
    expect(formatOriaCoreDesktopError(text, 'zh')).toBe(text);
    expect(formatBotUserError(text, 'zh')).toBe(text);
  });
});

it('localizes Bot body and copy on replay while preserving examples and partial results', () => {
  const parts = [{ text: '已保存文件。' }, { text: disk }];
  const zh = visibleBotAssistantText(parts, 'zh');
  expect(zh).toContain('已保存文件。');
  expect(zh).toContain('磁盘');
  expect(zh).not.toMatch(/Hermes|synthetic failure|retry/);
  expect(visibleBotAssistantText(parts, 'en')).toContain('disk');
  const example = '```text\n' + disk + '\n```';
  expect(visibleBotAssistantText([{ text: example }], 'zh')).toBe(example);
});

describe('terminal model throttling', () => {
  it('keeps diagnostics for an unknown error and distinguishes the provider code from a quota', () => {
    expect(formatBotTurnError({ error_surface: { code: 'unknown' } }, 'en')).toContain(
      'run diagnostics'
    );
    expect(formatBotUserError('ModelAccountTpmRateLimitExceeded', 'zh')).toContain('稍后重试');
    expect(formatBotUserError('upstream_rate_limit', 'en')).toContain('switch models');
    expect(formatBotUserError('HTTP 429 insufficient_quota', 'en')).toContain('quota has run out');
  });

  const providerText =
    'Example rate-limited every one of 3 attempts — it looks temporarily unavailable. Wait a minute and send /retry, or switch models with /model. To avoid this in future, add a backup provider with `oria-core fallback add`.\n\nProvider said: HTTP 429 ModelAccountTpmRateLimitExceeded private-detail';
  const terminal = (payload: Record<string, unknown>) =>
    projectOriaCoreEvent(state(), {
      ownerId: 1,
      session_id: 'demo',
      receivedAt: 100000,
      type: 'message.complete',
      payload: { status: 'error', ...payload },
    });

  it.each([
    { failure_reason: 'rate_limit' },
    { error_surface: { code: 'upstream_rate_limit', retryable: true } },
    { error_surface: { code: 'rate_limit', layer: 'provider', retryable: true } },
  ])('uses the gateway verdict without requiring payload.error (%#)', (verdict) => {
    const live = terminal({ ...verdict, text: 'opaque provider failure' });
    for (const [language, guidance] of [
      ['zh-CN', '稍后重试'],
      ['en', 'switch models'],
    ]) {
      const message = formatOriaCoreChatProjectionErrors(live, language).messages.at(-1);
      expect(message?.content).toContain(guidance);
      expect(message?.turnSegments?.at(-1)).toMatchObject({ text: message?.content });
      expect(message?.content).not.toContain('opaque');
    }
  });

  it.each([
    providerText,
    'The model provider is rate-limiting requests. Your message was not answered.\nDetails: private-detail\nWait a moment, then /retry.',
  ])('localizes exact historical failures on both surfaces (%#)', (text) => {
    const formatted = visibleBotAssistantText([{ text }], 'zh');
    expect(formatted).toContain('稍后重试');
    expect(formatted).not.toMatch(/private-detail|\/retry/);
    expect(formatOriaCoreDesktopError(text, 'zh')).toBe(formatted);
    expect(formatOriaCoreDesktopError('Example:\n' + text, 'zh')).toBe('Example:\n' + text);
  });

  it.each([
    { status: 'complete' },
    { partial: true },
    { warning: 'Check tool effects' },
    { error_surface: { code: 'free_plan_limit' } },
    { error_surface: { code: 'rate_limit', retryable: false } },
  ])('keeps distinct terminal content and stronger verdicts (%#)', (overrides) => {
    const live = terminal({
      failure_reason: 'rate_limit',
      text: 'Check tool effects',
      ...overrides,
    });
    expect(formatOriaCoreChatProjectionErrors(live, 'zh').messages.at(-1)?.content).toBe(
      'Check tool effects'
    );
  });
});
