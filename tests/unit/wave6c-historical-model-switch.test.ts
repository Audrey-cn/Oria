import { describe, expect, it } from 'vitest';

import { resolveComposerModelAuthority } from '../../src/modules/oria-shell/model/oriaCoreModelCatalog';

describe('Wave 6C: historical session composer model authority', () => {
  it('preserves sessionId and null default profile even when activeProfile is a named profile', () => {
    const authority = resolveComposerModelAuthority({
      hasDraft: false,
      draftProfile: null,
      activeSession: { publicSessionId: 'hist-session-1', profile: null },
      activeProfile: 'research-partner',
    });

    expect(authority).toEqual({
      profile: null,
      sessionId: 'hist-session-1',
    });
  });

  it('preserves sessionId and named profile for a historical session owned by a named profile', () => {
    const authority = resolveComposerModelAuthority({
      hasDraft: false,
      draftProfile: null,
      activeSession: { publicSessionId: 'hist-session-2', profile: 'work' },
      activeProfile: 'research-partner',
    });

    expect(authority).toEqual({
      profile: 'work',
      sessionId: 'hist-session-2',
    });
  });

  it('clears sessionId and uses draftProfile when a new-conversation draft is active', () => {
    const authority = resolveComposerModelAuthority({
      hasDraft: true,
      draftProfile: 'research-partner',
      activeSession: { publicSessionId: 'hist-session-1', profile: null },
      activeProfile: 'work',
    });

    expect(authority).toEqual({
      profile: 'research-partner',
      sessionId: null,
    });
  });

  it('falls back to activeProfile with null sessionId when no session or draft is active', () => {
    const authority = resolveComposerModelAuthority({
      hasDraft: false,
      draftProfile: null,
      activeSession: null,
      activeProfile: 'research-partner',
    });

    expect(authority).toEqual({
      profile: 'research-partner',
      sessionId: null,
    });
  });
});
