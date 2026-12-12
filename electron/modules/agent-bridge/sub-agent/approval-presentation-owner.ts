export interface SubagentApprovalPresentationFacts {
  readonly presentationSessionId: string;
  readonly childSessionId: string;
  readonly childRunId: string;
}

const issuedPresentationOwners = new WeakMap<object, SubagentApprovalPresentationFacts>();

/** Mint process-local presentation metadata that renderer/model input cannot forge. */
export function issueSubagentApprovalPresentationOwner(
  facts: SubagentApprovalPresentationFacts
): SubagentApprovalPresentationFacts {
  const issued = Object.freeze({ ...facts });
  issuedPresentationOwners.set(issued, issued);
  return issued;
}

/** Accept only an object minted by this main-process module. */
export function readSubagentApprovalPresentationOwner(
  value: unknown
): SubagentApprovalPresentationFacts | undefined {
  if (!value || typeof value !== 'object') return undefined;
  return issuedPresentationOwners.get(value);
}
