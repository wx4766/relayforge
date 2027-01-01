import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import yaml from 'js-yaml';
import { describe, expect, it } from 'vitest';
import {
  DomainPackRegistry,
  buildOrderedMigrationPlan,
  classifyMigrations,
  validateDomainPackManifest,
  type DomainPackManifest,
} from '@relayforge/ack-runtime';
import {
  ENGINEERING_ARTIFACT_TYPES,
  ENGINEERING_DECISION_TYPES,
  ENGINEERING_DEFECT_MESSAGE_SCHEMAS,
  ENGINEERING_PATCH_MESSAGE_SCHEMAS,
} from '@relayforge/engineering-domain';
import { IT_INCIDENT_CONTRACT_KEYS } from '../../domain-packs/it-incident/schemas/messages';

const ROOT = process.cwd();
const DOMAIN_PACKS = join(ROOT, 'domain-packs');
const CORE_MIGRATIONS = join(ROOT, 'applications/relayforge-engineering/backend/prisma/migrations');

function loadPack(id: string): DomainPackManifest {
  return yaml.load(
    readFileSync(join(DOMAIN_PACKS, id, 'domain-pack.yaml'), 'utf8'),
  ) as DomainPackManifest;
}

function migrationNames(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && /^\d{14}_[a-z0-9_]+$/.test(entry.name))
    .map((entry) => entry.name)
    .sort();
}

describe('RF-019 — ACK Runtime Domain Pack registry and Q-08 migration split', () => {
  it('registers both packs with valid manifests, compatible versions and no contract conflicts', () => {
    const engineering = loadPack('relayforge-engineering');
    const itIncident = loadPack('it-incident');
    expect(validateDomainPackManifest(engineering)).toEqual([]);
    expect(validateDomainPackManifest(itIncident)).toEqual([]);

    const registry = new DomainPackRegistry();
    registry.register(engineering);
    registry.register(itIncident);
    expect(registry.list().map((pack) => pack.metadata.id)).toEqual([
      'relayforge-engineering',
      'relayforge-it-incident',
    ]);
    expect(registry.checkCompatibility('0.1.0')).toEqual({ ok: true, incompatible: [] });
    expect(registry.checkCompatibility('0.2.0').incompatible).toHaveLength(2);
    // Shared ACK Core contracts are intentionally reusable across packs.
    expect(registry.findContractOwner('workflows', 'ack.workflow.approval-gate')).toBeDefined();
    expect(registry.findContractOwner('artifactTypes', 'relayforge.it-incident.log')).toBe(
      'relayforge-it-incident',
    );
  });

  it('keeps manifest message/artifact/decision contracts aligned with domain code', () => {
    const registry = new DomainPackRegistry();
    registry.register(loadPack('relayforge-engineering'));
    registry.register(loadPack('it-incident'));

    const engineering = registry.get('relayforge-engineering')!;
    const expectedEngineeringSchemas = [
      ...ENGINEERING_DEFECT_MESSAGE_SCHEMAS,
      ...ENGINEERING_PATCH_MESSAGE_SCHEMAS,
    ].map((entry) => `${entry.schema}@${entry.version}`);
    expect(engineering.contracts.messageSchemas.sort()).toEqual(expectedEngineeringSchemas.sort());
    expect(engineering.contracts.artifactTypes).toEqual([...ENGINEERING_ARTIFACT_TYPES]);
    expect(engineering.contracts.decisionTypes).toEqual([...ENGINEERING_DECISION_TYPES]);
    expect(engineering.contracts.migrations.namespace).toBe('relayforge_engineering');
    expect(registry.get('relayforge-it-incident')!.contracts.messageSchemas).toEqual([
      ...IT_INCIDENT_CONTRACT_KEYS,
    ]);
    expect(registry.get('relayforge-it-incident')!.contracts.policies).toEqual([]);
  });

  it('splits migrations into ACK Core and Domain Pack directories with a valid global order', () => {
    const engineering = loadPack('relayforge-engineering');
    const coreNames = migrationNames(CORE_MIGRATIONS);
    const domainNames = migrationNames(join(DOMAIN_PACKS, 'relayforge-engineering', 'migrations'));
    expect(coreNames).toHaveLength(10);
    expect(domainNames).toEqual([
      '20261227060000_m6_defect_case_domain',
      '20261228090000_m7_patch_verification_merge',
      '20261229110000_p1_runner_attestation',
    ]);

    const classified = classifyMigrations([...coreNames, ...domainNames], {
      [engineering.contracts.migrations.namespace]: domainNames,
    });
    const plan = buildOrderedMigrationPlan(classified);
    expect(plan).toHaveLength(13);
    expect(plan.map((entry) => entry.position)).toEqual(
      Array.from({ length: 13 }, (_, i) => i + 1),
    );
    expect(
      plan.filter((entry) => entry.owner === 'relayforge_engineering').map((e) => e.name),
    ).toEqual(domainNames);
    expect(plan[0]?.name).toBe('20261226000000_init');
    expect(plan.at(-1)?.name).toBe('20261231120000_p1_ops_dlq_replay');

    // Q-08 boundary: ACK Core migrations must not touch domain-owned tables.
    const owned = new Set(engineering.contracts.migrations.ownedTables);
    const tableRef =
      /(?:CREATE\s+TABLE|ALTER\s+TABLE|DROP\s+TABLE|CREATE\s+(?:UNIQUE\s+)?INDEX\s+\S+\s+ON)\s+"([a-z0-9_]+)"/gi;
    for (const name of coreNames) {
      const sql = readFileSync(join(CORE_MIGRATIONS, name, 'migration.sql'), 'utf8');
      const touched = [...sql.matchAll(tableRef)].map((match) => match[1]);
      expect(
        touched.filter((table) => owned.has(table)),
        name,
      ).toEqual([]);
    }
  });
});
