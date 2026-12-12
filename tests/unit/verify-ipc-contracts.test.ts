import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { collectMainChannelDiscovery } from '../../tools/verify-ipc-contracts.mjs';

describe('verify-ipc-contracts main handler discovery', () => {
  it('discovers ch-wrapped invoke and send handlers without losing their kinds', () => {
    const fixture = path.resolve(__dirname, '../fixtures/verify-ipc-contracts/main-channels.ts');
    const { channels } = collectMainChannelDiscovery([fixture]);
    expect(channels.get('fixture:wrapped-handle')).toEqual([
      { kind: 'handle', file: expect.any(String) },
    ]);
    expect(channels.get('fixture:wrapped-on')).toEqual([{ kind: 'on', file: expect.any(String) }]);
  });

  it('recognizes literal, fixed constant, and Hermes object-constant handlers', () => {
    const fixture = path.resolve(__dirname, '../fixtures/verify-ipc-contracts/main-channels.ts');
    const discovery = collectMainChannelDiscovery([fixture]);
    const { channels } = discovery;

    expect(channels.get('fixture:string')).toEqual([{ kind: 'handle', file: expect.any(String) }]);
    expect(channels.get('fixture:fixed')).toEqual([{ kind: 'handle', file: expect.any(String) }]);
    expect(channels.get('oria-engine:read-window-below')).toEqual([
      { kind: 'handle', file: expect.any(String) },
    ]);
    expect(discovery.unresolvedObjectChannels).toEqual([
      expect.objectContaining({
        objectName: 'ORIA_CORE_RUNTIME_CHANNELS',
        property: 'readWindowBelwo',
      }),
      expect.objectContaining({ objectName: 'OTHER_CHANNELS', property: 'readWindowBelow' }),
    ]);
  });
});
