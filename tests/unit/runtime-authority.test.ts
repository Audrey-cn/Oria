import { describe, expect, it } from 'vitest';

import { resolveRuntimeAuthority } from '../../electron/shared/runtime-authority';

describe('runtime authority', () => {
  it('defaults to Hermes and makes legacy use explicit', () => {
    expect(resolveRuntimeAuthority({ env: {}, isPackaged: false })).toBe('oriaCore');
    expect(
      resolveRuntimeAuthority({
        env: { NEW_CC_RUNTIME_AUTHORITY: 'legacy-dev' },
        isPackaged: false,
      })
    ).toBe('legacy-dev');
    expect(() =>
      resolveRuntimeAuthority({
        env: { NEW_CC_RUNTIME_AUTHORITY: 'legacy-dev' },
        isPackaged: true,
      })
    ).toThrow(/packaged/i);
    expect(() =>
      resolveRuntimeAuthority({
        env: { NEW_CC_RUNTIME_AUTHORITY: 'anything-else' },
        isPackaged: false,
      })
    ).toThrow(/authority/i);
  });
});
