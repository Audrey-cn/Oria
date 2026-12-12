import { describe, expect, it, vi } from 'vitest';
import {
  createSessionSingleFlight,
  type SessionCreationFlight,
} from '../../src/modules/chat-shell/hooks/useSessionMutations';

describe('session creation single-flight', () => {
  it('coalesces concurrent new-chat requests and releases the gate after completion', async () => {
    let resolveFirst!: (value: string) => void;
    const firstTask = new Promise<string>((resolve) => {
      resolveFirst = resolve;
    });
    const create = vi.fn().mockReturnValueOnce(firstTask).mockResolvedValueOnce('session-2');
    const flight: SessionCreationFlight = { current: null };

    const first = createSessionSingleFlight(flight, create);
    const duplicate = createSessionSingleFlight(flight, create);

    expect(duplicate).toBe(first);
    expect(create).toHaveBeenCalledTimes(1);

    resolveFirst('session-1');
    await expect(first).resolves.toBe('session-1');

    await expect(createSessionSingleFlight(flight, create)).resolves.toBe('session-2');
    expect(create).toHaveBeenCalledTimes(2);
  });
});
