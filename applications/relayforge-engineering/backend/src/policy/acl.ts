import type { AclEffect } from '@relayforge/ack-core';

export interface AclEntryLike {
  principalId: string;
  permissionKey: string;
  effect: AclEffect;
}

export interface AclDecision {
  allowed: boolean;
  /** True when the resource has ACL entries for this permission and is therefore restricted. */
  restricted: boolean;
  matched: 'ALLOW' | 'DENY' | 'NONE';
}

/**
 * Evaluates resource ACL entries for one principal + permission (ADR-0008).
 *
 * Semantics:
 *  - No entries for the permission on the resource: not restricted → allowed (RBAC only).
 *  - Otherwise the resource is restricted: an explicit ALLOW for this principal is
 *    required, and an explicit DENY for this principal always wins.
 *  - Entries for other principals make the resource restricted but do not grant access.
 */
export function evaluateAcl(
  entries: readonly AclEntryLike[],
  principalId: string,
  permissionKey: string,
): AclDecision {
  const relevant = entries.filter((entry) => entry.permissionKey === permissionKey);
  if (relevant.length === 0) {
    return { allowed: true, restricted: false, matched: 'NONE' };
  }
  const mine = relevant.filter((entry) => entry.principalId === principalId);
  if (mine.some((entry) => entry.effect === 'DENY')) {
    return { allowed: false, restricted: true, matched: 'DENY' };
  }
  if (mine.some((entry) => entry.effect === 'ALLOW')) {
    return { allowed: true, restricted: true, matched: 'ALLOW' };
  }
  return { allowed: false, restricted: true, matched: 'NONE' };
}
