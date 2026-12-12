import type { BotAttachment } from './botAttachments';

export const SOFT_STEER_QUIET_MS = 180;

export interface SteerMessage {
  text: string;
  attachments: readonly BotAttachment[];
}

export interface SoftSteerQueue {
  pendingSteerMessages: readonly SteerMessage[];
  quietUntil: number;
}

export function enqueueSteerMessage(
  queue: SoftSteerQueue | undefined,
  message: SteerMessage,
  now: number
): SoftSteerQueue {
  const text = message.text.trim();
  if (!text && !message.attachments.length)
    return queue ?? { pendingSteerMessages: [], quietUntil: now };
  return {
    pendingSteerMessages: [
      ...(queue?.pendingSteerMessages ?? []),
      { text, attachments: [...message.attachments] },
    ],
    quietUntil: now + SOFT_STEER_QUIET_MS,
  };
}

/** Keep message order and boundaries, including repeated or attachment-only guidance. */
export function coalesceSteerMessages(items: readonly SteerMessage[]): SteerMessage {
  const messages = items.filter((item) => item.text.trim() || item.attachments.length);
  const attachments = messages.flatMap((item) => item.attachments);
  if (messages.length <= 1) return { text: messages[0]?.text.trim() ?? '', attachments };
  return {
    text: [
      'Follow-up guidance in the order sent:',
      ...messages.map(({ text, attachments }, index) =>
        [
          'Follow-up ' + (index + 1),
          text.trim(),
          ...attachments.map(({ name }) => 'Attachment: ' + JSON.stringify(name)),
        ]
          .filter(Boolean)
          .join('\n')
      ),
    ].join('\n\n'),
    attachments,
  };
}

/** Acknowledge the dispatched prefix and preserve messages added during the handoff. */
export function acknowledgeSteerMessages(
  queue: SoftSteerQueue,
  batch: readonly SteerMessage[]
): SoftSteerQueue {
  if (!batch.every((item, index) => queue.pendingSteerMessages[index] === item)) return queue;
  return { ...queue, pendingSteerMessages: queue.pendingSteerMessages.slice(batch.length) };
}
