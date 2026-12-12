/**
 * Build the `{ count, titles }` active-work report the renderer sends to
 * main for OS-level surfaces. Ported from the official Hermes Desktop
 * `store/active-work.ts`: untitled sessions contribute a count only.
 */
export interface ActiveWorkReport {
  count: number;
  titles: string[];
}

export function buildActiveWorkReport(
  sessions: Array<{ id: string; title: string }>,
  respondingSessionIds: ReadonlySet<string>
): ActiveWorkReport {
  const titleById = new Map(sessions.map((session) => [session.id, session.title?.trim() ?? '']));
  const titles = [...respondingSessionIds].map((id) => titleById.get(id) ?? '').filter(Boolean);

  return { count: respondingSessionIds.size, titles };
}
