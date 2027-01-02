import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import yaml from 'js-yaml';
import { describe, expect, it } from 'vitest';
import {
  IT_INCIDENT_CONTRACT_KEYS,
  IT_INCIDENT_MESSAGE_SCHEMAS,
} from '../../domain-packs/it-incident/schemas/messages';
import {
  IT_INCIDENT_ARTIFACT_TYPES,
  IT_INCIDENT_DOMAIN_PERMISSIONS,
  IT_INCIDENT_PACK_ID,
  IT_INCIDENT_PACK_VERSION,
  registerItIncidentPack,
  type ItIncidentMessageSchema,
} from '../../domain-packs/it-incident';

const ROOT = process.cwd();
const PACK_DIR = join(ROOT, 'domain-packs/it-incident');

interface IncidentPackManifest {
  apiVersion: string;
  kind: string;
  metadata: { id: string; name: string; version: string; description: string };
  compatibility: { ackCore: string };
  contracts: {
    messageSchemas: string[];
    eventSchemas: string[];
    workflows: string[];
    decisionTypes: string[];
    artifactTypes: string[];
    policies: string[];
    migrations: { namespace: string; baseline: null; ownedTables: string[] };
    domainReferences: string[];
  };
  extensibility: { ackCoreChanges: number; newDomainTables: number; backendChanges: number };
}

function loadManifest(): IncidentPackManifest {
  return yaml.load(
    readFileSync(join(PACK_DIR, 'domain-pack.yaml'), 'utf8'),
  ) as IncidentPackManifest;
}

/** Strips line and block comments so domain vocabulary in architectural notes is not flagged. */
function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
}

describe('RF-018 — IT Incident Pack manifest and ACK Core boundary', () => {
  it('declares a valid lightweight manifest with zero migrations and zero core changes', () => {
    const manifest = loadManifest();
    expect(manifest.apiVersion).toBe('ack.domain/v1');
    expect(manifest.kind).toBe('DomainPack');
    expect(manifest.metadata).toMatchObject({ id: 'relayforge-it-incident', version: '0.1.0' });
    expect(manifest.compatibility.ackCore).toBe('>=0.1.0 <0.2.0');
    expect(manifest.contracts.migrations).toEqual({
      namespace: 'none',
      baseline: null,
      ownedTables: [],
    });
    expect(manifest.contracts.policies).toEqual([]);
    expect(manifest.contracts.workflows).toEqual([
      'ack.workflow.approval-gate',
      'ack.workflow.event-gate',
    ]);
    expect(manifest.contracts.decisionTypes).toEqual(['ack.decision.generic']);
    expect(manifest.contracts.artifactTypes).toEqual([
      'relayforge.it-incident.log',
      'relayforge.it-incident.metric-snapshot',
      'relayforge.it-incident.postmortem',
    ]);
    expect(manifest.extensibility).toEqual({
      ackCoreChanges: 0,
      newDomainTables: 0,
      backendChanges: 0,
    });
  });

  it('matches manifest message schemas to the registered Domain Pack validators', () => {
    const manifest = loadManifest();
    expect(manifest.contracts.messageSchemas).toEqual(IT_INCIDENT_CONTRACT_KEYS);
    expect(IT_INCIDENT_MESSAGE_SCHEMAS).toHaveLength(4);
    for (const definition of IT_INCIDENT_MESSAGE_SCHEMAS) {
      expect(definition.description.length).toBeGreaterThan(10);
      expect(definition.validate({})).not.toHaveLength(0);
    }
    const detected = IT_INCIDENT_MESSAGE_SCHEMAS[0];
    expect(
      detected.validate({
        incidentId: 'INC-1',
        severity: 'SEV1',
        service: 'payments-db',
        symptom: 'pool exhausted',
      }),
    ).toEqual([]);
  });

  it('exposes the pack as an idempotent, permission-free runtime registration module', () => {
    expect(IT_INCIDENT_PACK_ID).toBe('relayforge-it-incident');
    expect(IT_INCIDENT_PACK_VERSION).toBe('0.1.0');
    expect(IT_INCIDENT_DOMAIN_PERMISSIONS).toEqual([]);
    expect([...IT_INCIDENT_ARTIFACT_TYPES]).toEqual(loadManifest().contracts.artifactTypes);

    const registered = new Map<string, ItIncidentMessageSchema>();
    const registry = {
      has: (schema: string, version: string) => registered.has(`${schema}@${version}`),
      register: (definition: ItIncidentMessageSchema) => {
        registered.set(`${definition.schema}@${definition.version}`, definition);
      },
    };
    expect(registerItIncidentPack(registry)).toEqual({ registered: 4, skipped: 0 });
    expect(registerItIncidentPack(registry)).toEqual({ registered: 0, skipped: 4 });
    expect([...registered.keys()].sort()).toEqual([...IT_INCIDENT_CONTRACT_KEYS].sort());
  });

  it('contains no migration or SQL assets and keeps ACK packages free of IT/engineering domain identifiers', () => {
    const files: string[] = [];
    const walk = (dir: string): void => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (entry.name === 'node_modules' || entry.name === 'dist') continue;
        const full = join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else files.push(full);
      }
    };
    walk(PACK_DIR);
    expect(files.some((file) => /\.(sql|prisma)$/.test(file) || /migrations?/i.test(file))).toBe(
      false,
    );

    const forbidden = /\b(incident|defect|patch|pullRequest|commit|testReport|codeReview|bug)\b/i;
    for (const pkg of ['ack-core', 'ack-runtime', 'ack-api', 'ack-adapters', 'ack-sdk']) {
      const source = join(ROOT, 'packages', pkg, 'src/index.ts');
      const code = stripComments(readFileSync(source, 'utf8'));
      expect(code, `domain vocabulary leaked into ${pkg}`).not.toMatch(forbidden);
    }
  });
});
