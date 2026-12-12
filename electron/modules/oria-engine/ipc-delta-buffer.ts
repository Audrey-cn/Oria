import type { OriaCoreHostEvent } from './service-types';

const STREAM_DELTAS = new Set(['message.delta', 'reasoning.delta', 'thinking.delta']);
const MAX_FRAMES = 64;
const MAX_TEXT_UNITS = 32 * 1024;

// A single contiguous run keeps the transport bounded even across many sessions.
// Preserve individual frames for replay cursors, segment offsets and rendered text.
export function createOriaCoreIpcDeltaBuffer(
  send: (payload: OriaCoreHostEvent | OriaCoreHostEvent[]) => void
) {
  let frames: OriaCoreHostEvent[] = [];
  let textUnits = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function flush(sessionId?: string) {
    if (!frames.length || (sessionId !== undefined && frames[0].session_id !== sessionId)) return;
    clearTimeout(timer);
    timer = undefined;
    const batch = frames;
    frames = [];
    textUnits = 0;
    send(batch.length === 1 ? batch[0] : batch);
  }

  function push(event: OriaCoreHostEvent) {
    const first = frames[0];
    if (first && first.session_id !== event.session_id) flush();
    const payload = event.payload as { text?: unknown; rendered?: unknown } | null;
    if (!event.session_id || !STREAM_DELTAS.has(event.type) || typeof payload?.text !== 'string') {
      flush();
      send(event);
      return;
    }

    const size =
      payload.text.length + (typeof payload.rendered === 'string' ? payload.rendered.length : 0);
    if (textUnits + size > MAX_TEXT_UNITS) flush();
    if (size >= MAX_TEXT_UNITS) {
      send(event);
      return;
    }
    frames.push(event);
    textUnits += size;
    if (frames.length === MAX_FRAMES) flush();
    else if (!timer) timer = setTimeout(flush, 16);
  }

  return { push, flush };
}
