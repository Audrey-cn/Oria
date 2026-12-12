import type { Clock } from '@oria/agent-core';

export class SystemClock implements Clock {
  nowIso(): string {
    return new Date().toISOString();
  }
}
