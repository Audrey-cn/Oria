import { describe, expect, it } from 'vitest';
import {
  InMemoryPermissionGrantStore,
  matchGrant,
} from '@electron/modules/execution-policy/permission-grants';
import { validateUnattendedGrant } from '@electron/modules/execution-policy/unattended-policy';

const request = (overrides: Record<string, unknown> = {}) => ({
  requestId: 'request-1',
  sessionId: 'A',
  runId: 'run-1',
  toolCallId: 'tool-1',
  surface: 'shell',
  action: 'execute',
  targets: [{ kind: 'command', value: 'ps', normalizedValue: 'ps' }],
  source: 'interactive',
  environment: 'local',
  runMode: 'standard',
  workspaceRoot: '/workspace/project',
  projectId: 'project-1',
  ruleKey: 'shell:ps',
  policyVersion: '1',
  policyFingerprint: 'policy-1',
  networkOrigins: [],
  ...overrides,
});

const grant = (overrides: Record<string, unknown> = {}) => ({
  id: 'grant-1',
  scope: 'unattended',
  projectId: 'project-1',
  workspaceRoot: '/workspace/project',
  surfaces: ['shell'],
  ruleKey: 'shell:ps',
  targetKeys: ['command:ps'],
  networkOrigins: [],
  createdBy: 'user-1',
  grantedAt: '2026-08-04T00:00:00.000Z',
  expiresAt: '2030-08-04T00:00:00.000Z',
  policyVersion: '1',
  policyFingerprint: 'policy-1',
  ...overrides,
});

describe('permission grants', () => {
  it('matches a session grant only inside the owning session and normalized rule', async () => {
    const store = new InMemoryPermissionGrantStore();
    const saved = await store.createGrant(
      grant({ scope: 'session', sessionId: 'A', runId: 'run-1' })
    );

    expect(await store.match(request())).toEqual(saved);
    expect(await store.match(request({ runId: 'run-2' }))).toBeNull();
    expect(await store.match(request({ sessionId: 'B' }))).toBeNull();
  });

  it('consumes a once grant atomically', async () => {
    const store = new InMemoryPermissionGrantStore();
    await store.createGrant(grant({ scope: 'once', requestId: 'request-1', toolCallId: 'tool-1' }));

    expect(await matchGrant(store, request({ requestId: 'request-2' }))).toBeNull();
    const matches = await Promise.all([matchGrant(store, request()), matchGrant(store, request())]);
    expect(matches.filter(Boolean)).toHaveLength(1);
    expect(await matchGrant(store, request({ requestId: 'request-2' }))).toBeNull();
  });

  it('rejects an unattended grant after project, target, expiry, revocation, or fingerprint mismatch', () => {
    expect(validateUnattendedGrant(grant(), request({ projectId: 'other' }))).toMatchObject({
      valid: false,
    });
    expect(
      validateUnattendedGrant(grant({ expiresAt: '2000-01-01T00:00:00.000Z' }), request())
    ).toMatchObject({ valid: false, ruleId: 'grant.expired' });
    expect(
      validateUnattendedGrant(
        grant(),
        request({ targets: [{ kind: 'command', value: 'curl', normalizedValue: 'curl' }] })
      )
    ).toEqual(expect.objectContaining({ valid: false }));
    expect(
      validateUnattendedGrant(grant({ revokedAt: '2026-08-04T00:00:00.000Z' }), request())
    ).toEqual(expect.objectContaining({ valid: false, ruleId: 'grant.revoked' }));
    expect(validateUnattendedGrant(grant(), request({ policyFingerprint: 'other' }))).toEqual(
      expect.objectContaining({ valid: false, ruleId: 'grant.policy-fingerprint' })
    );
  });

  it('fails closed for each missing unattended invariant and requires exact target/origin sets', () => {
    for (const invalidGrant of [
      grant({ projectId: '' }),
      grant({ workspaceRoot: 'relative/root' }),
      grant({ expiresAt: undefined }),
      grant({ expiresAt: '2000-01-01T00:00:00.000Z' }),
      grant({ policyVersion: '' }),
      grant({ policyFingerprint: '' }),
      grant({ targetKeys: [] }),
    ]) {
      expect(validateUnattendedGrant(invalidGrant, request())).toMatchObject({ valid: false });
    }
    expect(validateUnattendedGrant(grant(), request({ workspaceRoot: undefined }))).toMatchObject({
      valid: false,
    });
    expect(
      validateUnattendedGrant(grant({ targetKeys: ['command:ps', 'command:whoami'] }), request())
    ).toMatchObject({ valid: false });
    expect(
      validateUnattendedGrant(
        grant({ surfaces: ['browser'], networkOrigins: ['https://example.com'] }),
        request({ surface: 'browser', networkOrigins: [] })
      )
    ).toMatchObject({ valid: false });
    expect(
      validateUnattendedGrant(
        grant({ surfaces: ['browser'], networkOrigins: ['https://example.com'] }),
        request({ surface: 'browser', networkOrigins: ['https://other.example'] })
      )
    ).toMatchObject({ valid: false });
  });

  it('uses only Task 1 normalized target values and rejects duplicate grant ids', async () => {
    const store = new InMemoryPermissionGrantStore();
    await store.createGrant(grant());
    await expect(store.createGrant(grant())).rejects.toThrow(/already exists/i);
    expect(
      await store.match(
        request({ targets: [{ kind: 'command', value: 'ps', normalizedValue: '' }] })
      )
    ).toBeNull();
  });

  it('requires explicit exact origin facts for unattended shell requests too', () => {
    const shellGrant = grant({ networkOrigins: ['https://example.com'] });
    expect(validateUnattendedGrant(shellGrant, request())).toMatchObject({ valid: false });
    expect(validateUnattendedGrant(shellGrant, request({ networkOrigins: [] }))).toMatchObject({
      valid: false,
    });
    expect(
      validateUnattendedGrant(shellGrant, request({ networkOrigins: ['https://other.example'] }))
    ).toMatchObject({ valid: false });
    expect(
      validateUnattendedGrant(shellGrant, request({ networkOrigins: ['https://example.com'] }))
    ).toEqual({ valid: true });
    expect(
      validateUnattendedGrant(grant({ networkOrigins: [] }), request({ networkOrigins: [] }))
    ).toEqual({
      valid: true,
    });
  });

  it.each(['once', 'session', 'always'] as const)(
    'requires an exact normalized target set for %s grants',
    async (scope) => {
      const store = new InMemoryPermissionGrantStore();
      const identity =
        scope === 'once'
          ? { requestId: 'request-1', toolCallId: 'tool-1' }
          : scope === 'session'
            ? { sessionId: 'A', runId: 'run-1' }
            : {};
      await store.createGrant(
        grant({
          id: `exact-${scope}`,
          scope,
          targetKeys: ['command:ps', 'tool:shell.run'],
          ...identity,
        })
      );

      expect(await store.match(request())).toBeNull();
      expect(
        await store.match(
          request({
            targets: [
              { kind: 'command', value: 'ps', normalizedValue: 'ps' },
              { kind: 'tool', value: 'shell.run', normalizedValue: 'shell.run' },
              { kind: 'path', value: '/tmp', normalizedValue: '/tmp' },
            ],
          })
        )
      ).toBeNull();
    }
  );

  it.each(['once', 'session', 'always'] as const)(
    'rejects an empty normalized target set for %s grants',
    async (scope) => {
      const identity =
        scope === 'once'
          ? { requestId: 'request-1', toolCallId: 'tool-1' }
          : scope === 'session'
            ? { sessionId: 'A', runId: 'run-1' }
            : {};
      await expect(
        new InMemoryPermissionGrantStore().createGrant(
          grant({ id: `empty-${scope}`, scope, targetKeys: [], ...identity })
        )
      ).rejects.toThrow(/invalid permission grant/i);
    }
  );
});
