/**
 * ACK Runtime — split migration directory catalog (Q-08).
 *
 * Core migrations and Domain Pack migrations live in separate directories but
 * share one PostgreSQL instance, so the deployment plan is ordered globally by
 * migration timestamp prefix.
 */

export interface MigrationEntry {
  name: string;
  /** Directory category: 'ack-core' or the owning Domain Pack namespace. */
  owner: string;
}

export interface OrderedMigration extends MigrationEntry {
  position: number;
}

const MIGRATION_NAME_PATTERN = /^\d{14}_[a-z0-9_]+$/;

export function classifyMigrations(
  migrationNames: readonly string[],
  domainOwned: Readonly<Record<string, readonly string[]>>,
): MigrationEntry[] {
  const ownership = new Map<string, string>();
  for (const [namespace, names] of Object.entries(domainOwned)) {
    for (const name of names) {
      if (ownership.has(name)) {
        throw new Error(`Migration ${name} is owned by multiple packs`);
      }
      ownership.set(name, namespace);
    }
  }
  return migrationNames.map((name) => ({
    name,
    owner: ownership.get(name) ?? 'ack-core',
  }));
}

/** Returns a globally timestamp-ordered plan and rejects duplicates or invalid names. */
export function buildOrderedMigrationPlan(entries: readonly MigrationEntry[]): OrderedMigration[] {
  const seen = new Set<string>();
  for (const entry of entries) {
    if (!MIGRATION_NAME_PATTERN.test(entry.name)) {
      throw new Error(`Invalid migration name: ${entry.name}`);
    }
    if (seen.has(entry.name)) throw new Error(`Duplicate migration name: ${entry.name}`);
    seen.add(entry.name);
    if (!entry.owner || entry.owner.trim().length === 0) {
      throw new Error(`Migration ${entry.name} has no owner`);
    }
  }
  return [...entries]
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((entry, index) => ({ ...entry, position: index + 1 }));
}
