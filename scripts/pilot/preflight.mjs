#!/usr/bin/env node
/**
 * Phase 7 real-pilot preflight check (E1-E7).
 *
 * Read-only verification of the seven external conditions required before a
 * real pilot may start (docs/development/phase7-pilot-plan.md §3). It never
 * creates or mutates pilot data. TLS verification is strict by default; pass
 * `--allow-self-signed-local-dry-run` only for a local rehearsal against a
 * self-signed endpoint.
 *
 * Usage:
 *   node scripts/pilot/preflight.mjs \
 *     --base-url https://pilot.example.com/api/v1 \
 *     --api-token "$PILOT_PREFLIGHT_TOKEN" \
 *     --repo owner/sandbox-repo \
 *     --project <project-uuid> \
 *     --out docs/development/pilot/preflight.json
 *
 * Optional confirmations:
 *   --sandbox-ack     human confirmed E4 branch protection / participant allowlist
 *   --compliance-ack  human confirmed E6 (synthetic or sanitized data only)
 *   --allow-self-signed-local-dry-run  local dry run only (never for the real pilot)
 *
 * Exit codes: 0 = no FAIL (MANUAL items still block the real pilot);
 *             1 = at least one FAIL; 2 = invalid arguments.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { request } from 'node:https';
import { dirname, resolve } from 'node:path';
import {
  PRODUCTION_REPO,
  evaluateE1,
  evaluateE2,
  evaluateE3,
  evaluateE4,
  evaluateE5,
  evaluateE6,
  evaluateE7,
  summarize,
} from './preflight-core.mjs';

const args = process.argv.slice(2);

function argValue(name) {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : null;
}

const BASE_URL = (argValue('--base-url') ?? process.env.PILOT_BASE_URL ?? '').replace(/\/+$/, '');
const API_TOKEN = argValue('--api-token') ?? process.env.PILOT_PREFLIGHT_TOKEN ?? '';
const REPO = argValue('--repo') ?? process.env.PILOT_REPO ?? '';
const PROJECT_ID = argValue('--project') ?? process.env.PILOT_PROJECT_ID ?? '';
const OUT = argValue('--out') ?? null;
const COMPLIANCE_ACK = args.includes('--compliance-ack');
const SANDBOX_ACK = args.includes('--sandbox-ack');
const ALLOW_SELF_SIGNED = args.includes('--allow-self-signed-local-dry-run');

if (!BASE_URL || !/^https:\/\//.test(BASE_URL)) {
  console.error('ERROR: --base-url must be an https:// API base URL');
  process.exit(2);
}
if (!API_TOKEN) {
  console.error('ERROR: --api-token (or PILOT_PREFLIGHT_TOKEN) is required');
  process.exit(2);
}

function getJson(url, { allowSelfSigned = false, token = null } = {}) {
  return new Promise((resolvePromise, reject) => {
    const target = new URL(url);
    const req = request(
      {
        protocol: 'https:',
        hostname: target.hostname,
        port: target.port || 443,
        path: `${target.pathname}${target.search}`,
        method: 'GET',
        headers: {
          accept: 'application/json',
          ...(token ? { authorization: `Bearer ${token}` } : {}),
        },
        rejectUnauthorized: !allowSelfSigned,
        timeout: 10_000,
      },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let body = null;
          try {
            body = text ? JSON.parse(text) : null;
          } catch {
            body = null;
          }
          resolvePromise({ status: res.statusCode ?? 0, headers: res.headers, body });
        });
      },
    );
    req.on('timeout', () => req.destroy(new Error('request timed out')));
    req.on('error', reject);
    req.end();
  });
}

async function api(path) {
  return getJson(`${BASE_URL}${path}`, { allowSelfSigned: ALLOW_SELF_SIGNED, token: API_TOKEN });
}

const checks = [];

// E1: HTTPS host, certificate policy, HSTS.
try {
  const origin = new URL(BASE_URL).origin;
  const probe = await getJson(`${BASE_URL}/health/ready`, {
    allowSelfSigned: ALLOW_SELF_SIGNED,
  });
  checks.push(
    evaluateE1({
      origin,
      status: probe.status,
      hsts: probe.headers['strict-transport-security'] ?? null,
      allowSelfSigned: ALLOW_SELF_SIGNED,
    }),
  );
} catch (error) {
  checks.push(
    evaluateE1({
      origin: new URL(BASE_URL).origin,
      error: error instanceof Error ? error.message : String(error),
      allowSelfSigned: ALLOW_SELF_SIGNED,
    }),
  );
}

// E2 + dependency statuses used by E3.
let dependenciesBody = null;
let dependenciesError = null;
try {
  const health = await api('/health/dependencies');
  dependenciesBody = health.body;
  checks.push(evaluateE2({ status: health.status, body: health.body }));
} catch (error) {
  dependenciesError = error instanceof Error ? error.message : String(error);
  checks.push(evaluateE2({ error: dependenciesError }));
}
checks.push(
  evaluateE3({
    env: process.env,
    repo: REPO,
    githubStatus:
      dependenciesError === null
        ? (dependenciesBody?.dependencies?.github?.status ?? null)
        : `unreachable: ${dependenciesError}`,
  }),
);

// E4: sandbox repository isolated from the production repo.
checks.push(
  evaluateE4({
    repo: REPO,
    sandboxAck: SANDBOX_ACK,
    productionRepo: PRODUCTION_REPO,
  }),
);

// E6: compliance is always a human decision (reported in id order before E5/E7).
checks.push(evaluateE6({ complianceAck: COMPLIANCE_ACK }));

// E5 + E7: project membership and agent presence.
if (!PROJECT_ID) {
  checks.push({
    id: 'E5',
    name: '参与者（2–5 人类 / 2–4 异构 Agent）',
    status: 'MANUAL',
    detail: '需提供 --project <uuid> 以读取成员与 Agent 注册表',
    evidence: null,
  });
  checks.push({
    id: 'E7',
    name: 'Agent 出站运行环境与心跳',
    status: 'MANUAL',
    detail: '需提供 --project <uuid> 以读取在线 Agent',
    evidence: null,
  });
} else {
  let membersBody = null;
  let agentsBody = null;
  let membersError = null;
  let agentsError = null;
  try {
    membersBody = (await api(`/projects/${PROJECT_ID}/members`)).body;
  } catch (error) {
    membersError = error instanceof Error ? error.message : String(error);
  }
  try {
    agentsBody = (await api(`/projects/${PROJECT_ID}/agents`)).body;
  } catch (error) {
    agentsError = error instanceof Error ? error.message : String(error);
  }
  checks.push(
    evaluateE5({
      members: membersBody,
      agents: agentsBody,
      error: membersError ?? agentsError,
    }),
  );
  checks.push(
    evaluateE7({
      agents: agentsBody,
      error: agentsError,
    }),
  );
}

const report = {
  schemaVersion: '1.0',
  at: new Date().toISOString(),
  baseUrl: BASE_URL,
  projectId: PROJECT_ID || null,
  sandboxRepo: REPO || null,
  tlsPolicy: ALLOW_SELF_SIGNED
    ? 'self-signed allowed (local dry run only)'
    : 'strict certificate verification',
  summary: summarize(checks),
  checks,
};

if (OUT) {
  const target = resolve(OUT);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, `${JSON.stringify(report, null, 2)}\n`);
}

console.log('Phase 7 real-pilot preflight (E1-E7)');
for (const item of checks) {
  console.log(`  [${item.status}] ${item.id} ${item.name} — ${item.detail}`);
}
console.log(
  `Summary: pass=${report.summary.pass}, manual=${report.summary.manual}, fail=${report.summary.fail}, readyToStart=${report.summary.readyToStart}`,
);
if (report.summary.fail > 0 || report.summary.manual > 0) {
  console.log('真实试点不得启动：需先消除 FAIL 并由人类确认全部 MANUAL 项。');
}
process.exit(report.summary.fail > 0 ? 1 : 0);
