/**
 * ACK Runtime — generic, domain-agnostic runtime primitives.
 *
 * These helpers are shared by host applications and Domain Packs. They never
 * reference a specific vertical's vocabulary, tables or policies.
 */

export interface SchemaDefinition {
  schema: string;
  version: string;
  description: string;
  /** Returns human-readable issues; an empty array means a valid payload. */
  validate(payload: Record<string, unknown>): string[];
}

/** Versioned schema registry keyed by `schema@version`. */
export class SchemaRegistry<D extends SchemaDefinition = SchemaDefinition> {
  private readonly definitions = new Map<string, D>();

  static key(schema: string, version: string): string {
    return `${schema}@${version}`;
  }

  register(definition: D): void {
    const key = SchemaRegistry.key(definition.schema, definition.version);
    if (this.definitions.has(key)) {
      throw new Error(`Schema already registered: ${key}`);
    }
    this.definitions.set(key, definition);
  }

  has(schema: string, version: string): boolean {
    return this.definitions.has(SchemaRegistry.key(schema, version));
  }

  resolve(schema: string, version: string): D | null {
    return this.definitions.get(SchemaRegistry.key(schema, version)) ?? null;
  }

  list(): { schema: string; version: string; description: string }[] {
    return [...this.definitions.values()]
      .map(({ schema, version, description }) => ({ schema, version, description }))
      .sort((left, right) =>
        left.schema === right.schema
          ? left.version.localeCompare(right.version)
          : left.schema.localeCompare(right.schema),
      );
  }
}

/** Pure policy primitives; the host supplies the concrete grants and catalogs. */
export function evaluateRolePermission(
  grantedPermissions: readonly string[] | ReadonlySet<string> | undefined,
  permission: string,
): boolean {
  if (!grantedPermissions) return false;
  return 'has' in grantedPermissions
    ? grantedPermissions.has(permission)
    : grantedPermissions.includes(permission);
}

export function isHumanOnlyPermission(
  permission: string,
  humanOnlyPermissions: readonly string[],
): boolean {
  return humanOnlyPermissions.includes(permission);
}

export function isAclControllablePermission(
  permission: string,
  aclControllablePermissions: readonly string[],
): boolean {
  return aclControllablePermissions.includes(permission);
}

/** Bounded exponential backoff for retry scheduling (1-based failed attempt). */
export function computeBackoffSeconds(
  attempt: number,
  baseSeconds: number,
  maxSeconds: number,
): number {
  const safeAttempt = Math.max(1, Math.floor(attempt));
  const exponential = baseSeconds * 2 ** (safeAttempt - 1);
  return Math.min(maxSeconds, Math.max(baseSeconds, exponential));
}

/** Lease expiry comparison used by host workers when reclaiming stale work. */
export function isLeaseExpired(expiresAt: Date | string | number, now: Date = new Date()): boolean {
  const expiry = expiresAt instanceof Date ? expiresAt.getTime() : new Date(expiresAt).getTime();
  return Number.isFinite(expiry) && expiry <= now.getTime();
}
