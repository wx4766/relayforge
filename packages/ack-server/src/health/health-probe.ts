/**
 * Optional host-provided dependency probe contract (ADR-0022 §3).
 *
 * `ack-server` owns `/health/dependencies` but must not import domain-owned
 * integrations such as `patches/github`. A Host that enables a given external
 * integration binds its probe to this token; a Host without the integration
 * leaves the probe unbound, and the diagnostic view reports `disabled`.
 */
export interface ExternalDependencyProbe {
  enabled(): boolean;
  checkHealth(): Promise<{ ok: boolean; detail?: string }>;
}

export const HEALTH_GITHUB_PROBE = Symbol('HEALTH_GITHUB_PROBE');
