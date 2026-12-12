import { describe, expect, it } from 'vitest';
import { assertDmgBudget, MAX_DMG_BYTES } from '../../tools/package-size-budgets.mjs';
describe('complete offline runtime DMG budget', () => {
  it('accepts the limit and hard-fails above it', () => {
    expect(MAX_DMG_BYTES).toBe(370_000_000);
    expect(() => assertDmgBudget(MAX_DMG_BYTES)).not.toThrow();
    expect(() => assertDmgBudget(MAX_DMG_BYTES + 1)).toThrow(/exceeds 370000000/);
    expect(() => assertDmgBudget(NaN)).toThrow(/Invalid/);
  });
});
