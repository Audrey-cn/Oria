import { describe, expect, it } from 'vitest';
import { formatBotUserError } from '../../src/modules/bot-shell/model/botErrorFormatting';

const invoke = (channel: string, text: string) =>
  `Error invoking remote method '${channel}': Error: ${text}`;
const handler = (channel: string, text: string) =>
  `Error occurred in handler for '${channel}': Error: ${text}`;
const auth = 'Renderer 3 is not authorized for Hermes Gateway session abc (Hermes).';
const unknown = 'Something went wrong. Try again or run diagnostics.';

describe('formatBotUserError', () => {
  it.each([
    'admission_conflict',
    'OriaCoreJsonRpcError: admission_conflict',
    new Error(invoke('oria-engine:activate-session', 'OriaCoreJsonRpcError: admission_conflict')),
    handler('oria-engine:activate-session', 'storage_unavailable'),
  ])('localizes session refusals without leaking their transport: %s', (cause) => {
    expect(formatBotUserError(cause, 'zh')).toBe('此对话暂不可用，请重新打开。');
  });

  it.each([
    auth,
    new Error(`TypeError: Error: ${auth}`),
    invoke('oria-engine:send-message', `OriaCoreJsonRpcError: ${auth}`),
    handler('workspace:open-file', invoke('bot:file', `TypeError: ${auth}`)),
    `OriaCoreJsonRpcError: ${handler('workspace:open-file', auth)}`,
  ])('keeps business prose while removing prefixes and legacy branding: %s', (cause) => {
    expect(formatBotUserError(cause, 'en')).toBe(
      'Renderer 3 is not authorized for Oria Core session abc (Oria Core).'
    );
  });

  it.each([
    'permission_denied',
    'OriaCoreJsonRpcError: internal_error',
    handler('workspace:open-file', 'Some_New_Code'),
    "Error occurred in handler for 'bot:tasks'",
    Array.from({ length: 9 }).reduce<string>((text) => handler('bot:tasks', text), auth),
  ])('falls back to friendly copy for opaque errors: %s', (cause) => {
    expect(formatBotUserError(cause, 'en')).toBe(unknown);
  });

  it('peels eight nested wrappers', () => {
    const nested = Array.from({ length: 8 }).reduce<string>(
      (text) => handler('bot:tasks', text),
      'The file was moved.'
    );
    expect(formatBotUserError(nested, 'en')).toBe('The file was moved.');
  });

  it('prioritizes desktop model recovery guidance', () => {
    const cause = invoke('oria-engine:send-message', "Model 'test-model' is not available.");
    expect(formatBotUserError(cause, 'en')).toBe(
      "Model 'test-model' is unavailable. Choose an available model in the model selector below the conversation, then retry."
    );
  });

  it.each([null, undefined, '   ', new Error('')])('leaves empty causes empty: %s', (cause) => {
    expect(formatBotUserError(cause, 'en')).toBe('');
  });
});
