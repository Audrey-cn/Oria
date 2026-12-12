import { describe, expect, it } from 'vitest';
import { deriveCapabilitySnapshot } from '@electron/modules/app-protocol/capabilities';

describe('product capability snapshot', () => {
  it('exposes only operations backed by an available runtime', () => {
    const snapshot = deriveCapabilitySnapshot(
      {
        appServerRunning: false,
        pluginRegistryAvailable: false,
        mcpAvailable: false,
        automationAvailable: true,
        subagentAvailable: true,
        voiceInputSupported: false,
      },
      '2026-08-01T08:00:00.000Z'
    );

    expect(snapshot.schemaVersion).toBe(1);
    expect(snapshot.generatedAt).toBe('2026-08-01T08:00:00.000Z');
    expect(snapshot.entries.map((entry) => entry.id)).toHaveLength(
      new Set(snapshot.entries.map((entry) => entry.id)).size
    );
    expect(snapshot.entries.find((entry) => entry.id === 'plugins')).toMatchObject({
      availability: 'unavailable',
      supportedActions: [],
    });
    expect(snapshot.entries.find((entry) => entry.id === 'mcp')).toMatchObject({
      availability: 'unavailable',
      supportedActions: [],
    });
    expect(snapshot.entries.find((entry) => entry.id === 'automations')).toMatchObject({
      availability: 'limited',
      supportedActions: expect.arrayContaining(['list', 'run']),
    });
    expect(snapshot.entries.find((entry) => entry.id === 'buddy-subagents')).toMatchObject({
      availability: 'limited',
      supportedActions: expect.arrayContaining(['list', 'open-child-thread']),
    });
    expect(snapshot.entries.find((entry) => entry.id === 'voice-input')).toMatchObject({
      availability: 'unavailable',
      supportedActions: [],
    });
  });
});
