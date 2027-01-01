/** ACK Runtime — Domain Pack registry with compatibility and contract conflict checks. */
import { validateDomainPackManifest, type DomainPackManifest } from './manifest';

export type ContractKind =
  'messageSchemas' | 'eventSchemas' | 'workflows' | 'decisionTypes' | 'artifactTypes' | 'policies';

const CONTRACT_KINDS: readonly ContractKind[] = [
  'messageSchemas',
  'eventSchemas',
  'workflows',
  'decisionTypes',
  'artifactTypes',
  'policies',
];

function parseVersion(version: string): [number, number, number] | null {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(version.trim());
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null;
}

export function satisfiesAckCoreRange(version: string, range: string): boolean {
  const parsed = parseVersion(version);
  if (!parsed) return false;
  const min = />=(\d+)\.(\d+)\.(\d+)/.exec(range);
  const max = /<(\d+)\.(\d+)\.(\d+)/.exec(range);
  const compare = (a: [number, number, number], b: [number, number, number]): number =>
    a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
  if (min && compare(parsed, [Number(min[1]), Number(min[2]), Number(min[3])]) < 0) return false;
  if (max && compare(parsed, [Number(max[1]), Number(max[2]), Number(max[3])]) >= 0) return false;
  return Boolean(min || max);
}

export class DomainPackRegistry {
  private readonly packs = new Map<string, DomainPackManifest>();

  register(manifest: DomainPackManifest): void {
    const issues = validateDomainPackManifest(manifest);
    if (issues.length > 0) {
      throw new Error(`Invalid domain pack manifest: ${issues.join('; ')}`);
    }
    if (this.packs.has(manifest.metadata.id)) {
      throw new Error(`Duplicate domain pack id: ${manifest.metadata.id}`);
    }
    for (const kind of CONTRACT_KINDS) {
      for (const key of manifest.contracts[kind]) {
        // Shared ACK Core contracts are intentionally reusable across packs.
        if (key.startsWith('ack.')) continue;
        const owner = this.findContractOwner(kind, key);
        if (owner) {
          throw new Error(`Contract ${kind}:${key} already owned by ${owner}`);
        }
      }
    }
    this.packs.set(manifest.metadata.id, manifest);
  }

  has(id: string): boolean {
    return this.packs.has(id);
  }

  get(id: string): DomainPackManifest | undefined {
    return this.packs.get(id);
  }

  list(): DomainPackManifest[] {
    return [...this.packs.values()].sort((a, b) => a.metadata.id.localeCompare(b.metadata.id));
  }

  checkCompatibility(ackCoreVersion: string): { ok: boolean; incompatible: string[] } {
    const incompatible = this.list()
      .filter((pack) => !satisfiesAckCoreRange(ackCoreVersion, pack.compatibility.ackCore))
      .map((pack) => pack.metadata.id);
    return { ok: incompatible.length === 0, incompatible };
  }

  findContractOwner(kind: ContractKind, key: string): string | undefined {
    for (const pack of this.packs.values()) {
      if (pack.contracts[kind].includes(key)) return pack.metadata.id;
    }
    return undefined;
  }
}
