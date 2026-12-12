import { describe, expect, it } from 'vitest';
import { createTurnMessageIds } from '../../src/features/session-management';

describe('createTurnMessageIds', () => {
  it('allocates one assistant id alongside the persisted user id', () => {
    const ids = createTurnMessageIds('user-canonical');

    expect(ids.user).toBe('user-canonical');
    expect(ids.assistant).toEqual(expect.any(String));
    expect(ids.assistant).not.toBe(ids.user);
  });
});
