import { z } from 'zod';

import { historyMessage, runtimeProfile } from './service-parsers';

const rowId = z.number().int().positive();
const count = z.number().int().nonnegative();
const identity = { session_id: z.string().min(1), profile: z.string().min(1) };
const timelineResponse = z.object({
  ...identity,
  entries: z
    .array(z.object({ row_id: rowId, preview: z.string().max(240), timestamp: z.number() }))
    .max(100),
  pagination: z.object({
    after_row_id: count,
    has_more: z.boolean(),
    next_cursor: rowId.nullable(),
  }),
});
const anchoredResponse = z.object({
  ...identity,
  messages: z.array(z.object({ id: rowId }).passthrough()).max(100),
  pagination: z.object({ row_id: rowId, has_older: z.boolean(), has_newer: z.boolean() }),
});

export function parseHistoryTimeline(payload: unknown, profile: string | null, afterRowId: number) {
  const result = timelineResponse.parse(payload);
  const { after_row_id, has_more, next_cursor } = result.pagination;
  if (
    result.profile !== runtimeProfile(profile) ||
    after_row_id !== afterRowId ||
    has_more !== (next_cursor !== null) ||
    (next_cursor !== null && next_cursor <= afterRowId)
  ) {
    throw new Error('Oria Core returned a mismatched history timeline');
  }
  return {
    entries: result.entries.map((entry) => ({
      rowId: entry.row_id,
      preview: entry.preview,
      timestamp: new Date(entry.timestamp * 1000).toISOString(),
    })),
    nextCursor: next_cursor,
  };
}

export function parseAnchoredHistory(
  payload: unknown,
  profile: string | null,
  anchorRowId: number
) {
  const result = anchoredResponse.parse(payload);
  if (
    result.profile !== runtimeProfile(profile) ||
    result.pagination.row_id !== anchorRowId ||
    result.messages[0]?.id !== anchorRowId
  ) {
    throw new Error('Oria Core returned a mismatched history anchor');
  }
  return {
    messages: result.messages
      .filter((entry) => entry.display_kind !== 'hidden')
      .flatMap((entry) => {
        const message = historyMessage({
          ...entry,
          row_id: entry.id,
          content: entry.display_content ?? entry.content,
          name: entry.tool_name ?? entry.name,
        });
        return message ? [message] : [];
      }),
    hasOlder: result.pagination.has_older,
    hasNewer: result.pagination.has_newer,
  };
}
