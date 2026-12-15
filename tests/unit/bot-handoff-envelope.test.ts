import { describe, expect, it } from 'vitest';
import { materialHandoffText } from '../../src/modules/bot-shell/components/BotMaterialHandoff';
import { forwardHandoffEnvelope } from '../../src/modules/bot-shell/components/BotMaterialHandoff';
import {
  appendHandoffHeader,
  buildHandoffReturnNotice,
  createHandoffEnvelope,
  envelopeFromMessageAgent,
  extractHandoffEnvelope,
  extractHandoffReturn,
  handoffTaskMetadata,
  handoffReturnSubmissionId,
  isHandoffReturned,
  markHandoffReturned,
  readTaskHandoff,
} from '../../src/shared/lib/botHandoff';
import { userMessageDisplayText } from '../../src/shared/utils/userMessageDisplayText';

const source = {
  kind: 'bot' as const,
  conversationId: 'sess-origin',
  entityId: 'default',
  title: 'Chief',
  messageId: 'm1',
  originalText: 'hello @world',
  slug: null,
};

function memoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
  };
}

describe('bot handoff envelope', () => {
  it('creates a forward envelope with a return address', () => {
    const env = forwardHandoffEnvelope(source, 'r1')!;
    expect(env).toMatchObject({
      handoffId: 'r1',
      kind: 'forward',
      from: { profileId: 'default', sessionId: 'sess-origin', messageId: 'm1' },
      returnTo: { profileId: 'default', sessionId: 'sess-origin' },
    });
    expect(forwardHandoffEnvelope({ ...source, kind: 'group' }, 'r1')).toBeUndefined();
  });

  it('round-trips through the prompt header and stays hidden in the UI', () => {
    const env = forwardHandoffEnvelope(source, 'r1')!;
    const text = materialHandoffText(source, 'hello @world', 'r1', 'please', env);
    expect(extractHandoffEnvelope(text)).toEqual(env);
    const shown = userMessageDisplayText(text, '', 'en');
    expect(shown).not.toContain('Oria handoff envelope');
    expect(shown).toContain('Forwarded from Chief');
  });

  it('keeps plain messages without a header untouched', () => {
    expect(extractHandoffEnvelope('just text')).toBeNull();
    expect(extractHandoffEnvelope('[Oria handoff envelope] {bad')).toBeNull();
  });

  it('reads envelope metadata and falls back for legacy tasks', () => {
    const env = createHandoffEnvelope({
      kind: 'custody',
      from: { profileId: 'a', sessionId: 's' },
      returnTo: { profileId: 'a', sessionId: 's' },
    });
    expect(readTaskHandoff({ metadata: handoffTaskMetadata(env) })).toMatchObject({
      envelope: env,
      originBotId: 'a',
      returnTo: { profileId: 'a', sessionId: 's' },
    });
    expect(readTaskHandoff({ metadata: { delegatedFromBotId: 'old' } })).toEqual({
      envelope: null,
      originBotId: 'old',
      returnTo: null,
    });
    expect(readTaskHandoff({})).toEqual({ envelope: null, originBotId: null, returnTo: null });
  });

  it('maps message_agent fields and builds a hidden return notice', () => {
    const env = envelopeFromMessageAgent({
      deliveryId: 'd1',
      fromProfileId: 'x',
      fromSessionId: 's',
    });
    expect(env).toMatchObject({ kind: 'message', handoffId: 'd1' });
    const notice = buildHandoffReturnNotice({
      ref: { handoffId: 'h1', taskId: 't1', targetProfileId: 'p', status: 'completed' },
      botName: 'Dev',
      title: 'Fix it',
      language: 'zh',
    });
    expect(notice.submissionId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-a[0-9a-f]{3}-[0-9a-f]{12}$/
    );
    expect(notice.submissionId).toBe(handoffReturnSubmissionId('h1'));
    expect(handoffReturnSubmissionId('h2')).not.toBe(notice.submissionId);
    expect(extractHandoffReturn(notice.text)?.taskId).toBe('t1');
    expect(userMessageDisplayText(notice.text, '', 'zh')).toBe('Dev 完成了你转交的任务：Fix it');
    expect(appendHandoffHeader('a', env).split('\n')).toHaveLength(2);
  });

  it('claims a return once', () => {
    const storage = memoryStorage();
    expect(isHandoffReturned(storage, 'h1')).toBe(false);
    expect(markHandoffReturned(storage, 'h1')).toBe(true);
    expect(markHandoffReturned(storage, 'h1')).toBe(false);
    expect(isHandoffReturned(storage, 'h1')).toBe(true);
  });
});
