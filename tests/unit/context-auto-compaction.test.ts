import { describe, it, expect } from 'vitest';
import { decideAutoCompaction } from '@electron/modules/context-engine/context-utils';

describe('decideAutoCompaction — single source of truth for thresholds', () => {
  it('does not compact under the warning threshold', () => {
    expect(decideAutoCompaction('normal')).toBeNull();
  });

  it('uses a cheap extractive pass at the warning threshold (>=70%)', () => {
    expect(decideAutoCompaction('warning')).toEqual({
      reason: 'warning-threshold',
      strategy: 'extractive',
      keepRecentMessages: 12,
    });
  });

  it('forces an LLM-assisted pass and trims the window at critical (>=85%)', () => {
    expect(decideAutoCompaction('critical')).toEqual({
      reason: 'force-threshold',
      strategy: 'hybrid',
      keepRecentMessages: 6,
    });
  });

  it('treats over-limit the same as critical', () => {
    expect(decideAutoCompaction('over-limit')).toEqual({
      reason: 'force-threshold',
      strategy: 'hybrid',
      keepRecentMessages: 6,
    });
  });
});
