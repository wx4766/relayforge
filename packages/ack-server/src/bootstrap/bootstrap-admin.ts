import { Algorithm, hash as argon2Hash } from '@node-rs/argon2';
import type { PrismaClient } from '@prisma/client';
import { AUDIT_ACTIONS, SYSTEM_ROLES } from '@relayforge/ack-core';
import { assertPasswordPolicy } from '../auth/password-policy';
import { EMAIL_PATTERN, SLUG_PATTERN } from '../common/patterns';

export interface BootstrapInput {
  email: string;
  password: string;
  displayName?: string;
  organizationName: string;
  organizationSlug: string;
}

export interface BootstrapResult {
  principalId: string;
  organizationId: string;
}

const ARGON2_OPTIONS = {
  algorithm: Algorithm.Argon2id,
  memoryCost: 19_456,
  timeCost: 2,
  parallelism: 1,
};

/**
 * First-run bootstrap: creates the initial HUMAN administrator, their password
 * credential, the organization and an ORG_ADMIN membership atomically.
 *
 * Lives in the generic ACK runtime (ADR-0022) so any Host can seed its first
 * administrator without importing the Engineering Backend. Existing callers
 * import it through the Engineering Host compatibility re-export.
 */
export async function bootstrapInitialAdmin(
  prisma: PrismaClient,
  input: BootstrapInput,
): Promise<BootstrapResult> {
  const email = input.email.trim().toLowerCase();
  if (!EMAIL_PATTERN.test(email)) throw new Error('Invalid email address');
  const slug = input.organizationSlug.trim().toLowerCase();
  if (!SLUG_PATTERN.test(slug)) throw new Error('Invalid organization slug');
  const organizationName = input.organizationName.trim();
  if (organizationName.length === 0) throw new Error('Organization name is required');
  const displayName = input.displayName?.trim() || email.split('@')[0] || 'Administrator';
  assertPasswordPolicy(input.password);
  const secretHash = await argon2Hash(input.password, ARGON2_OPTIONS);

  return prisma.$transaction(async (tx) => {
    const existingPrincipal = await tx.principal.findUnique({ where: { email } });
    if (existingPrincipal) throw new Error('A principal with this email already exists');
    const existingOrganization = await tx.organization.findUnique({ where: { slug } });
    if (existingOrganization) throw new Error('An organization with this slug already exists');

    const principal = await tx.principal.create({
      data: { kind: 'HUMAN', displayName, email },
    });
    await tx.credential.create({
      data: { principalId: principal.id, type: 'PASSWORD', secretHash, label: 'password' },
    });
    const organization = await tx.organization.create({
      data: { slug, name: organizationName },
    });
    await tx.organizationMembership.create({
      data: {
        organizationId: organization.id,
        principalId: principal.id,
        roleKey: SYSTEM_ROLES.ORG_ADMIN,
      },
    });
    await tx.auditEvent.create({
      data: {
        organizationId: organization.id,
        actorPrincipalId: principal.id,
        actorKind: 'HUMAN',
        action: AUDIT_ACTIONS.ORGANIZATION_CREATED,
        resourceType: 'organization',
        resourceId: organization.id,
        outcome: 'SUCCESS',
        metadata: { source: 'bootstrap', slug },
      },
    });
    return { principalId: principal.id, organizationId: organization.id };
  });
}
