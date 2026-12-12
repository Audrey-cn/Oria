import { describe, expect, it } from 'vitest';
import {
  SOFT_STEER_QUIET_MS,
  acknowledgeSteerMessages,
  coalesceSteerMessages,
  enqueueSteerMessage,
} from '../../src/modules/bot-shell/model/softSteerQueue';
import type { BotAttachment } from '../../src/modules/bot-shell/model/botAttachments';

const message = (text: string, attachments: BotAttachment[] = []) => ({ text, attachments });
const notes: BotAttachment = { id: 'notes', kind: 'file', name: 'notes.md' };

describe('soft steer queue', () => {
  it('keeps a single follow-up as ordinary user text and skips empty inputs', () => {
    expect(coalesceSteerMessages([])).toEqual(message(''));
    expect(coalesceSteerMessages([message(' '), message('  Keep the draft.  ')])).toEqual(
      message('Keep the draft.')
    );
    expect(coalesceSteerMessages([message('', [notes])])).toEqual(message('', [notes]));
  });

  it('coalesces a burst into one ordered prompt with multiline guidance and attachments', () => {
    const payload = coalesceSteerMessages([
      message('Keep the draft.\nPreserve the citations.'),
      message('', [notes]),
      message('Then focus on the conclusion.'),
    ]);
    expect(payload).toEqual(
      message(
        'Follow-up guidance in the order sent:\n\n' +
          'Follow-up 1\nKeep the draft.\nPreserve the citations.\n\n' +
          'Follow-up 2\nAttachment: "notes.md"\n\n' +
          'Follow-up 3\nThen focus on the conclusion.',
        [notes]
      )
    );
  });

  it('keeps repeated guidance and extends the quiet window from the latest send', () => {
    const first = enqueueSteerMessage(undefined, message('Add examples.'), 10);
    const second = enqueueSteerMessage(first, message('Add examples.'), 40);
    expect(first.pendingSteerMessages).toEqual([message('Add examples.')]);
    expect(second.pendingSteerMessages).toEqual([
      message('Add examples.'),
      message('Add examples.'),
    ]);
    expect(second.quietUntil).toBe(40 + SOFT_STEER_QUIET_MS);
    expect(enqueueSteerMessage(second, message('  '), 50)).toBe(second);
  });

  it('acknowledges the dispatched prefix while retaining arrivals during dispatch', () => {
    const first = enqueueSteerMessage(undefined, message('First'), 10);
    const pending = enqueueSteerMessage(first, message('Second'), 20);
    const remainder = acknowledgeSteerMessages(pending, first.pendingSteerMessages);
    expect(remainder.pendingSteerMessages).toEqual([message('Second')]);
    expect(remainder.quietUntil).toBe(pending.quietUntil);
  });

  it('ignores stale acknowledgements after a hard stop and a new submission', () => {
    const old = enqueueSteerMessage(undefined, message('Same text'), 10);
    const restarted = enqueueSteerMessage(undefined, message('Same text'), 30);
    expect(acknowledgeSteerMessages(restarted, old.pendingSteerMessages)).toBe(restarted);
    expect(
      acknowledgeSteerMessages(restarted, restarted.pendingSteerMessages).pendingSteerMessages
    ).toEqual([]);
  });
});
