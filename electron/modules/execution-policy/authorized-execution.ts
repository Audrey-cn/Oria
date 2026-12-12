import type { AgentToolContext } from '@oria/agent-core';

declare const authorizedExecutionBrand: unique symbol;
declare const verifiedExecutionReceiptBrand: unique symbol;

/** Opaque process-local proof that the unified permission engine allowed one normalized request. */
export type AuthorizedExecution = Readonly<{ [authorizedExecutionBrand]: true }>;
export type VerifiedExecutionReceipt = Readonly<{ [verifiedExecutionReceiptBrand]: true }>;

export interface AuthorizedExecutionClaims {
  requestId: string;
  toolCallId: string;
  runId: string;
  normalizedRuleKey: string;
  policyFingerprint: string;
  requestFingerprint: string;
}

export interface AuthorizedExecutionIssuer {
  issue(claims: AuthorizedExecutionClaims): AuthorizedExecution;
}

export interface AuthorizedExecutionVerifier {
  verify(token: AuthorizedExecution | undefined, expected?: AuthorizedExecutionClaims): boolean;
  consume(
    token: AuthorizedExecution | undefined,
    expected: AuthorizedExecutionClaims
  ): VerifiedExecutionReceipt | undefined;
  verifyReceipt(
    receipt: VerifiedExecutionReceipt | undefined,
    expected: AuthorizedExecutionClaims
  ): boolean;
  consumeReceipt(
    receipt: VerifiedExecutionReceipt | undefined,
    expected: AuthorizedExecutionClaims
  ): boolean;
  deriveReceipts(
    receipt: VerifiedExecutionReceipt | undefined,
    expected: AuthorizedExecutionClaims,
    childRequestFingerprints: readonly string[]
  ): VerifiedExecutionReceipt[] | undefined;
}

export interface AuthorizedExecutionAuthority {
  issuer: AuthorizedExecutionIssuer;
  verifier: AuthorizedExecutionVerifier;
}

const CONTEXT_AUTHORIZATION = Symbol('newcc.authorized-execution');

type AuthorizedToolContext = AgentToolContext & {
  [CONTEXT_AUTHORIZATION]?: {
    receipt: VerifiedExecutionReceipt;
    claims: AuthorizedExecutionClaims;
  };
};

function validClaims(claims: AuthorizedExecutionClaims): boolean {
  return Object.values(claims).every(
    (value) => typeof value === 'string' && value.trim().length > 0
  );
}

function sameClaims(
  actual: AuthorizedExecutionClaims,
  expected: AuthorizedExecutionClaims
): boolean {
  return (
    actual.requestId === expected.requestId &&
    actual.toolCallId === expected.toolCallId &&
    actual.runId === expected.runId &&
    actual.normalizedRuleKey === expected.normalizedRuleKey &&
    actual.policyFingerprint === expected.policyFingerprint &&
    actual.requestFingerprint === expected.requestFingerprint
  );
}

/**
 * Create paired capabilities. A token minted by any other authority cannot pass this verifier,
 * even when every visible claim is identical.
 */
export function createAuthorizedExecutionAuthority(): AuthorizedExecutionAuthority {
  const issued = new WeakMap<object, AuthorizedExecutionClaims>();
  const receipts = new WeakMap<object, AuthorizedExecutionClaims>();
  const issuer: AuthorizedExecutionIssuer = Object.freeze({
    issue(claims: AuthorizedExecutionClaims) {
      if (!validClaims(claims)) throw new Error('Authorized execution claims are invalid.');
      const token = Object.freeze({}) as AuthorizedExecution;
      issued.set(token, Object.freeze({ ...claims }));
      return token;
    },
  });
  const verifier: AuthorizedExecutionVerifier = Object.freeze({
    verify(token: AuthorizedExecution | undefined, expected?: AuthorizedExecutionClaims) {
      if (!token || typeof token !== 'object') return false;
      const actual = issued.get(token);
      if (!actual) return false;
      return expected === undefined || (validClaims(expected) && sameClaims(actual, expected));
    },
    consume(token: AuthorizedExecution | undefined, expected: AuthorizedExecutionClaims) {
      if (!token || typeof token !== 'object' || !validClaims(expected)) return undefined;
      const actual = issued.get(token);
      if (!actual || !sameClaims(actual, expected)) return undefined;
      issued.delete(token);
      const receipt = Object.freeze({}) as VerifiedExecutionReceipt;
      receipts.set(receipt, actual);
      return receipt;
    },
    verifyReceipt(
      receipt: VerifiedExecutionReceipt | undefined,
      expected: AuthorizedExecutionClaims
    ) {
      if (!receipt || typeof receipt !== 'object' || !validClaims(expected)) return false;
      const actual = receipts.get(receipt);
      return Boolean(actual && sameClaims(actual, expected));
    },
    consumeReceipt(
      receipt: VerifiedExecutionReceipt | undefined,
      expected: AuthorizedExecutionClaims
    ) {
      if (!receipt || typeof receipt !== 'object' || !validClaims(expected)) {
        return false;
      }
      const actual = receipts.get(receipt);
      if (!actual || !sameClaims(actual, expected)) return false;
      receipts.delete(receipt);
      return true;
    },
    deriveReceipts(
      receipt: VerifiedExecutionReceipt | undefined,
      expected: AuthorizedExecutionClaims,
      childRequestFingerprints: readonly string[]
    ) {
      if (
        !receipt ||
        typeof receipt !== 'object' ||
        !validClaims(expected) ||
        childRequestFingerprints.length === 0 ||
        childRequestFingerprints.some((fingerprint) => !fingerprint.trim())
      ) {
        return undefined;
      }
      const actual = receipts.get(receipt);
      if (!actual || !sameClaims(actual, expected)) return undefined;
      receipts.delete(receipt);
      return childRequestFingerprints.map((requestFingerprint) => {
        const child = Object.freeze({}) as VerifiedExecutionReceipt;
        receipts.set(child, Object.freeze({ ...actual, requestFingerprint }));
        return child;
      });
    },
  });
  return Object.freeze({ issuer, verifier });
}

export function withAuthorizedExecution(
  context: AgentToolContext,
  receipt: VerifiedExecutionReceipt,
  claims: AuthorizedExecutionClaims
): AgentToolContext {
  return Object.assign({}, context, {
    [CONTEXT_AUTHORIZATION]: Object.freeze({ receipt, claims }),
  });
}

export function verifiedExecutionReceiptFromContext(
  context: AgentToolContext
): VerifiedExecutionReceipt | undefined {
  return (context as AuthorizedToolContext)[CONTEXT_AUTHORIZATION]?.receipt;
}

export function authorizedExecutionClaimsFromContext(
  context: AgentToolContext
): AuthorizedExecutionClaims | undefined {
  return (context as AuthorizedToolContext)[CONTEXT_AUTHORIZATION]?.claims;
}

function stableValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stableValue);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, nested]) => [key, stableValue(nested)])
  );
}

export function permissionRequestFingerprint(
  toolName: string,
  input: unknown,
  workspaceRoot?: string
): string {
  return JSON.stringify({
    toolName: toolName.normalize('NFKC').trim(),
    input: stableValue(input),
    workspaceRoot: workspaceRoot?.normalize('NFKC').trim(),
  });
}

export function expectedAuthorizedExecutionClaims(
  claims: AuthorizedExecutionClaims | undefined,
  actualRequestFingerprint: string
): AuthorizedExecutionClaims | undefined {
  if (
    !claims ||
    !actualRequestFingerprint.trim() ||
    claims.requestFingerprint !== actualRequestFingerprint
  ) {
    return undefined;
  }
  return { ...claims, requestFingerprint: actualRequestFingerprint };
}

export function commandExecutionFingerprint(
  toolName: string,
  command: string,
  cwd: string,
  env: Record<string, string> | undefined,
  workspaceRoot?: string
): string {
  return permissionRequestFingerprint(
    toolName,
    { command, cwd, ...(env ? { env } : {}) },
    workspaceRoot
  );
}
