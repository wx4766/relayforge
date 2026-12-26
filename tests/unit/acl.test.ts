import { describe, expect, it } from 'vitest';
import {
  evaluateAcl,
  type AclEntryLike,
} from '../../applications/relayforge-engineering/backend/src/policy/acl';

const PERMISSION = 'ack.team.read';
const ME = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';

function entry(
  principalId: string,
  effect: 'ALLOW' | 'DENY',
  permissionKey: string = PERMISSION,
): AclEntryLike {
  return { principalId, permissionKey, effect };
}

describe('evaluateAcl (ADR-0008 resource ACL semantics)', () => {
  it('allows when the resource has no entries for the permission (RBAC only)', () => {
    expect(evaluateAcl([], ME, PERMISSION)).toEqual({
      allowed: true,
      restricted: false,
      matched: 'NONE',
    });
  });

  it('ignores entries for other permissions', () => {
    const entries = [
      entry(OTHER, 'DENY', 'ack.team.manage'),
      entry(ME, 'DENY', 'ack.project.read'),
    ];
    expect(evaluateAcl(entries, ME, PERMISSION)).toEqual({
      allowed: true,
      restricted: false,
      matched: 'NONE',
    });
  });

  it('allows an explicit ALLOW for the principal and marks the resource restricted', () => {
    expect(evaluateAcl([entry(ME, 'ALLOW')], ME, PERMISSION)).toEqual({
      allowed: true,
      restricted: true,
      matched: 'ALLOW',
    });
  });

  it('denies an explicit DENY for the principal', () => {
    expect(evaluateAcl([entry(ME, 'DENY')], ME, PERMISSION)).toEqual({
      allowed: false,
      restricted: true,
      matched: 'DENY',
    });
  });

  it('treats entries for other principals as restricted without granting access', () => {
    expect(evaluateAcl([entry(OTHER, 'ALLOW')], ME, PERMISSION)).toEqual({
      allowed: false,
      restricted: true,
      matched: 'NONE',
    });
  });

  it('denies when other principals have DENY entries and the caller has no own entry', () => {
    expect(evaluateAcl([entry(OTHER, 'DENY')], ME, PERMISSION)).toEqual({
      allowed: false,
      restricted: true,
      matched: 'NONE',
    });
  });

  it('lets DENY win over ALLOW when both exist for the same principal', () => {
    const entries = [entry(ME, 'ALLOW'), entry(ME, 'DENY')];
    expect(evaluateAcl(entries, ME, PERMISSION)).toEqual({
      allowed: false,
      restricted: true,
      matched: 'DENY',
    });
  });

  it('evaluates each principal independently on a restricted resource', () => {
    const entries = [entry(ME, 'ALLOW'), entry(OTHER, 'DENY')];
    expect(evaluateAcl(entries, ME, PERMISSION).allowed).toBe(true);
    expect(evaluateAcl(entries, OTHER, PERMISSION).allowed).toBe(false);
  });
});
