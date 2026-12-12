import { describe, expect, it } from 'vitest';

import { createAuthorizedExecutionAuthority } from '@electron/modules/execution-policy';

const claims = {
  requestId: 'request-1',
  toolCallId: 'call-1',
  runId: 'run-1',
  normalizedRuleKey: 'risk.network-access',
  policyFingerprint: 'policy-v1:free',
  requestFingerprint: 'request-fingerprint-1',
};

describe('AuthorizedExecution authority isolation', () => {
  it('accepts only opaque tokens minted by the paired issuer', () => {
    const production = createAuthorizedExecutionAuthority();
    const attacker = createAuthorizedExecutionAuthority();
    const valid = production.issuer.issue(claims);
    const forged = attacker.issuer.issue(claims);

    expect(production.verifier.verify(valid, claims)).toBe(true);
    expect(production.verifier.verify(forged, claims)).toBe(false);
    expect(production.verifier.verify({} as never, claims)).toBe(false);
    expect(JSON.stringify(valid)).toBe('{}');
  });

  it.each([
    ['requestId', 'request-2'],
    ['toolCallId', 'call-2'],
    ['runId', 'run-2'],
    ['normalizedRuleKey', 'risk.safe'],
    ['policyFingerprint', 'policy-v2:free'],
    ['requestFingerprint', 'request-fingerprint-2'],
  ] as const)('rejects a mismatched %s binding', (key, value) => {
    const authority = createAuthorizedExecutionAuthority();
    const token = authority.issuer.issue(claims);

    expect(authority.verifier.verify(token, { ...claims, [key]: value })).toBe(false);
  });

  it('atomically consumes a token once and replaces it with an exact-bound receipt', () => {
    const authority = createAuthorizedExecutionAuthority();
    const token = authority.issuer.issue(claims);

    const receipt = authority.verifier.consume(token, claims);

    expect(receipt).toBeDefined();
    expect(authority.verifier.verify(token, claims)).toBe(false);
    expect(authority.verifier.consume(token, claims)).toBeUndefined();
    expect(authority.verifier.verifyReceipt(receipt, claims)).toBe(true);
    expect(
      authority.verifier.verifyReceipt(receipt, { ...claims, toolCallId: 'replayed-call' })
    ).toBe(false);
    expect(JSON.stringify(receipt)).toBe('{}');
  });

  it('rejects a receipt created by another authority', () => {
    const production = createAuthorizedExecutionAuthority();
    const unrelated = createAuthorizedExecutionAuthority();
    const token = unrelated.issuer.issue(claims);
    const receipt = unrelated.verifier.consume(token, claims);

    expect(production.verifier.verifyReceipt(receipt, claims)).toBe(false);
  });

  it('consumes a receipt once against the actual request fingerprint', () => {
    const authority = createAuthorizedExecutionAuthority();
    const receipt = authority.verifier.consume(authority.issuer.issue(claims), claims);

    expect(authority.verifier.consumeReceipt(receipt, claims)).toBe(true);
    expect(authority.verifier.consumeReceipt(receipt, claims)).toBe(false);
  });

  it('verifies the full parent request before deriving single-use fan-out receipts', () => {
    const authority = createAuthorizedExecutionAuthority();
    const receipt = authority.verifier.consume(authority.issuer.issue(claims), claims);

    expect(
      authority.verifier.deriveReceipts(
        receipt,
        { ...claims, requestFingerprint: 'substituted-parent' },
        ['child-a']
      )
    ).toBeUndefined();
    const children = authority.verifier.deriveReceipts(
      receipt,
      claims,
      ['child-a', 'child-b']
    );

    expect(children).toHaveLength(2);
    const childAClaims = { ...claims, requestFingerprint: 'child-a' };
    const childBClaims = { ...claims, requestFingerprint: 'child-b' };
    expect(authority.verifier.consumeReceipt(children?.[0], childAClaims)).toBe(true);
    expect(authority.verifier.consumeReceipt(children?.[0], childAClaims)).toBe(false);
    expect(authority.verifier.consumeReceipt(children?.[1], childBClaims)).toBe(true);
  });
});
