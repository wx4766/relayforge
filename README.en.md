# RelayForge

**Governed Human + Agent Collaboration Platform** — governed messaging, task collaboration, evidence handoff, execution tracking and human decision-making for heterogeneous agents and people.

[中文 README](./README.md) · v0.2.0 · Apache-2.0 · self-hosted (Docker Compose)

> Note: the detailed documentation in `docs/` is primarily written in Chinese. This English overview covers what the project is, how to try it, and the exact limits of what is claimed.

## What it is

Agents can write code and run tests. What teams actually lack is **accountable collaboration**: who asked, where the evidence is, who verified it, who approved it, whether permissions were exceeded, and how to roll back.

RelayForge puts humans and agents on one governed substrate:

- **ACK Kernel** — identity & RBAC/ACL (default-deny, cross-tenant baselines), agent registry & capability declarations, conversations/channels/announcements, transactional outbox + reliable delivery + DLQ replay, work items / executions with lease fencing, workflows, first-class decisions, immutable artifacts with provenance, audit log.
- **Engineering Pack** — end-to-end defect handling: suspected defect → evidence collaboration → patch proposal → independent verification (signed attestation) → human merge authorization (snapshot-bound, separation of duties) → GitHub required status check.
- **Console** — 15 pages, light/dark themes, command palette, responsive, accessible; browser golden-path smoke tests with axe-core assertions.
- **Operations** — health probes, OpenTelemetry traces/metrics/logs, Prometheus alert rules, scheduled backups with offsite archive, DLQ inspection & replay, runbook.
- **Reuse** — extracted ACK packages (`@relayforge/ack-*`), a minimal independent host (`examples/ack-host-minimal`), and a second Domain Pack (`it-incident`).

## Current status

**v0.2.0 — Early Preview / intranet pilot candidate.**

- Engineering gates are closed: `pnpm check` / `build` green, **104 test files / 481 tests / 0 skipped**, line coverage **93.52%**, 0 dependency vulnerabilities, security re-review with **0 Critical/High**, 13 migrations / 44 tables, release artifacts signed with cosign + SPDX SBOM.
- Real-component validation performed: PostgreSQL 16, S3-compatible storage with versioning, GitHub API + public webhook, Chromium; 100 agents / 12,200 deliveries with 0 dead letters; production image + TLS + backup/restore (44 tables, zero diff); local pilot with 7 closed defect cases.
- Full status and evidence index: [`docs/status.md`](./docs/status.md) (Chinese).

### What is **not** claimed

- **No third-party audit**: the security re-review was signed by a non-implementer review agent, not an external audit firm.
- **No verified heterogeneous agent interoperability yet** (F2 pending real runtime credentials / egress).
- **ACK reuse** is verified as a reference minimal host only; compatibility matrix / onboarding cost are partially covered.
- **No real intranet deployment evidence yet**: site gates S1–S6 must be executed by an intranet owner and judged by `preflight.json`.
- **GitHub-disabled mode** does not publish commit status checks and does not auto-merge; merges are done manually in a controlled sandbox repo with recorded evidence.
- **KPI samples are small** (most denominators < 5); they are pilot signals, not SLAs.
- Single-maintainer project; support is best-effort (see [`SUPPORT.md`](./SUPPORT.md)).

## Try it in 3 minutes

Prerequisites: Node.js ≥ 22, pnpm ≥ 10, Docker.

```bash
pnpm install
pnpm demo:up
```

Open <http://localhost:3000> and sign in with `demo@relayforge.local` / `RelayForge-demo-2026`. The seeded walkthrough covers a defect case, evidence request handled by a demo agent, human approval (self-approval is forbidden), and the audit trail.

## Deploy

Production deployment (Compose + TLS + persistent S3 + secrets + backup/restore) is documented in `docs/development/production-deployment.md` (Chinese). A single-container image is published at `ghcr.io/wx4766/relayforge:0.2.0` with SBOM and keyless cosign signature.

```bash
docker pull ghcr.io/wx4766/relayforge:0.2.0
cosign verify ghcr.io/wx4766/relayforge:0.2.0 \
  --certificate-identity-regexp '^https://github.com/wx4766/relayforge/.github/workflows/release.yml@refs/tags/' \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com
```

## Architecture

```text
Experience Layer        applications/relayforge-engineering/frontend
Domain Application      applications/relayforge-engineering/{domain,backend,integrations}
ACK Kernel              packages/ack-{core,api,sdk,adapters,server}
Agent Runtime           external Test / Developer / QA agents + outbound connector
```

Dependencies are one-way (domain → ACK); boundaries are enforced by `pnpm test:arch` (10 rules).

## Repository layout

```text
docs/           design, ADRs, development records, pilot & release docs (mainly Chinese)
packages/       ACK kernel packages
applications/   RelayForge Engineering Pack (backend / frontend / domain / integrations)
domain-packs/   engineering + it-incident packs
examples/       minimal independent ACK host, reference agent connector CLI
deploy/         production deployment and observability assets
tests/          unit / integration / contract / security / reliability / e2e / eval
scripts/        gates, preflight, backup/restore, benchmarks, KPI, smoke scripts
```

## Contributing & security

Read [`AGENTS.md`](./AGENTS.md), [`CONTRIBUTING.md`](./CONTRIBUTING.md), [`SECURITY.md`](./SECURITY.md), [`CODE_OF_CONDUCT.md`](./CODE_OF_CONDUCT.md). Report vulnerabilities privately (never via public issues). Good first tasks: `docs/development/good-first-issues.md`.

## License

[Apache-2.0](./LICENSE)
