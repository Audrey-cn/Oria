import type { PermissionRequest } from './types';
import { unattendedGrantFailure, type PermissionGrant } from './permission-grants';

export type UnattendedGrantValidation =
  { valid: true } | { valid: false; ruleId: string; reason: string };

export function validateUnattendedGrant(
  grant: PermissionGrant,
  request: PermissionRequest,
  now = new Date()
): UnattendedGrantValidation {
  if (grant.scope !== 'unattended') {
    return { valid: false, ruleId: 'grant.scope', reason: 'Grant is not unattended.' };
  }
  if (grant.revokedAt)
    return { valid: false, ruleId: 'grant.revoked', reason: 'Grant has been revoked.' };
  const ruleId = unattendedGrantFailure(grant, request, now);
  return ruleId
    ? { valid: false, ruleId, reason: 'Grant does not cover this unattended request.' }
    : { valid: true };
}
