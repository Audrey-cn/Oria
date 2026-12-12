import { describe, expect, it } from 'vitest';
import { oriaCoreModelCenterAuthority } from '../../src/features/model-management/ui/OriaCoreModelCenterHelpers';

describe('model center session authority', () => {
  it('scopes an active session only to the exactly matching selected Profile', () => {
    const activeSession = {
      publicSessionId: 'public-qa',
      storedSessionId: 'durable-qa',
      profile: 'qa',
    };

    expect(oriaCoreModelCenterAuthority('qa', activeSession)).toEqual({
      profile: 'qa',
      sessionId: 'public-qa',
    });
    expect(oriaCoreModelCenterAuthority('compliance', activeSession)).toEqual({
      profile: 'compliance',
      sessionId: null,
    });
    expect(oriaCoreModelCenterAuthority(null, activeSession)).toEqual({
      profile: null,
      sessionId: null,
    });
  });
});
