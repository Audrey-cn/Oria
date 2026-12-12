import { describe, expect, it } from 'vitest';
import {
  buildAutomationAuthorizationGrantRequest,
  createInitialAutomationAuthorizationUiState,
  reduceAutomationAuthorizationUiState,
  resolveAutomationAuthorizationPort,
  type AutomationAuthorizationSnapshot,
} from '../../src/features/automation-management/model/unattended-authorization';

const unavailableSnapshot: AutomationAuthorizationSnapshot = {
  state: 'unavailable',
  availableCapabilities: [],
  grantedCapabilityIds: [],
  grants: [],
  revocationTargets: [],
};

const disabledSnapshot: AutomationAuthorizationSnapshot = {
  state: 'disabled',
  projectId: 'project-1',
  projectName: 'New CC',
  workspaceRoot: '/workspace/new-cc',
  availableCapabilities: [
    {
      id: 'automation-1:agent-prompt',
      label: 'Daily review',
      description: 'Run this scheduled Agent prompt.',
      automationId: 'automation-1',
      capability: 'agent-prompt',
    },
  ],
  grantedCapabilityIds: [],
  grants: [],
  revocationTargets: [],
};

const activeSnapshot: AutomationAuthorizationSnapshot = {
  ...disabledSnapshot,
  state: 'active',
  grantedCapabilityIds: ['automation-1:agent-prompt'],
  grants: [
    {
      grantId: 'grant-1',
      capabilityIds: ['automation-1:agent-prompt'],
      grantedAt: '2026-08-02T01:00:00.000Z',
      expiresAt: '2026-08-03T01:00:00.000Z',
    },
  ],
  revocationTargets: [{ id: 'grant-1', label: 'Read workspace', grantIds: ['grant-1'] }],
};

describe('automation unattended authorization model', () => {
  it('fails closed when the optional runtime API is absent or malformed', () => {
    expect(resolveAutomationAuthorizationPort(undefined)).toBeNull();
    expect(resolveAutomationAuthorizationPort({})).toBeNull();
    expect(
      resolveAutomationAuthorizationPort({ read: () => Promise.resolve(unavailableSnapshot) })
    ).toBeNull();
  });

  it('accepts only the complete structural port contract', () => {
    const port = {
      read: async () => disabledSnapshot,
      preview: async () => [],
      grant: async () => activeSnapshot,
      revoke: async () => disabledSnapshot,
    };

    expect(resolveAutomationAuthorizationPort(port)).toBe(port);
  });

  it('starts unavailable and ignores duplicate mutation starts while busy', () => {
    const initial = createInitialAutomationAuthorizationUiState();
    expect(initial.snapshot).toEqual(unavailableSnapshot);

    const granting = reduceAutomationAuthorizationUiState(initial, { type: 'grant-started' });
    expect(granting.busy).toBe('grant');
    expect(reduceAutomationAuthorizationUiState(granting, { type: 'revoke-started' })).toBe(
      granting
    );
  });

  it('keeps the backend snapshot unchanged until grant or revoke succeeds', () => {
    const loaded = reduceAutomationAuthorizationUiState(
      createInitialAutomationAuthorizationUiState(),
      {
        type: 'load-succeeded',
        snapshot: disabledSnapshot,
      }
    );
    const granting = reduceAutomationAuthorizationUiState(loaded, { type: 'grant-started' });

    expect(granting.snapshot).toBe(disabledSnapshot);
    const granted = reduceAutomationAuthorizationUiState(granting, {
      type: 'grant-succeeded',
      snapshot: activeSnapshot,
    });
    expect(granted.snapshot).toBe(activeSnapshot);

    const revoking = reduceAutomationAuthorizationUiState(granted, { type: 'revoke-started' });
    expect(revoking.snapshot).toBe(activeSnapshot);
    const revoked = reduceAutomationAuthorizationUiState(revoking, {
      type: 'revoke-succeeded',
      snapshot: disabledSnapshot,
    });
    expect(revoked.snapshot).toBe(disabledSnapshot);
  });

  it('computes required expiry without sending renderer-owned project authority', () => {
    const request = buildAutomationAuthorizationGrantRequest({
      capabilityIds: ['automation-1:agent-prompt'],
      expiryHours: 24,
      nowMs: Date.parse('2026-08-02T02:00:00.000Z'),
    });

    expect(request).toEqual({
      capabilityIds: ['automation-1:agent-prompt'],
      expiresAt: '2026-08-03T02:00:00.000Z',
    });
    expect(request).not.toHaveProperty('projectId');
    expect(request).not.toHaveProperty('workspaceRoot');
  });

  it('rejects missing and over-30-day expiry instead of widening backend authority', () => {
    const build = (expiryHours: number) =>
      buildAutomationAuthorizationGrantRequest({
        capabilityIds: ['automation-1:agent-prompt'],
        expiryHours,
        nowMs: Date.parse('2026-08-02T02:00:00.000Z'),
      });

    expect(() => build(0)).toThrow('Authorization expiry must be between 1 and 720 hours.');
    expect(() => build(721)).toThrow('Authorization expiry must be between 1 and 720 hours.');
  });

  it('retains backend truth and exposes literal errors after failed operations', () => {
    const loaded = reduceAutomationAuthorizationUiState(
      createInitialAutomationAuthorizationUiState(),
      {
        type: 'load-succeeded',
        snapshot: activeSnapshot,
      }
    );
    const revoking = reduceAutomationAuthorizationUiState(loaded, { type: 'revoke-started' });
    const failed = reduceAutomationAuthorizationUiState(revoking, {
      type: 'revoke-failed',
      error: 'The grant could not be revoked.',
    });

    expect(failed.snapshot).toBe(activeSnapshot);
    expect(failed.busy).toBeNull();
    expect(failed.error).toBe('The grant could not be revoked.');
  });

  it('distinguishes an authorization read failure from an unavailable runtime', () => {
    const failed = reduceAutomationAuthorizationUiState(
      createInitialAutomationAuthorizationUiState(),
      {
        type: 'load-failed',
        error: 'The authorization service could not be reached.',
      }
    );

    expect(failed.snapshot.state).toBe('error');
    expect(failed.snapshot.error).toBe('The authorization service could not be reached.');
    expect(failed.error).toBe('The authorization service could not be reached.');
  });
});
