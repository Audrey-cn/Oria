import { randomUUID } from 'node:crypto';
import type { IdGenerator } from '@oria/agent-core';

export class UuidIdGenerator implements IdGenerator {
  next(scope: string): string {
    return `${scope}_${randomUUID()}`;
  }
}
