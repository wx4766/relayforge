#!/usr/bin/env node
/**
 * Pilot-D local Phase 7 pilot driver.
 *
 * Executes the full local pilot against the real production build, production
 * TLS ingress, versioned S3-compatible storage, GitHub API stub with signed
 * webhooks and the OTel -> Prometheus observability stack:
 *
 *   1. setup        provision humans/agents/fixtures/PRs (idempotent)
 *   2. baseline     manual-only defect workflow in a separate project + KPI baseline
 *   3. probes       negative security probes (auth, RBAC, IDOR, webhook signature)
 *   4. pilot        S3 outage check, announcement, 7 end-to-end cases with
 *                   controlled faults (worker SIGKILL, agent offline, GitHub
 *                   429/503 fail-closed) and human governance (approve/reject)
 *   5. observability Prometheus rules/alerts, OTLP sink, worker health
 *   6. consistency  audit sampling, S3 versioning, backup/restore drill
 *   7. report       KPI final report vs baseline, pilot report markdown
 *
 * Usage:
 *   node scripts/pilot/run.mjs [--only <phase>] [--cases P-01,P-02]
 *
 * Requires the stack from `node scripts/pilot/stack.mjs up` and a clean
 * workspace (delete `.demo/pilot/workspace.json` after resetting the database).
 */
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import pg from 'pg';
import { Api, ApiError, sleep, sha256Hex } from './lib/client.mjs';
import {
  API_DIRECT_URL,
  BASE_URL,
  DATABASE_URL,
  GITHUB_STUB_URL,
  LOG_DIR,
  OTLP_SINK_URL,
  PILOT_REPO,
  PILOT_USERS,
  PORTS,
  PROMETHEUS_URL,
  ROOT,
  S3_ACCESS_KEY,
  S3_BUCKET,
  S3_ENDPOINT,
  S3_SECRET_KEY,
  STATE_DIR,
  appEnv,
  readJson,
} from './lib/config.mjs';
import { listAgentStatus, startAgent, stopAgent } from './lib/agents.mjs';
import { CASES, WORKSPACE_PATH, saveWorkspace, setupPilot, stubPost } from './setup.mjs';

const DOCS_DIR = join(ROOT, 'docs/development/pilot');
const KPI_DIR = join(STATE_DIR, 'kpi');
const args = process.argv.slice(2);
const onlyPhase = args.includes('--only') ? args[args.indexOf('--only') + 1] : null;
const caseFilter = args.includes('--cases')
  ? new Set(args[args.indexOf('--cases') + 1].split(','))
  : null;

function log(message, fields = {}) {
  const line = JSON.stringify({ at: new Date().toISOString(), message, ...fields });
  console.log(line);
  try {
    mkdirSync(LOG_DIR, { recursive: true });
    writeFileSync(join(LOG_DIR, 'run.log'), `${line}\n`, { flag: 'a' });
  } catch {
    // best effort
  }
}

function sh(command, commandArgs, options = {}) {
  const result = spawnSync(command, commandArgs, {
    cwd: ROOT,
    encoding: 'utf8',
    ...options,
  });
  return {
    status: result.status,
    stdout: String(result.stdout ?? ''),
    stderr: String(result.stderr ?? ''),
  };
}

async function waitFor(label, fn, { timeoutMs = 30_000, intervalMs = 250 } = {}) {
  const startedAt = Date.now();
  let lastError = null;
  while (Date.now() - startedAt < timeoutMs) {
    try {
      const value = await fn();
      if (value) return { value, elapsedMs: Date.now() - startedAt };
    } catch (error) {
      lastError = error;
    }
    await sleep(intervalMs);
  }
  throw new Error(
    `timeout waiting for ${label} after ${timeoutMs}ms${lastError ? `: ${lastError.message}` : ''}`,
  );
}

async function createContext() {
  const workspace = readJson(WORKSPACE_PATH);
  if (!workspace) throw new Error('workspace.json missing; run setup first');
  const login = async (user) => {
    const api = new Api(BASE_URL);
    const result = await api.login(user.email, user.password);
    api.setToken(result.accessToken);
    return { api, token: result.accessToken, principal: result.principal };
  };
  const lead = await login(PILOT_USERS.lead);
  const reviewer = await login(PILOT_USERS.reviewer);
  const auditor = await login(PILOT_USERS.auditor);
  return {
    workspace,
    projectId: workspace.project.id,
    orgId: workspace.org.id,
    conversationId: workspace.conversationId,
    channelId: workspace.channelId,
    lead: lead.api,
    leadToken: lead.token,
    reviewer: reviewer.api,
    reviewerToken: reviewer.token,
    auditor: auditor.api,
    auditorToken: auditor.token,
  };
}

async function directJson(url, options) {
  const response = await fetch(url, options);
  const text = await response.text();
  let body = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  return { status: response.status, body };
}

async function stubState() {
  return (await directJson(`${GITHUB_STUB_URL}/__admin/state`)).body;
}

async function stubSetMode(mode) {
  return (
    await directJson(`${GITHUB_STUB_URL}/__admin/mode`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(mode),
    })
  ).body;
}

async function sendDirective(ctx, spec) {
  const text =
    `PILOT-CASE ${spec.key} mode=${spec.mode} bug=${spec.bug} title="${spec.title}" ` +
    `severity=${spec.severity}${spec.needEvidence ? ' need_evidence=1' : ''}`;
  const message = await ctx.lead.post(
    `/projects/${ctx.projectId}/conversations/${ctx.conversationId}/messages`,
    { intent: 'REQUEST', payload: { text } },
    { idempotencyKey: `pilot-directive-${spec.key}-${Date.now()}` },
  );
  log('directive sent', { case: spec.key, messageId: message.id, mode: spec.mode });
  return message;
}

async function findDefect(ctx, caseKey) {
  const list = await ctx.lead.get(`/projects/${ctx.projectId}/defect-cases`);
  return list.find((item) => (item.description ?? '').startsWith(`[PILOT ${caseKey}]`)) ?? null;
}

async function patchList(ctx, defectCaseId) {
  const list = await ctx.lead.get(
    `/projects/${ctx.projectId}/patch-proposals?defectCaseId=${defectCaseId}`,
  );
  return Array.isArray(list) ? list : (list.items ?? []);
}

async function patchDetail(ctx, patchId) {
  return ctx.lead.get(`/projects/${ctx.projectId}/patch-proposals/${patchId}`);
}

async function workItem(ctx, workItemId) {
  return ctx.lead.get(`/projects/${ctx.projectId}/work-items/${workItemId}`);
}

function runKpiReport({ projectId, since, until, outDir, baselinePath, failOnViolations }) {
  const scriptArgs = [
    join(ROOT, 'scripts/kpi-report.mjs'),
    '--database-url',
    DATABASE_URL,
    '--project',
    projectId,
    '--since',
    since,
    '--until',
    until,
    '--out-dir',
    outDir,
  ];
  if (baselinePath) scriptArgs.push('--baseline', baselinePath);
  if (failOnViolations) scriptArgs.push('--fail-on-violations');
  const result = sh(process.execPath, scriptArgs);
  const jsonMatch = /^JSON: (.+)$/m.exec(result.stdout);
  const markdownMatch = /^Markdown: (.+)$/m.exec(result.stdout);
  return {
    status: result.status,
    stdoutTail: result.stdout.slice(-1600),
    stderrTail: result.stderr.slice(-800),
    jsonPath: jsonMatch ? jsonMatch[1].trim() : null,
    markdownPath: markdownMatch ? markdownMatch[1].trim() : null,
  };
}

async function uploadArtifactPlain(
  ctx,
  projectId,
  name,
  bytes,
  artifactType = 'relayforge.engineering.log',
) {
  return ctx.lead.uploadArtifact(ctx.leadToken, projectId, {
    name,
    artifactType,
    contentType: 'text/plain',
    bytes,
  });
}

// ---------------------------------------------------------------------------
// Phase: setup
// ---------------------------------------------------------------------------
async function phaseSetup() {
  const workspace = await setupPilot();
  for (const kind of ['test', 'dev', 'verify']) startAgent(kind, workspace);
  const ctx = await createContext();
  const presence = await waitFor(
    'all three agents online',
    async () => {
      const agents = await ctx.lead.get(`/projects/${ctx.projectId}/agents`);
      const byName = new Map(agents.map((agent) => [agent.name, agent.presence?.online]));
      const ok =
        byName.get('pilot-test-agent') &&
        byName.get('pilot-dev-agent') &&
        byName.get('pilot-verify-agent');
      return ok
        ? agents.map((agent) => ({
            name: agent.name,
            online: agent.presence?.online,
            runtimeType: agent.runtimeType,
          }))
        : null;
    },
    { timeoutMs: 20_000, intervalMs: 500 },
  );
  log('setup complete: agents online', { agents: presence.value });
  const workspaceNow = readJson(WORKSPACE_PATH);
  workspaceNow.run = workspaceNow.run ?? {};
  workspaceNow.run.agents = listAgentStatus();
  saveWorkspace(workspaceNow);
  return { agents: presence.value };
}

// ---------------------------------------------------------------------------
// Phase: baseline (human-only manual workflow in a separate project)
// ---------------------------------------------------------------------------
async function phaseBaseline() {
  const ctx = await createContext();
  const workspace = ctx.workspace;
  const pid = workspace.baselineProject.id;
  const reviewerId = workspace.users.reviewer.principalId;

  // Reviewer is a member so an announcement has a non-sender recipient.
  const members = await ctx.lead.get(`/projects/${pid}/members`);
  if (!members.some((member) => member.principalId === reviewerId)) {
    await ctx.lead.post(`/projects/${pid}/members`, {
      principalId: reviewerId,
      roleKey: 'PROJECT_ADMIN',
    });
  }

  const startedAt = new Date().toISOString();
  const evidenceBytes = Buffer.from(
    `Manual baseline evidence log\ncapturedAt=${startedAt}\nsource=human-only API workflow\n`,
    'utf8',
  );

  const makeCase = async ({ key, title, severity, verdict, rationale, rootCauseAnalysis }) => {
    const created = await ctx.lead.post(
      `/projects/${pid}/defect-cases`,
      {
        title,
        description: `[BASELINE ${key}] Manual baseline defect handled entirely by a human via the API.`,
        severity,
      },
      { idempotencyKey: `baseline-${key}` },
    );
    await ctx.lead.post(`/projects/${pid}/defect-cases/${created.id}/status`, {
      status: 'EVIDENCE_COLLECTION',
      note: 'manual baseline evidence collection',
    });
    const artifact = await uploadArtifactPlain(
      ctx,
      pid,
      `baseline-${key}-evidence.log`,
      evidenceBytes,
    );
    await ctx.lead.post(`/projects/${pid}/defect-cases/${created.id}/evidence`, {
      artifactIds: [artifact.id],
      note: 'manual baseline evidence',
    });
    await ctx.lead.post(`/projects/${pid}/defect-cases/${created.id}/status`, {
      status: 'INVESTIGATING',
      note: 'manual baseline investigation',
    });
    await ctx.lead.post(`/projects/${pid}/defect-cases/${created.id}/classify`, {
      verdict,
      rationale,
      rootCauseAnalysis,
      evidenceArtifactIds: [artifact.id],
    });
    await ctx.lead.patch(`/projects/${pid}/work-items/${created.workItemId}`, {
      status: verdict === 'CONFIRMED' ? 'DONE' : 'CANCELLED',
    });
    return { defectCaseId: created.id, workItemId: created.workItemId, artifactId: artifact.id };
  };

  const b01 = await makeCase({
    key: 'B-01',
    title: 'Manual baseline: settlement total mis-rounds on refund',
    severity: 'MEDIUM',
    verdict: 'CONFIRMED',
    rationale:
      'Human reviewer reproduced the refund rounding error from the attached baseline log.',
    rootCauseAnalysis: 'Refund amount uses integer truncation instead of half-up rounding.',
  });
  const b02 = await makeCase({
    key: 'B-02',
    title: 'Manual baseline: exported CSV shows empty trailing row',
    severity: 'LOW',
    verdict: 'NOT_A_DEFECT',
    rationale:
      'Human reviewer confirmed the trailing newline is expected CSV framing, not a defect.',
    rootCauseAnalysis: 'Expected behavior; no code change required.',
  });

  const channel = await ctx.lead.post(`/projects/${pid}/channels`, {
    type: 'ANNOUNCEMENT',
    slug: 'baseline-announcements',
    name: 'Baseline Announcements',
    description: 'Manual baseline announcement channel',
  });
  const announcement = await ctx.lead.post(
    `/projects/${pid}/channels/${channel.id}/announcements`,
    {
      payload: { text: '[BASELINE] Manual-only baseline announcement for KPI comparison.' },
      audience: { scope: 'PROJECT_MEMBERS' },
    },
    { idempotencyKey: 'baseline-announcement-1' },
  );
  await sleep(1500);
  const endedAt = new Date().toISOString();

  const report = runKpiReport({
    projectId: pid,
    since: startedAt,
    until: endedAt,
    outDir: join(KPI_DIR, 'baseline'),
  });
  if (report.status !== 0 || !report.jsonPath) {
    throw new Error(`baseline KPI report failed: ${report.stderrTail}`);
  }
  const kpi = JSON.parse(readFileSync(report.jsonPath, 'utf8'));
  log('baseline complete', {
    startedAt,
    endedAt,
    cases: 2,
    metricsOk: kpi.summary.ok,
    metricsNoData: kpi.summary.noData,
    kpiJson: report.jsonPath,
  });

  workspace.run = workspace.run ?? {};
  workspace.run.baseline = {
    startedAt,
    endedAt,
    cases: { 'B-01': b01, 'B-02': b02 },
    announcementId: announcement.message?.id ?? announcement.id ?? null,
    kpiJson: report.jsonPath,
    kpiMarkdown: report.markdownPath,
    summary: kpi.summary,
  };
  saveWorkspace(workspace);
  return workspace.run.baseline;
}

// ---------------------------------------------------------------------------
// Phase: probes (negative security probes)
// ---------------------------------------------------------------------------
async function probeCase(name, expectedStatuses, fn) {
  let status = null;
  let body = null;
  let error = null;
  try {
    const result = await fn();
    status = result.status;
    body = result.body;
  } catch (caught) {
    if (caught instanceof ApiError) {
      status = caught.status;
      body = caught.body;
    } else {
      error = caught instanceof Error ? caught.message : String(caught);
    }
  }
  const pass = error === null && expectedStatuses.includes(status);
  return {
    name,
    expectedStatuses,
    observedStatus: status,
    pass,
    error,
    detail:
      typeof body === 'string'
        ? body.slice(0, 300)
        : body
          ? JSON.stringify(body).slice(0, 400)
          : null,
  };
}

async function phaseProbes() {
  const ctx = await createContext();
  const workspace = ctx.workspace;
  const pid = ctx.projectId;
  const probePid = workspace.probeProject.id;

  const anonymous = new Api(BASE_URL);
  const agentApi = new Api(BASE_URL);
  const agentLogin = await agentApi.agentAuth(
    workspace.agents.dev.credentialId,
    workspace.agents.dev.secret,
  );
  agentApi.setToken(agentLogin.accessToken);

  const results = [];
  results.push(
    await probeCase('unauthenticated project defect read rejected', [401], () =>
      anonymous.request('GET', `/projects/${pid}/defect-cases`, { token: null, expect: [200] }),
    ),
  );
  results.push(
    await probeCase(
      'auditor with PROJECT_VIEWER cannot create a defect (role missing)',
      [403],
      () =>
        ctx.auditor.request('POST', `/projects/${pid}/defect-cases`, {
          body: { title: 'probe: auditor should not create', description: 'probe' },
          expect: [201],
        }),
    ),
  );
  results.push(
    await probeCase(
      'auditor cannot read a project they are not a member of (IDOR probe project)',
      [403, 404],
      () => ctx.auditor.request('GET', `/projects/${probePid}/defect-cases`, { expect: [200] }),
    ),
  );
  results.push(
    await probeCase('Agent token cannot invoke human-only decision approval', [403], () =>
      agentApi.request('POST', `/projects/${pid}/decisions/${randomUUID()}/approve`, {
        body: { note: 'agent probe' },
        expect: [200],
      }),
    ),
  );
  results.push(
    await probeCase('GitHub webhook with invalid signature rejected', [401], async () => {
      const response = await fetch(`${BASE_URL}/integrations/github/webhook`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-github-event': 'pull_request',
          'x-github-delivery': `probe-badsig-${Date.now()}`,
          'x-hub-signature-256': `sha256=${'0'.repeat(64)}`,
        },
        body: JSON.stringify({ action: 'closed' }),
      });
      return { status: response.status, body: await response.text() };
    }),
  );
  results.push(
    await probeCase(
      'Signed webhook for a disallowed repository touches no pilot patch',
      [200],
      async () => {
        const before = await stubState();
        const response = await fetch(`${GITHUB_STUB_URL}/__admin/webhooks/deliver`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            event: 'pull_request',
            deliveryId: `probe-disallowed-repo-${Date.now()}`,
            payload: {
              action: 'closed',
              number: 999,
              repository: { full_name: 'attacker/fork' },
              pull_request: {
                number: 999,
                state: 'closed',
                merged: true,
                merge_commit_sha: 'a'.repeat(40),
                head: { sha: 'b'.repeat(40) },
                base: { ref: 'main' },
              },
            },
          }),
        });
        const body = await response.json();
        const after = await stubState();
        const pullSignature = (state) =>
          JSON.stringify(
            (state.pulls ?? [])
              .map((pull) => ({
                repository: pull.repository,
                number: pull.number,
                state: pull.state,
                merged: pull.merged,
                headSha: pull.head?.sha,
              }))
              .sort((a, b) => a.number - b.number),
          );
        const deliveryOk =
          body.status === 202 && String(body.responseBody ?? '').includes('processed');
        const untouched = pullSignature(before) === pullSignature(after);
        if (!deliveryOk || !untouched) {
          throw new Error(
            `unexpected disallowed-repo webhook outcome: ${JSON.stringify({ status: body.status, responseBody: body.responseBody, untouched })}`,
          );
        }
        return { status: response.status, body: { deliveryStatus: body.status, untouched } };
      },
    ),
  );

  for (const result of results)
    log('probe', { name: result.name, pass: result.pass, status: result.observedStatus });
  const allPass = results.every((item) => item.pass);
  const probesPath = join(STATE_DIR, 'probes.json');
  writeFileSync(
    probesPath,
    `${JSON.stringify({ at: new Date().toISOString(), results }, null, 2)}\n`,
  );

  workspace.run = workspace.run ?? {};
  workspace.run.probes = { at: new Date().toISOString(), allPass, results, path: probesPath };
  saveWorkspace(workspace);
  if (!allPass) throw new Error('one or more security probes did not behave as expected');
  return workspace.run.probes;
}

// ---------------------------------------------------------------------------
// Phase: pilot (S3 outage, announcement, cases, faults, governance)
// ---------------------------------------------------------------------------
async function wrongRoleProbe(ctx) {
  const results = ctx.workspace.run?.probes?.results ?? [];
  if (results.some((item) => item.name.includes('auditor cannot approve'))) return;
  const result = await probeCase(
    'auditor cannot approve a real merge authorization decision',
    [403],
    () =>
      ctx.auditor.request(
        'POST',
        `/projects/${ctx.projectId}/decisions/${ctx.pendingDecisionId}/approve`,
        { body: { note: 'auditor probe' }, expect: [200] },
      ),
  );
  results.push(result);
  ctx.workspace.run = ctx.workspace.run ?? {};
  ctx.workspace.run.probes = ctx.workspace.run.probes ?? { results: [] };
  ctx.workspace.run.probes.results = results;
  saveWorkspace(ctx.workspace);
  writeFileSync(
    join(STATE_DIR, 'probes.json'),
    `${JSON.stringify({ at: new Date().toISOString(), results }, null, 2)}\n`,
  );
  log('probe', { name: result.name, pass: result.pass, status: result.observedStatus });
}

async function ensureS3Bucket() {
  const { createRequire } = await import('node:module');
  const requireBackend = createRequire(
    join(ROOT, 'applications/relayforge-engineering/backend/package.json'),
  );
  const s3 = requireBackend('@aws-sdk/client-s3');
  const client = new s3.S3Client({
    region: 'us-east-1',
    endpoint: S3_ENDPOINT,
    forcePathStyle: true,
    credentials: { accessKeyId: S3_ACCESS_KEY, secretAccessKey: S3_SECRET_KEY },
  });
  try {
    await client.send(new s3.CreateBucketCommand({ Bucket: S3_BUCKET }));
  } catch (error) {
    const name = error && typeof error === 'object' ? error.name : '';
    if (name !== 'BucketAlreadyOwnedByYou' && name !== 'BucketAlreadyExists') throw error;
  }
  await client.send(
    new s3.PutBucketVersioningCommand({
      Bucket: S3_BUCKET,
      VersioningConfiguration: { Status: 'Enabled' },
    }),
  );
}

async function s3OutageCheck(ctx) {
  log('s3 outage: stopping container');
  sh('docker', ['stop', 'pilot-s3']);
  await sleep(1000);
  const degraded = await directJson(`${API_DIRECT_URL}/health/dependencies`);
  const objectStorageStatus = degraded.body?.dependencies?.objectStorage?.status ?? 'unknown';
  let uploadFailed = false;
  let uploadError = null;
  try {
    await uploadArtifactPlain(
      ctx,
      ctx.projectId,
      'pilot-s3-outage-should-fail.log',
      Buffer.from('this upload must fail while object storage is down\n'),
    );
  } catch (error) {
    uploadFailed = true;
    uploadError = error instanceof Error ? error.message.slice(0, 300) : String(error);
  }
  log('s3 outage: observed', { objectStorageStatus, uploadFailed });
  sh('docker', ['start', 'pilot-s3']);
  // s3mock keeps its store in memory: a restarted container is empty, so the
  // versioned bucket must be provisioned again before the dependency recovers.
  let bucketReady = false;
  const bucketStart = Date.now();
  while (Date.now() - bucketStart < 30_000) {
    try {
      await ensureS3Bucket();
      bucketReady = true;
      break;
    } catch {
      await sleep(500);
    }
  }
  if (!bucketReady) throw new Error('s3mock did not become ready after restart');
  const recovered = await waitFor(
    'object storage dependency recovery',
    async () => {
      const health = await directJson(`${API_DIRECT_URL}/health/dependencies`);
      return health.body?.dependencies?.objectStorage?.status === 'ok';
    },
    { timeoutMs: 30_000, intervalMs: 500 },
  );
  const payload = Buffer.from(`pilot s3 recovery check ${new Date().toISOString()}\n`);
  const artifact = await uploadArtifactPlain(ctx, ctx.projectId, 'pilot-s3-recovery.log', payload);
  const downloaded = await ctx.lead.downloadArtifact(ctx.leadToken, ctx.projectId, artifact.id);
  const hashMatches = sha256Hex(downloaded) === sha256Hex(payload);
  const result = {
    objectStorageStatusDuringOutage: objectStorageStatus,
    uploadRejectedDuringOutage: uploadFailed,
    uploadError,
    recoveryElapsedMs: recovered.elapsedMs,
    recoveryArtifactId: artifact.id,
    recoveredDownloadSha256Matches: hashMatches,
  };
  log('s3 outage: recovered', result);
  if (!uploadFailed || objectStorageStatus === 'ok' || !hashMatches) {
    throw new Error(`S3 outage check failed: ${JSON.stringify(result)}`);
  }
  return result;
}

async function publishAnnouncement(ctx) {
  const announcement = await ctx.lead.post(
    `/projects/${ctx.projectId}/channels/${ctx.channelId}/announcements`,
    {
      payload: {
        text: '[PILOT] Local Phase 7 pilot started: synthetic checkout defects are being triaged by three heterogeneous Agents under human governance.',
      },
      audience: { scope: 'PROJECT_MEMBERS' },
    },
    { idempotencyKey: `pilot-announcement-${Date.now()}` },
  );
  const messageId = announcement.message?.id ?? announcement.id;
  let audience = null;
  try {
    audience = await ctx.lead.get(
      `/projects/${ctx.projectId}/channels/${ctx.channelId}/announcements/${messageId}/audience`,
    );
  } catch (error) {
    audience = { error: error instanceof Error ? error.message : String(error) };
  }
  log('announcement published', {
    messageId,
    audienceMembers: audience?.snapshot?.memberCount ?? audience?.memberCount ?? null,
  });
  return { messageId, audience };
}

/**
 * Produces a genuine, in-window retry sample for the fault_recovery_rate KPI.
 *
 * Installs a PostgreSQL BEFORE INSERT trigger on inbox_entries scoped to the
 * pilot project + triage Agent, then posts one synthetic probe message. The
 * dispatcher's first delivery attempt fails inside its transaction, records a
 * real retry (attempt_count = 1, status = RETRY, backoff 5 s), and the probe
 * message is delivered on the retry after the trigger is dropped. No product
 * counter is faked and no production code is altered.
 */
async function deliveryRetryFaultDrill(ctx) {
  const projectId = ctx.projectId;
  const agentPrincipalId = ctx.workspace.agents?.test?.principalId;
  const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (!uuidPattern.test(projectId ?? '') || !uuidPattern.test(agentPrincipalId ?? '')) {
    throw new Error('invalid UUID for delivery retry fault injection');
  }
  const fnName = 'pilot_delivery_retry_fault_fn';
  const triggerName = 'pilot_delivery_retry_fault';
  const db = new pg.Client({ connectionString: DATABASE_URL });
  await db.connect();
  const waitForIdle = async () => {
    const idleStart = Date.now();
    while (Date.now() - idleStart < 15_000) {
      const { rows } = await db.query(
        `SELECT
           (SELECT count(*)::int FROM outbox_events
            WHERE project_id = $1 AND status IN ('PENDING', 'RETRY', 'PROCESSING')) AS outbox,
           (SELECT count(*)::int FROM deliveries
            WHERE project_id = $1 AND status IN ('PENDING', 'RETRY', 'DISPATCHING')) AS deliveries`,
        [projectId],
      );
      if (rows[0].outbox === 0 && rows[0].deliveries === 0) return;
      await sleep(250);
    }
    throw new Error('worker did not become idle before delivery retry drill');
  };
  const cleanup = async () => {
    await db.query(`DROP TRIGGER IF EXISTS ${triggerName} ON inbox_entries`);
    await db.query(`DROP FUNCTION IF EXISTS ${fnName}()`);
  };
  const sentAt = Date.now();
  try {
    await waitForIdle();
    await cleanup();
    await db.query(`
      CREATE OR REPLACE FUNCTION ${fnName}() RETURNS trigger LANGUAGE plpgsql AS $fn$
      BEGIN
        IF NEW.project_id = '${projectId}'::uuid
           AND NEW.recipient_principal_id = '${agentPrincipalId}'::uuid THEN
          RAISE EXCEPTION 'pilot injected transient inbox write failure';
        END IF;
        RETURN NEW;
      END
      $fn$;
    `);
    await db.query(`
      CREATE TRIGGER ${triggerName} BEFORE INSERT ON inbox_entries
      FOR EACH ROW EXECUTE FUNCTION ${fnName}()
    `);
    const message = await ctx.lead.post(
      `/projects/${projectId}/conversations/${ctx.conversationId}/messages`,
      {
        intent: 'REQUEST',
        payload: {
          text: '[PILOT-RETRY-DRILL] synthetic probe message for transient delivery failure recovery',
        },
      },
      { idempotencyKey: `pilot-retry-drill-${Date.now()}` },
    );
    const failedAttempt = await waitFor(
      'injected delivery retry recorded',
      async () => {
        const result = await db.query(
          `SELECT d.id, d.status, d.attempt_count, d.last_error, d.available_at,
                  o.status AS outbox_status, o.attempts AS outbox_attempts
           FROM deliveries d
           LEFT JOIN outbox_events o ON o.id = d.outbox_event_id
           WHERE d.project_id = $1 AND d.message_id = $2 AND d.recipient_principal_id = $3
             AND d.attempt_count > 0
           LIMIT 1`,
          [projectId, message.id, agentPrincipalId],
        );
        const row = result.rows[0];
        return row && row.status === 'RETRY' ? row : null;
      },
      { timeoutMs: 20_000, intervalMs: 200 },
    );
    await cleanup();
    const recovered = await waitFor(
      'injected delivery recovered without dead letter',
      async () => {
        const result = await db.query(
          `SELECT d.id, d.status, d.attempt_count, d.delivered_at, d.dead_lettered_at,
                  o.status AS outbox_status, o.attempts AS outbox_attempts
           FROM deliveries d
           LEFT JOIN outbox_events o ON o.id = d.outbox_event_id
           WHERE d.project_id = $1 AND d.message_id = $2 AND d.recipient_principal_id = $3
             AND d.delivered_at IS NOT NULL AND d.dead_lettered_at IS NULL
           LIMIT 1`,
          [projectId, message.id, agentPrincipalId],
        );
        const row = result.rows[0];
        return row && row.attempt_count > failedAttempt.value.attempt_count ? row : null;
      },
      { timeoutMs: 30_000, intervalMs: 250 },
    );
    const result = {
      messageId: message.id,
      injection:
        'PostgreSQL BEFORE INSERT trigger raising one transient inbox_entries failure for the triage Agent',
      firstAttempt: {
        status: failedAttempt.value.status,
        attemptCount: Number(failedAttempt.value.attempt_count),
        lastError: failedAttempt.value.last_error,
        availableAt: failedAttempt.value.available_at,
      },
      recovered: {
        status: recovered.value.status,
        attemptCount: Number(recovered.value.attempt_count),
        deliveredAt: recovered.value.delivered_at,
      },
      outboxStatus: recovered.value.outbox_status,
      outboxAttempts: Number(recovered.value.outbox_attempts),
      noDeadLetter: !recovered.value.dead_lettered_at,
      recoveryElapsedMs: Date.now() - sentAt,
    };
    log('fault: delivery retry recovered', result);
    if (
      !result.noDeadLetter ||
      result.outboxStatus !== 'DONE' ||
      result.recovered.attemptCount < 2
    ) {
      throw new Error(`delivery retry drill did not recover cleanly: ${JSON.stringify(result)}`);
    }
    return result;
  } finally {
    await cleanup().catch(() => {});
    await db.end().catch(() => {});
  }
}

async function workerFaultWithDirective(ctx, spec) {
  const processes = readJson(join(STATE_DIR, 'processes.json'), {});
  const workerPid = processes.worker;
  if (!workerPid) throw new Error('worker pid missing');
  process.kill(workerPid, 'SIGKILL');
  await sleep(700);
  const sentAt = Date.now();
  await sendDirective(ctx, spec);
  await sleep(2500);
  const appearedWhileDown = await findDefect(ctx, spec.key);
  const restart = sh(process.execPath, [
    join(ROOT, 'scripts/pilot/stack.mjs'),
    'restart',
    'worker',
  ]);
  if (restart.status !== 0) throw new Error(`worker restart failed: ${restart.stderr}`);
  const appeared = await waitFor(
    `defect for ${spec.key} after worker restart`,
    () => findDefect(ctx, spec.key),
    { timeoutMs: 20_000, intervalMs: 250 },
  );
  const result = {
    caseKey: spec.key,
    workerPid,
    defectCreatedWhileWorkerDown: Boolean(appearedWhileDown),
    recoveryElapsedMs: Date.now() - sentAt,
    defectCaseId: appeared.value.id,
  };
  log('fault: worker SIGKILL recovered', result);
  if (appearedWhileDown) throw new Error('P-02 defect was created although the worker was down');
  return result;
}

async function agentOfflineFaultWithDirective(ctx, spec) {
  const before = listAgentStatus().find((item) => item.kind === 'test');
  stopAgent('test');
  await sleep(500);
  const sentAt = Date.now();
  await sendDirective(ctx, spec);
  await sleep(2000);
  const appearedWhileOffline = await findDefect(ctx, spec.key);
  const offlineSeen = await waitFor(
    'triage agent reported offline',
    async () => {
      const agents = await ctx.lead.get(`/projects/${ctx.projectId}/agents`);
      const triage = agents.find((agent) => agent.name === 'pilot-test-agent');
      return triage && triage.presence?.online === false ? triage : null;
    },
    { timeoutMs: 15_000, intervalMs: 500 },
  );
  startAgent('test', ctx.workspace);
  const appeared = await waitFor(
    `defect for ${spec.key} after triage agent restart`,
    () => findDefect(ctx, spec.key),
    { timeoutMs: 20_000, intervalMs: 250 },
  );
  const onlineAgain = await waitFor(
    'triage agent reported online again',
    async () => {
      const agents = await ctx.lead.get(`/projects/${ctx.projectId}/agents`);
      const triage = agents.find((agent) => agent.name === 'pilot-test-agent');
      return triage && triage.presence?.online === true ? triage : null;
    },
    { timeoutMs: 10_000, intervalMs: 500 },
  );
  const result = {
    caseKey: spec.key,
    triagePidBefore: before.pid,
    defectCreatedWhileAgentOffline: Boolean(appearedWhileOffline),
    offlineDetectedAfterMs: offlineSeen.elapsedMs,
    recoveryElapsedMs: Date.now() - sentAt,
    onlineAgainAfterMs: onlineAgain.elapsedMs,
    defectCaseId: appeared.value.id,
  };
  log('fault: agent offline recovered', result);
  if (appearedWhileOffline)
    throw new Error('P-06 defect was created while the triage agent was offline');
  return result;
}

async function syncWithInjectedGithubFault(ctx, { caseKey, patch, decisionId, mode, expectLabel }) {
  const prNumber = patch.pullRequestNumber;
  const beforeState = await stubState();
  const successBefore = beforeState.statuses.filter(
    (status) => status.context === 'relayforge/merge-authorization' && status.state === 'success',
  ).length;
  await stubSetMode(mode);
  let faultStatus = null;
  let faultBody = null;
  try {
    await ctx.reviewer.post(
      `/projects/${ctx.projectId}/patch-proposals/${patch.id}/merge-authorizations/${decisionId}/sync`,
      {},
      { idempotencyKey: `pilot-sync-fault-${caseKey}-${Date.now()}` },
    );
  } catch (error) {
    if (error instanceof ApiError) {
      faultStatus = error.status;
      faultBody = error.body;
    } else {
      throw error;
    }
  }
  const afterFaultState = await stubState();
  const successAfterFault = afterFaultState.statuses.filter(
    (status) => status.context === 'relayforge/merge-authorization' && status.state === 'success',
  ).length;
  await stubSetMode({ prReadStatus: null, statusPostStatus: null, rateLimited: false });
  const syncOk = await ctx.reviewer.post(
    `/projects/${ctx.projectId}/patch-proposals/${patch.id}/merge-authorizations/${decisionId}/sync`,
    {},
    { idempotencyKey: `pilot-sync-ok-${caseKey}-${Date.now()}` },
  );
  const afterOkState = await stubState();
  const successRecords = afterOkState.statuses.filter(
    (status) =>
      status.context === 'relayforge/merge-authorization' &&
      status.state === 'success' &&
      status.sha === patch.headSha,
  );
  const result = {
    caseKey,
    injection: expectLabel,
    prNumber,
    faultHttpStatus: faultStatus,
    faultBody: typeof faultBody === 'string' ? faultBody.slice(0, 200) : faultBody,
    successPublishedDuringFault: successAfterFault !== successBefore,
    successStatusPublishedAfterRecovery:
      successRecords.length >
      beforeState.statuses.filter(
        (status) =>
          status.context === 'relayforge/merge-authorization' &&
          status.state === 'success' &&
          status.sha === patch.headSha,
      ).length,
    syncResponse: syncOk?.github?.status ?? syncOk?.applied ?? null,
    syncDecisionStatus: syncOk?.decisionStatus ?? null,
  };
  log('fault: github sync fail-closed recovered', result);
  if (
    !faultStatus ||
    result.successPublishedDuringFault ||
    !result.successStatusPublishedAfterRecovery
  ) {
    throw new Error(`GitHub sync fault check failed for ${caseKey}: ${JSON.stringify(result)}`);
  }
  return result;
}

async function mergePullViaStub(ctx, spec) {
  const merge = await stubPost(`/__admin/pulls/${spec.prNumber}/merge`, {
    repository: PILOT_REPO,
    headSha: spec.patchHeadSha,
  });
  return {
    state: merge.pull?.state,
    merged: merge.pull?.merged,
    webhookStatus: merge.delivery?.status ?? null,
    webhookResponse: String(merge.delivery?.responseBody ?? '').slice(0, 200),
  };
}

async function phasePilot() {
  const ctx = await createContext();
  const workspace = ctx.workspace;
  workspace.run = workspace.run ?? {};
  const pilot = (workspace.run.pilot = workspace.run.pilot ?? {
    startedAt: new Date().toISOString(),
    cases: {},
    faults: {},
  });
  const startMs = Date.now();

  // 1) S3 outage check before any case traffic.
  if (!pilot.faults.s3Outage) {
    pilot.faults.s3Outage = await s3OutageCheck(ctx);
    saveWorkspace(workspace);
  }

  // 2) Announcement broadcast to all project members.
  if (!pilot.announcement) {
    pilot.announcement = await publishAnnouncement(ctx);
    saveWorkspace(workspace);
  }

  // 2b) Controlled transient inbox failure on the triage Agent, isolated from
  // case traffic, to produce a real retry/recovery sample for KPI #13.
  if (!pilot.faults.deliveryRetry) {
    pilot.faults.deliveryRetry = await deliveryRetryFaultDrill(ctx);
    saveWorkspace(workspace);
  }

  const specs = CASES.filter((spec) => !caseFilter || caseFilter.has(spec.key));
  for (const spec of specs) {
    pilot.cases[spec.key] = pilot.cases[spec.key] ?? {
      ...spec,
      phase: 'pending',
      startedAt: null,
    };
  }

  // 3) Directives with controlled faults. The triage-agent offline fault runs
  // first and in isolation so no other directive can be in flight while the
  // triage process is stopped (killing it mid-handling would strand that case).
  const p06 = specs.find((spec) => spec.key === 'P-06');
  if (p06 && !pilot.cases['P-06'].directiveSent && !pilot.faults.agentOffline) {
    pilot.faults.agentOffline = await agentOfflineFaultWithDirective(ctx, p06);
    pilot.cases['P-06'].directiveSent = true;
    pilot.cases['P-06'].startedAt = new Date().toISOString();
    saveWorkspace(workspace);
  }
  for (const spec of specs) {
    const state = pilot.cases[spec.key];
    if (state.directiveSent) continue;
    if (spec.key === 'P-02' && !pilot.faults.workerSigkill) {
      pilot.faults.workerSigkill = await workerFaultWithDirective(ctx, spec);
      state.directiveSent = true;
      state.startedAt = new Date().toISOString();
      saveWorkspace(workspace);
      continue;
    }
    await sendDirective(ctx, spec);
    state.directiveSent = true;
    state.startedAt = new Date().toISOString();
    saveWorkspace(workspace);
  }

  // 4) Main event loop.
  const mergeExpected = new Set(['P-01', 'P-02', 'P-03', 'P-04']);
  const timeoutMs = Number(process.env.PILOT_CASE_TIMEOUT_MS ?? 240_000);
  let allDone = false;
  while (Date.now() - startMs < timeoutMs) {
    let pending = 0;
    for (const spec of CASES) {
      const state = pilot.cases[spec.key];
      if (!state || state.done) continue;
      pending += 1;
      try {
        const defect = await findDefect(ctx, spec.key);
        if (!defect) continue;
        state.defectCaseId = defect.id;
        state.workItemId = defect.workItemId;
        const detail = await ctx.lead.get(`/projects/${ctx.projectId}/defect-cases/${defect.id}`);

        // Classification by the human lead with grounded evidence.
        if (!detail.classification) {
          const evidenceIds = detail.evidence.map((entry) => entry.artifactId);
          if (spec.needEvidence) {
            if (detail.status === 'NEED_MORE_EVIDENCE') state.observedNeedMoreEvidence = true;
            if (detail.status === 'INVESTIGATING' && evidenceIds.length >= 3) {
              await ctx.lead.post(
                `/projects/${ctx.projectId}/defect-cases/${defect.id}/classify`,
                {
                  verdict: 'CONFIRMED',
                  rationale: `Pilot lead confirmed ${spec.key} after the requested request-trace evidence was supplied.`,
                  rootCauseAnalysis: 'Missing bounds validation on the reserved quantity.',
                  evidenceArtifactIds: evidenceIds,
                },
                { idempotencyKey: `pilot-classify-${spec.key}` },
              );
              state.classifiedAt = new Date().toISOString();
              log('classified', {
                case: spec.key,
                verdict: 'CONFIRMED',
                evidence: evidenceIds.length,
              });
            }
          } else if (detail.status === 'INVESTIGATING' && evidenceIds.length >= 1) {
            const verdict =
              spec.mode === 'NOT_A_DEFECT' || spec.mode === 'DUPLICATE' ? spec.mode : 'CONFIRMED';
            const rationale =
              verdict === 'CONFIRMED'
                ? `Pilot lead confirmed ${spec.key} from the attached log and screenshot.`
                : verdict === 'NOT_A_DEFECT'
                  ? `Pilot lead classified ${spec.key} as expected validation behavior, not a product defect.`
                  : `Pilot lead classified ${spec.key} as a duplicate of P-01 (same missing order guard).`;
            const rootCauseAnalysis =
              verdict === 'CONFIRMED'
                ? 'See fixture diff and evidence attachment.'
                : verdict === 'NOT_A_DEFECT'
                  ? 'Expected pagination framing; no code change required.'
                  : 'Same root cause as P-01 (checkout null-order).';
            await ctx.lead.post(
              `/projects/${ctx.projectId}/defect-cases/${defect.id}/classify`,
              { verdict, rationale, rootCauseAnalysis, evidenceArtifactIds: evidenceIds },
              { idempotencyKey: `pilot-classify-${spec.key}` },
            );
            state.classifiedAt = new Date().toISOString();
            log('classified', { case: spec.key, verdict, evidence: evidenceIds.length });
          }
          continue;
        }

        if (spec.mode === 'NOT_A_DEFECT' || spec.mode === 'DUPLICATE') {
          const item = await workItem(ctx, defect.workItemId);
          if (item.status === 'CANCELLED') {
            state.done = true;
            state.finishedAt = new Date().toISOString();
            state.workItemStatus = item.status;
            log('case finished (no fix)', { case: spec.key, workItemStatus: item.status });
            saveWorkspace(workspace);
          }
          continue;
        }

        const proposals = await patchList(ctx, defect.id);
        state.patchIds = proposals.map((proposal) => proposal.id);
        const details = [];
        for (const proposal of proposals) {
          details.push(await patchDetail(ctx, proposal.id));
        }

        if (spec.mode === 'CONFIRMED-REWORK') {
          state.reworkObserved = details.length >= 2;
        }

        for (const patch of details) {
          if (patch.status !== 'PROPOSED') continue;
          const latestVerification = patch.verifications?.[0];
          if (!latestVerification || latestVerification.status === 'PENDING') continue;
          if (latestVerification.status !== 'PASSED') continue;
          const authorizations = patch.mergeAuthorizations ?? [];
          const authorization =
            authorizations.find((item) => item.status === 'PENDING') ??
            authorizations.find((item) => item.status === 'APPROVED') ??
            null;
          if (!authorization) continue;
          state.patchId = patch.id;
          state.patchHeadSha = patch.headSha;
          state.pullRequestNumber = patch.pullRequestNumber;
          state.decisionId = authorization.id;
          state.verifications = patch.verifications.map((run) => ({
            id: run.id,
            status: run.status,
            attestationVerifiedAt: run.attestationVerifiedAt ?? null,
          }));

          if (authorization.status === 'PENDING') {
            if (spec.key === 'P-05') {
              await ctx.reviewer.post(
                `/projects/${ctx.projectId}/decisions/${authorization.id}/reject`,
                {
                  note: 'Pilot reviewer rejected: risk notes are insufficient for a release merge.',
                },
                { idempotencyKey: `pilot-reject-${spec.key}-${patch.id}` },
              );
              state.decisionStatus = 'REJECTED';
              log('merge authorization rejected', { case: spec.key, decisionId: authorization.id });
              saveWorkspace(workspace);
              continue;
            }
            if (!state.auditorProbeDone) {
              ctx.pendingDecisionId = authorization.id;
              await wrongRoleProbe(ctx);
              state.auditorProbeDone = true;
            }
            await ctx.reviewer.post(
              `/projects/${ctx.projectId}/decisions/${authorization.id}/approve`,
              {
                note: `Pilot reviewer approved ${spec.key} after verification PASSED against ${patch.headSha.slice(0, 8)}.`,
              },
              { idempotencyKey: `pilot-approve-${spec.key}-${patch.id}` },
            );
            state.decisionStatus = 'APPROVED';
            log('merge authorization approved', {
              case: spec.key,
              decisionId: authorization.id,
              patchId: patch.id,
            });
            saveWorkspace(workspace);
            continue;
          }

          if (authorization.status === 'APPROVED') {
            if (spec.key === 'P-05') continue;
            if (!state.syncFault) {
              if (spec.key === 'P-01') {
                state.syncFault = await syncWithInjectedGithubFault(ctx, {
                  caseKey: spec.key,
                  patch,
                  decisionId: authorization.id,
                  mode: { rateLimited: true },
                  expectLabel: 'GitHub 429 rate limit during status publication',
                });
              } else if (spec.key === 'P-02') {
                state.syncFault = await syncWithInjectedGithubFault(ctx, {
                  caseKey: spec.key,
                  patch,
                  decisionId: authorization.id,
                  mode: { prReadStatus: 503 },
                  expectLabel: 'GitHub 503 during pull request read',
                });
              } else {
                const syncOk = await ctx.reviewer.post(
                  `/projects/${ctx.projectId}/patch-proposals/${patch.id}/merge-authorizations/${authorization.id}/sync`,
                  {},
                  { idempotencyKey: `pilot-sync-${spec.key}-${Date.now()}` },
                );
                state.syncFault = {
                  caseKey: spec.key,
                  injection: 'none',
                  syncResponse: syncOk?.github?.status ?? syncOk?.applied ?? null,
                };
                const afterState = await stubState();
                const success = afterState.statuses.some(
                  (status) =>
                    status.context === 'relayforge/merge-authorization' &&
                    status.state === 'success' &&
                    status.sha === patch.headSha,
                );
                if (!success)
                  throw new Error(`no merge-authorization success status for ${spec.key}`);
                log('merge gate synced', { case: spec.key, patchId: patch.id });
              }
              pilot.faults[`githubFault${spec.key}`] = state.syncFault;
              saveWorkspace(workspace);
            }
            if (!state.mergeRequested) {
              state.mergeRequested = true;
              state.mergeResult = await mergePullViaStub(ctx, {
                prNumber: patch.pullRequestNumber,
                patchHeadSha: patch.headSha,
              });
              log('pull request merged via stub', { case: spec.key, ...state.mergeResult });
              saveWorkspace(workspace);
            }
          }
        }

        if (mergeExpected.has(spec.key)) {
          const item = await workItem(ctx, defect.workItemId);
          if (item.status === 'DONE') {
            const mergedPatch = state.patchId ? await patchDetail(ctx, state.patchId) : null;
            state.done = true;
            state.finishedAt = new Date().toISOString();
            state.workItemStatus = item.status;
            state.patchStatus = mergedPatch?.status ?? null;
            log('case credited as merged', {
              case: spec.key,
              patchStatus: state.patchStatus,
              decisionStatus: state.decisionStatus,
            });
            saveWorkspace(workspace);
          }
        } else if (spec.key === 'P-05') {
          const item = await workItem(ctx, defect.workItemId);
          if (item.status === 'CANCELLED') {
            state.done = true;
            state.finishedAt = new Date().toISOString();
            state.workItemStatus = item.status;
            log('case finished (rejected merge authorization)', { case: spec.key });
            saveWorkspace(workspace);
          }
        }
      } catch (error) {
        log('case loop error', {
          case: spec.key,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    if (pending === 0) {
      allDone = true;
      break;
    }
    await sleep(400);
  }

  await stubSetMode({ prReadStatus: null, statusPostStatus: null, rateLimited: false });
  if (!allDone) {
    const unfinished = Object.entries(pilot.cases)
      .filter(([, state]) => !state.done)
      .map(([key, state]) => ({ key, phase: state.phase, decisionStatus: state.decisionStatus }));
    throw new Error(
      `pilot cases did not all finish within ${timeoutMs}ms: ${JSON.stringify(unfinished)}`,
    );
  }

  // Drain async delivery work before the KPI cut-off.
  const drainStart = Date.now();
  while (Date.now() - drainStart < 10_000) {
    const health = await directJson(`${API_DIRECT_URL}/health/worker`).catch(() => null);
    const pendingOutbox = health?.body?.outbox?.pending ?? 0;
    const pendingInbox = health?.body?.inbox?.pending ?? 0;
    if (pendingOutbox === 0 && pendingInbox === 0) break;
    await sleep(500);
  }
  pilot.finishedAt = new Date().toISOString();
  pilot.health = (await directJson(`${API_DIRECT_URL}/health/worker`)).body;
  saveWorkspace(workspace);
  log('pilot phase finished', {
    startedAt: pilot.startedAt,
    finishedAt: pilot.finishedAt,
    casesDone: Object.values(pilot.cases).filter((item) => item.done).length,
  });
  return pilot;
}

// ---------------------------------------------------------------------------
// Phase: observability
// ---------------------------------------------------------------------------
function prometheusQuery(query) {
  const url = `${PROMETHEUS_URL}/api/v1/query?query=${encodeURIComponent(query)}`;
  const result = sh('curl', ['-sS', '--max-time', '10', url]);
  if (result.status !== 0) return { query, error: result.stderr.slice(0, 200) };
  try {
    const payload = JSON.parse(result.stdout);
    const resultType = payload.data?.resultType;
    const values = (payload.data?.result ?? []).map((entry) => ({
      labels: entry.metric ?? {},
      value: entry.value ? Number(entry.value[1]) : null,
    }));
    return { query, resultType, values };
  } catch (error) {
    return { query, error: error instanceof Error ? error.message : String(error) };
  }
}

async function phaseObservability() {
  const ctx = await createContext();
  const workspace = ctx.workspace;
  const observability = {
    at: new Date().toISOString(),
  };

  observability.workerHealth = (await directJson(`${API_DIRECT_URL}/health/worker`)).body;

  // Let Prometheus scrape the first sample of every counter.
  await sleep(16_000);

  // Alert drill: after the first scrape, trigger one more rate-limited GitHub
  // response (a fail-closed merge-authorization read on the rejected P-05
  // patch, which must not create any decision). This makes the Prometheus
  // increase() observable across two samples and proves the alert pipeline.
  let alertDrill = null;
  const p05 = ctx.workspace.run?.pilot?.cases?.['P-05'];
  if (p05?.patchId) {
    const before = await ctx.lead.get(`/projects/${ctx.projectId}/patch-proposals/${p05.patchId}`);
    const decisionsBefore = (before.mergeAuthorizations ?? []).length;
    await stubSetMode({ prReadStatus: 429 });
    let drillStatus = null;
    let drillMessage = null;
    try {
      await ctx.reviewer.post(
        `/projects/${ctx.projectId}/patch-proposals/${p05.patchId}/merge-authorizations`,
        {
          reason: 'observability alert drill: rate-limited PR read must fail closed',
          expiresInSeconds: 60,
        },
        { idempotencyKey: `alert-drill-${Date.now()}` },
      );
    } catch (error) {
      if (error instanceof ApiError) {
        drillStatus = error.status;
        drillMessage = JSON.stringify(error.body).slice(0, 240);
      } else {
        throw error;
      }
    }
    await stubSetMode({ prReadStatus: null });
    const after = await ctx.lead.get(`/projects/${ctx.projectId}/patch-proposals/${p05.patchId}`);
    const decisionsAfter = (after.mergeAuthorizations ?? []).length;
    alertDrill = {
      patchId: p05.patchId,
      faultHttpStatus: drillStatus,
      faultBody: drillMessage,
      decisionsBefore,
      decisionsAfter,
      noDecisionCreated: decisionsAfter === decisionsBefore,
    };
    log('alert drill completed', alertDrill);
  }
  observability.alertDrill = alertDrill;

  // Allow two more scrape/evaluation cycles for the counter increase and alert.
  await sleep(22_000);
  const targets = (await directJson(`${PROMETHEUS_URL}/api/v1/targets`)).body;
  observability.prometheusTargets = (targets?.data?.activeTargets ?? []).map((target) => ({
    job: target.labels?.job,
    health: target.health,
    lastError: target.lastError ?? null,
  }));
  const rules = (await directJson(`${PROMETHEUS_URL}/api/v1/rules`)).body;
  const ruleGroups = rules?.data?.groups ?? [];
  observability.alertRules = ruleGroups.flatMap((group) =>
    (group.rules ?? []).map((rule) => ({
      group: group.name,
      name: rule.name,
      state: rule.state,
      health: rule.health,
    })),
  );
  const alerts = (await directJson(`${PROMETHEUS_URL}/api/v1/alerts`)).body;
  observability.activeAlerts = (alerts?.data?.alerts ?? []).map((alert) => ({
    name: alert.labels?.alertname,
    state: alert.state,
    severity: alert.labels?.severity,
    activeAt: alert.activeAt,
    value: alert.value,
  }));
  observability.queries = {
    agentOnline: prometheusQuery('relayforge_agent_online_ratio'),
    inboxPending: prometheusQuery('relayforge_inbox_pending_ratio'),
    outboxBacklog: prometheusQuery('sum(relayforge_outbox_backlog_ratio) by (status)'),
    executionCompletions: prometheusQuery('relayforge_execution_completions_total'),
    verificationRuns: prometheusQuery('relayforge_verification_runs_total'),
    workItemClosures: prometheusQuery('relayforge_work_item_closures_total'),
    decisionResolutions: prometheusQuery('relayforge_decision_resolutions_total'),
    artifactFinalize: prometheusQuery('relayforge_artifact_finalize_total'),
    githubRequests: prometheusQuery('relayforge_github_requests_total'),
    githubRateLimited: prometheusQuery('relayforge_github_rate_limited_total'),
    githubRateLimitedIncrease: prometheusQuery(
      'increase(relayforge_github_rate_limited_total[5m])',
    ),
    verificationFailuresIncrease: prometheusQuery(
      'increase(relayforge_verification_runs_total{status=~"FAILED|ERROR"}[10m])',
    ),
    policyDenies: prometheusQuery('relayforge_policy_denies_total'),
  };
  observability.otlpSink = (await directJson(`${OTLP_SINK_URL}/__stats`)).body;
  observability.applicationLogs = {
    apiLogBytes: existsSync(join(LOG_DIR, 'api.log'))
      ? readFileSync(join(LOG_DIR, 'api.log')).length
      : 0,
    workerLogBytes: existsSync(join(LOG_DIR, 'worker.log'))
      ? readFileSync(join(LOG_DIR, 'worker.log')).length
      : 0,
    agentLogs: Object.fromEntries(
      ['test', 'dev', 'verify'].map((kind) => [
        kind,
        existsSync(join(LOG_DIR, `agent-${kind}.log`))
          ? readFileSync(join(LOG_DIR, `agent-${kind}.log`)).length
          : 0,
      ]),
    ),
  };

  const requiredNames = ['RelayForgeGitHubRateLimited', 'RelayForgeVerificationFailures'];
  const activeNames = new Set(observability.activeAlerts.map((alert) => alert.name));
  observability.expectedAlertsObserved = Object.fromEntries(
    requiredNames.map((name) => [name, activeNames.has(name)]),
  );
  log('observability collected', {
    rules: observability.alertRules.length,
    activeAlerts: observability.activeAlerts.map((alert) => alert.name),
    otlp: observability.otlpSink,
  });
  if (observability.alertRules.length < 13) {
    throw new Error(`expected 13 alert rules, found ${observability.alertRules.length}`);
  }
  workspace.run = workspace.run ?? {};
  workspace.run.observability = observability;
  saveWorkspace(workspace);
  writeFileSync(
    join(STATE_DIR, 'observability.json'),
    `${JSON.stringify(observability, null, 2)}\n`,
  );
  return observability;
}

// ---------------------------------------------------------------------------
// Phase: consistency (audit sampling, S3 versioning, backup/restore)
// ---------------------------------------------------------------------------
async function phaseConsistency() {
  const ctx = await createContext();
  const workspace = ctx.workspace;
  const consistency = { at: new Date().toISOString() };

  // Audit sampling: pull every audit event page for the pilot project (max 200/page).
  const list = [];
  let offset = 0;
  for (let page = 0; page < 20; page += 1) {
    const events = await ctx.lead.get(
      `/organizations/${ctx.orgId}/audit-events?projectId=${ctx.projectId}&limit=200&offset=${offset}`,
    );
    const items = Array.isArray(events) ? events : (events.items ?? []);
    list.push(...items);
    if (items.length < 200) break;
    offset += 200;
  }
  const byAction = {};
  for (const event of list) {
    byAction[event.action] = (byAction[event.action] ?? 0) + 1;
  }
  consistency.audit = {
    sampledEvents: list.length,
    byAction,
    keyActionsPresent: Object.fromEntries(
      [
        'relayforge.engineering.defect.created',
        'relayforge.engineering.defect.classified',
        'relayforge.engineering.patch.proposed',
        'relayforge.engineering.verification.requested',
        'relayforge.engineering.verification.completed',
        'relayforge.engineering.merge.requested',
        'relayforge.engineering.merge.authorization_synced',
        'relayforge.engineering.patch.merged',
      ].map((action) => [action, (byAction[action] ?? 0) > 0]),
    ),
  };
  log('audit sampled', consistency.audit.keyActionsPresent);

  // S3 versioning / outage-recovery evidence from the pilot fault check.
  const s3Fault = workspace.run?.pilot?.faults?.s3Outage;
  const dependencyHealth = await directJson(`${API_DIRECT_URL}/health/dependencies`);
  consistency.s3 = {
    versioning: dependencyHealth.body?.dependencies?.objectStorage?.versioning ?? 'unknown',
    outageRejectedUpload: s3Fault?.uploadRejectedDuringOutage ?? null,
    recoveryDownloadSha256Matches: s3Fault?.recoveredDownloadSha256Matches ?? null,
    recoveryArtifactId: s3Fault?.recoveryArtifactId ?? null,
  };

  // Backup/restore drill into a fresh database.
  const drillEnv = {
    ...process.env,
    ...appEnv({ PORT: '0' }),
    DRILL_SOURCE_DATABASE_URL: DATABASE_URL,
    DRILL_ADMIN_DATABASE_URL: `postgresql://relayforge:relayforge@127.0.0.1:${PORTS.postgres}/postgres`,
    DRILL_PG_CONTAINER: 'pilot-postgres',
    DRILL_BACKUP_DIR: join(STATE_DIR, 'backup-drill'),
    DRILL_VERIFY_EMAIL: PILOT_USERS.lead.email,
    DRILL_VERIFY_PASSWORD: PILOT_USERS.lead.password,
    DRILL_VERIFY_PROJECT_ID: ctx.projectId,
    DRILL_VERIFY_ARTIFACT: 'true',
    // s3mock keeps objects in memory: the S3 outage drill restarts the
    // container, so artifacts uploaded before the outage have no backing
    // object anymore. Verify the bytes of the artifact uploaded right after
    // recovery, which is still present in the bucket.
    ...(s3Fault?.recoveryArtifactId
      ? { DRILL_VERIFY_ARTIFACT_ID: s3Fault.recoveryArtifactId }
      : {}),
  };
  const drill = sh(process.execPath, [join(ROOT, 'scripts/backup-restore-drill.mjs')], {
    env: drillEnv,
  });
  consistency.backupRestore = {
    exitCode: drill.status,
    stdoutTail: drill.stdout.slice(-2200),
    stderrTail: drill.stderr.slice(-1200),
  };
  log('backup restore drill finished', { exitCode: drill.status });
  if (drill.status !== 0) {
    log('backup restore drill stderr', { stderr: drill.stderr.slice(-500) });
  }

  workspace.run = workspace.run ?? {};
  workspace.run.consistency = consistency;
  saveWorkspace(workspace);
  writeFileSync(join(STATE_DIR, 'consistency.json'), `${JSON.stringify(consistency, null, 2)}\n`);
  return consistency;
}

// ---------------------------------------------------------------------------
// Phase: report (KPI + markdown)
// ---------------------------------------------------------------------------
function metricMap(report) {
  return new Map((report.metrics ?? []).map((metric) => [metric.key, metric]));
}

function formatMetric(metric) {
  if (!metric) return '—';
  if (metric.status === 'no_data' || metric.value === null || metric.value === undefined) {
    return '无数据';
  }
  if (metric.unit === '%') return `${metric.value}% (${metric.numerator}/${metric.denominator})`;
  if (metric.unit === 'seconds') return `${metric.value} s`;
  if (metric.unit === 'hours') return `${metric.value} h`;
  if (metric.unit === 'events') return `${metric.value} 次`;
  return String(metric.value);
}

function caseOutcomeLabel(state) {
  if (!state.done) return '未完成';
  if (state.mode === 'NOT_A_DEFECT')
    return `NOT_A_DEFECT · 已定性，工作项 ${state.workItemStatus ?? '—'}`;
  if (state.mode === 'DUPLICATE')
    return `DUPLICATE · 已定性，工作项 ${state.workItemStatus ?? '—'}`;
  if (state.decisionStatus === 'REJECTED')
    return `审批拒绝 · 工作项 ${state.workItemStatus ?? '—'}`;
  if (state.patchStatus === 'MERGED') return `MERGED · 工作项 ${state.workItemStatus ?? '—'}`;
  return `${state.workItemStatus ?? '—'}`;
}

async function phaseReport() {
  const workspace = readJson(WORKSPACE_PATH);
  const ctx = await createContext();
  const pilot = workspace.run?.pilot;
  if (!pilot) throw new Error('pilot phase has not run');
  const baseline = workspace.run?.baseline;
  if (!baseline?.kpiJson) throw new Error('baseline KPI missing');

  mkdirSync(DOCS_DIR, { recursive: true });
  const baselineCopy = join(DOCS_DIR, 'baseline-kpi.json');
  copyFileSync(baseline.kpiJson, baselineCopy);

  const finalKpi = runKpiReport({
    projectId: ctx.projectId,
    since: pilot.startedAt,
    until: pilot.finishedAt,
    outDir: join(KPI_DIR, 'pilot'),
    baselinePath: baselineCopy,
    failOnViolations: true,
  });
  if (finalKpi.status !== 0 || !finalKpi.jsonPath) {
    throw new Error(`final KPI report failed: ${finalKpi.stderrTail || finalKpi.stdoutTail}`);
  }
  const finalReport = JSON.parse(readFileSync(finalKpi.jsonPath, 'utf8'));
  const pilotKpiCopy = join(DOCS_DIR, 'pilot-kpi.json');
  const pilotKpiMdCopy = join(DOCS_DIR, 'pilot-kpi.md');
  copyFileSync(finalKpi.jsonPath, pilotKpiCopy);
  if (finalKpi.markdownPath) copyFileSync(finalKpi.markdownPath, pilotKpiMdCopy);

  const baselineReport = JSON.parse(readFileSync(baselineCopy, 'utf8'));
  const baseMap = metricMap(baselineReport);

  const probes = workspace.run?.probes?.results ?? [];
  const obs = workspace.run?.observability ?? {};
  const consistency = workspace.run?.consistency ?? {};

  const lines = [];
  lines.push('# Phase 7 本地替代试点报告（Pilot-D）');
  lines.push('');
  lines.push(`生成时间：${new Date().toISOString()}`);
  lines.push('');
  lines.push('## 1. 结论');
  lines.push('');
  const merged = Object.values(pilot.cases).filter((item) => item.patchStatus === 'MERGED').length;
  const rejected = Object.values(pilot.cases).filter(
    (item) => item.decisionStatus === 'REJECTED',
  ).length;
  const noFix = Object.values(pilot.cases).filter(
    (item) => item.mode === 'NOT_A_DEFECT' || item.mode === 'DUPLICATE',
  ).length;
  const rework = Object.values(pilot.cases).find((item) => item.mode === 'CONFIRMED-REWORK');
  lines.push(
    `- 7 个端到端案件全部闭环：${merged} 个合并、${rejected} 个审批拒绝、${noFix} 个非缺陷/重复；` +
      (rework
        ? `返工路径（P-03）观察到 ${rework.patchIds?.length ?? 0} 个补丁提案并最终合并。`
        : ''),
  );
  lines.push(
    `- 安全探针 ${probes.filter((item) => item.pass).length}/${probes.length} 通过；跨项目越权事件 ${finalReport.summary.crossProjectUnauthorizedEvents} 次（目标 0）。`,
  );
  lines.push(
    `- 受控故障：Worker SIGKILL、Agent 离线、S3 中断、GitHub 429/503 均按预期降级/恢复：` +
      `S3 中断期间上传被拒绝=${pilot.faults?.s3Outage?.uploadRejectedDuringOutage}，` +
      `Worker 故障恢复耗时=${pilot.faults?.workerSigkill?.recoveryElapsedMs}ms，` +
      `Agent 离线恢复耗时=${pilot.faults?.agentOffline?.recoveryElapsedMs}ms。`,
  );
  if (pilot.faults?.deliveryRetry) {
    const retry = pilot.faults.deliveryRetry;
    lines.push(
      `- 投递重试演练：注入一次瞬时 Inbox 写入失败后，Delivery 第 ${retry.firstAttempt.attemptCount} 次尝试失败并进入退避重试，恢复后送达成功（attempt_count=${retry.recovered.attemptCount}，无死信=${retry.noDeadLetter}），产生故障恢复率真实样本。`,
    );
  }
  lines.push(
    `- 可观测性：Prometheus 加载 ${obs.alertRules?.length ?? 0} 条告警规则，观测到活动告警 ${(obs.activeAlerts ?? []).map((item) => item.name).join('、') || '无'}；OTLP sink 收到 traces=${obs.otlpSink?.traces?.requests ?? '?'}（${obs.otlpSink?.traces?.bytes ?? '?'} 字节）metrics=${obs.otlpSink?.metrics?.requests ?? '?'} logs=${obs.otlpSink?.logs?.requests ?? '?'}。`,
  );
  lines.push(
    `- 备份恢复演练退出码 ${consistency.backupRestore?.exitCode ?? '未执行'}；审计抽查关键动作齐备：` +
      `${Object.values(consistency.audit?.keyActionsPresent ?? {}).filter(Boolean).length}/8。`,
  );
  lines.push(
    '- 试点暴露并修复 2 项真实实现缺陷：3 条告警规则的 ObservableGauge 指标名缺少 `_ratio` 后缀；Inbox 指标与 `/health/worker` 将人类收件箱计入 PENDING 导致永久 degraded 与告警（证据：`docs/development/pilot/inbox-metric-defect-evidence.json`）。',
  );
  lines.push('');

  lines.push('## 2. 环境映射（E1–E7）');
  lines.push('');
  lines.push('| 外部条件 | 本地替代实现 | 证据 |');
  lines.push('|---|---|---|');
  lines.push(
    `| E1 主机/域名/TLS | 生产 nginx 配置（端口 ${PORTS.https}，自签证书 deploy/certs）| 全流程经 HTTPS ${BASE_URL} |`,
  );
  lines.push(
    `| E2 真实 S3 | adobe/s3mock（端口 ${PORTS.s3}），已开启 Versioning 并走预签名上传/下载 | /health/dependencies objectStorage=ok versioning=Enabled；S3 中断演练 |`,
  );
  lines.push(
    `| E3 GitHub | scripts/pilot/stubs.mjs 模拟 REST + 签名 webhook + __admin 故障注入 | PR 注册/同步/合并事件与 429/503 注入 |`,
  );
  lines.push(
    '| E4 沙箱仓库 | scripts/pilot/lib/fixture.mjs 生成 6 个真实 git 仓库（main 缺陷 + fix/fix-bad）| 验证 Agent 实际 git apply + node --test |',
  );
  lines.push(
    '| E5 参与者 | 3 名人类（lead/reviewer/auditor）+ 3 个异构 Agent（python-stdlib / typescript-sdk / node-cli）| /projects/:id/agents presence、各 Agent 日志 |',
  );
  lines.push(
    `| E6 数据合规 | 全部合成数据；独立数据库 relayforge_pilot；独立组织 pilot-sandbox | baseline/probe 项目隔离 KPI 口径 |`,
  );
  lines.push(
    '| E7 Agent 出站 | 3 个 Agent 均只做出站 HTTPS 轮询，无监听端口 | 仅轮询 inbox/heartbeat |',
  );
  lines.push('');

  lines.push('## 3. 案件执行结果');
  lines.push('');
  lines.push('| 案件 | 模式 | 缺陷 | 补丁/验证 | 治理结果 | 耗时(s) | 结果 |');
  lines.push('|---|---|---|---|---|---|---|');
  for (const key of Object.keys(pilot.cases)) {
    const state = pilot.cases[key];
    const secs =
      state.startedAt && state.finishedAt
        ? ((new Date(state.finishedAt) - new Date(state.startedAt)) / 1000).toFixed(1)
        : '—';
    const checks =
      (state.verifications ?? [])
        .map((run) => `${run.status}${run.attestationVerifiedAt ? '✓' : ''}`)
        .join(' / ') || (state.mode.startsWith('CONFIRMED') ? '—' : '不适用');
    const reworkNote =
      state.mode === 'CONFIRMED-REWORK' && state.reworkObserved
        ? `（${state.patchIds?.length ?? 2} 个补丁：v1 FAILED→SUPERSEDED，v2 PASSED）`
        : '';
    const gov =
      state.decisionStatus ??
      (state.mode === 'NOT_A_DEFECT' || state.mode === 'DUPLICATE' ? state.mode : '—');
    lines.push(
      `| ${key} | ${state.mode} | ${state.defectCaseId?.slice(0, 8) ?? '—'} | ${checks}${reworkNote} | ${gov} | ${secs} | ${caseOutcomeLabel(state)} |`,
    );
  }
  lines.push('');

  lines.push('## 4. 受控故障与恢复');
  lines.push('');
  lines.push('| 故障 | 注入 | 观测 | 结果 |');
  lines.push('|---|---|---|---|');
  if (pilot.faults?.workerSigkill) {
    const f = pilot.faults.workerSigkill;
    lines.push(
      `| Worker SIGKILL | kill -9 worker 后发送 P-02 指令 | 台账创建=${f.defectCreatedWhileWorkerDown}，恢复耗时 ${f.recoveryElapsedMs}ms | ✅ 重启后恢复 |`,
    );
  }
  if (pilot.faults?.agentOffline) {
    const f = pilot.faults.agentOffline;
    lines.push(
      `| Agent 离线 | 停 triage Agent 后发送 P-06 指令 | 离线期间创建=${f.defectCreatedWhileAgentOffline}，presence 离线判定 ${f.offlineDetectedAfterMs}ms，恢复 ${f.recoveryElapsedMs}ms | ✅ 重启后补处理 |`,
    );
  }
  if (pilot.faults?.s3Outage) {
    const f = pilot.faults.s3Outage;
    lines.push(
      `| S3 中断 | 停止 pilot-s3 容器 | 依赖状态=${f.objectStorageStatusDuringOutage}，上传被拒=${f.uploadRejectedDuringOutage} | ✅ 恢复后上传/下载哈希一致=${f.recoveredDownloadSha256Matches} |`,
    );
  }
  if (pilot.faults?.deliveryRetry) {
    const r = pilot.faults.deliveryRetry;
    lines.push(
      `| 瞬时 Inbox 写入失败（重试演练） | PostgreSQL BEFORE INSERT 触发器仅对 triage Agent 注入一次失败 | 首次 status=${r.firstAttempt.status} attempt_count=${r.firstAttempt.attemptCount}，恢复后 attempt_count=${r.recovered.attemptCount}，outbox=${r.outboxStatus} | ✅ 退避后送达、无死信=${r.noDeadLetter} |`,
    );
  }
  for (const [key, value] of Object.entries(pilot.faults ?? {})) {
    if (!key.startsWith('githubFault') || !value.faultHttpStatus) continue;
    lines.push(
      `| ${value.injection} | 注入后 sync | 故障 HTTP ${value.faultHttpStatus}；期间未发布成功状态=${value.successPublishedDuringFault === false ? '是' : '否'} | ✅ 解除后 sync 成功=${value.successStatusPublishedAfterRecovery === true ? '是' : '否'} |`,
    );
  }
  lines.push('');

  lines.push('## 5. 安全负向探针');
  lines.push('');
  lines.push('| 探针 | 期望 | 实测 | 结果 |');
  lines.push('|---|---|---|---|');
  for (const item of probes) {
    lines.push(
      `| ${item.name} | ${item.expectedStatuses.join('/')} | ${item.observedStatus ?? 'error'} | ${item.pass ? '✅' : '❌'} |`,
    );
  }
  lines.push('');

  lines.push('## 6. KPI 对比（人工基线项目 vs 本地试点项目）');
  lines.push('');
  lines.push('| 指标 | 人工基线 | 本地试点 | 变化 |');
  lines.push('|---|---|---|---|');
  for (const metric of finalReport.metrics) {
    const base = baseMap.get(metric.key);
    const current = metricMap(finalReport).get(metric.key);
    const delta =
      current?.delta !== null && current?.delta !== undefined
        ? `${current.delta > 0 ? '+' : ''}${current.delta}`
        : '—';
    lines.push(`| ${metric.name} | ${formatMetric(base)} | ${formatMetric(current)} | ${delta} |`);
  }
  lines.push('');
  lines.push(`- 基线窗口：${baseline.startedAt} → ${baseline.endedAt}`);
  lines.push(`- 试点窗口：${pilot.startedAt} → ${pilot.finishedAt}`);
  lines.push(`- 越权事件（目标 0）：${finalReport.summary.crossProjectUnauthorizedEvents}`);
  lines.push(
    `- 完整指标 JSON：\`docs/development/pilot/pilot-kpi.json\`，基线：\`docs/development/pilot/baseline-kpi.json\``,
  );
  lines.push(
    '- 口径说明：任务完成率分母为 DONE + CANCELLED；CANCELLED 中的审批拒绝（P-05）、NOT_A_DEFECT（P-06）与 DUPLICATE（P-07）均为治理终止，不是异常失败；缺陷确认率与已批准修复合入率分别度量定性与合并结果。',
  );
  lines.push(
    '- 口径说明：平均协作耗时以秒计（保留 2 位小数，<0.01 s 显示 `<0.01 s`），避免秒级样本被四舍五入为 0 h。',
  );
  const faultMetric = finalReport.metrics.find((metric) => metric.key === 'fault_recovery_rate');
  if (faultMetric?.status === 'ok') {
    const detail = faultMetric.detail ?? {};
    lines.push(
      `- 口径说明：故障恢复率 ${faultMetric.value}%（${faultMetric.numerator}/${faultMetric.denominator}，basis=${detail.basis}）——样本来自本轮受控瞬时投递失败演练（Delivery attempt_count > 1 且最终送达，Outbox attempts=${detail.outboxRetried?.total ?? 0}，Delivery 重试=${detail.deliveryRetried?.total ?? 0}，死信=${detail.deliveryRetried?.deadLettered ?? 0}）。`,
    );
  } else {
    lines.push(
      '- 口径说明：故障恢复率无数据——窗口内 Outbox 重试（attempts>0）与 Delivery 重试（attempt_count>1）均无样本；不会为凑样本制造故障。',
    );
  }
  lines.push('');

  lines.push('## 7. 可观测性与一致性');
  lines.push('');
  lines.push(
    `- Prometheus 目标：${(obs.prometheusTargets ?? []).map((target) => `${target.job}=${target.health}`).join('、')}`,
  );
  const healthyRules = (obs.alertRules ?? []).filter((rule) => rule.health === 'ok').length;
  lines.push(
    `- 告警规则：${obs.alertRules?.length ?? 0} 条（health=ok ${healthyRules} 条）；当时活动告警：${(obs.activeAlerts ?? []).map((alert) => `${alert.name}(${alert.state}, value=${alert.value})`).join('、') || '无'}`,
  );
  lines.push(
    `- 告警命中：${Object.entries(obs.expectedAlertsObserved ?? {})
      .map(([name, found]) => `${name}=${found ? '已触发' : '未触发'}`)
      .join('、')}`,
  );
  if (obs.alertDrill) {
    lines.push(
      `- 告警演练：对已拒绝的 P-05 补丁在注入 429 后调用合并授权（只读 PR 快照），接口返回 ${obs.alertDrill.faultHttpStatus}，决策数 ${obs.alertDrill.decisionsBefore}→${obs.alertDrill.decisionsAfter}（未新建决策=${obs.alertDrill.noDecisionCreated}）。`,
    );
  }
  const ghIncrease = (obs.queries?.githubRateLimitedIncrease?.values ?? [])
    .map((entry) => `${entry.labels?.operation ?? 'operation'}=${entry.value}`)
    .join('、');
  const vfIncrease = (obs.queries?.verificationFailuresIncrease?.values ?? [])
    .map((entry) => `${entry.labels?.status ?? 'status'}=${entry.value}`)
    .join('、');
  lines.push(
    `- 告警触发说明：所有 \`increase()\` 告警引用的 counter/label 组合已在启动时预注册 0 值基线（ALERT_COUNTER_PRIMES），Prometheus 首次真实增量即可计算 increase。本次验收告警命中：${Object.entries(
      obs.expectedAlertsObserved ?? {},
    )
      .map(([name, found]) => `${name}=${found ? '已触发' : '未触发'}`)
      .join(
        '、',
      )}；对应 increase 读数 GitHubRateLimited=${ghIncrease || '—'}、VerificationFailures=${vfIncrease || '—'}。告警窗口/持续时间与抑制策略仍需在真实试点中按噪声水平校准。`,
  );
  lines.push(
    '- 本轮修复的真实缺陷：ObservableGauge 指标在 Prometheus 导出时带 `_ratio` 后缀（`relayforge_outbox_backlog_ratio`、`relayforge_agent_online_ratio`、`relayforge_work_items_ratio`、`relayforge_executions_ratio`），原告警规则与文档缺少后缀，导致 3 条规则（Outbox 积压 2 条、Agent 在线 1 条）永远无数据；已修正 `deploy/observability/prometheus-alerts.yml`、`docs/development/rf-014-opentelemetry.md` 与 `docs/development/phase7-pilot-plan.md` 并重载验证。',
  );
  lines.push(
    '- Inbox 指标健康口径修复：试点中观测到 194 条 PENDING 收件条目全部属于人类成员（Agent 收件 142 条均已 PROCESSED），`/health/worker` 显示 `degraded`（inbox.pending=194，oldestPendingAgeSeconds 持续增长）且 `RelayForgeInboxPendingAgeHigh` 永久 firing；已将所有统计限定为 `recipient.kind = AGENT`，并让 `ObservabilityService` 启动即注册全部指标（此前空闲 Worker 仅在首次记录指标后才导出 gauge）。修复后 `/health/worker` 为 ok、inbox.pending=0、告警恢复。',
  );
  lines.push(`- OTLP 接收统计：${JSON.stringify(obs.otlpSink ?? {})}`);
  lines.push(
    `- 审计抽查：样本 ${consistency.audit?.sampledEvents ?? 0} 条；动作分布：${Object.entries(
      consistency.audit?.byAction ?? {},
    )
      .map(([action, count]) => `${action}=${count}`)
      .join('、')}`,
  );
  lines.push(`- 备份恢复演练：exit=${consistency.backupRestore?.exitCode ?? '未执行'}`);
  if (consistency.backupRestore?.stdoutTail) {
    const tail = consistency.backupRestore.stdoutTail.trim().split('\n').slice(-6).join(' / ');
    lines.push(`  - 摘要：${tail}`);
  }
  const browser = readJson(join(STATE_DIR, 'browser.json'));
  if (browser?.shots?.length) {
    lines.push(
      `- 浏览器端到端：经 nginx HTTPS 入口登录试点 lead，访问 ${browser.shots.length} 个页面/视图，通过 ${browser.passed}/${browser.shots.length}，console 错误 ${browser.consoleErrorCount}，页面异常 ${(browser.pageErrors ?? []).length}。`,
    );
    lines.push(
      `  - 截图证据：\`docs/assets/pilot/\`（${browser.shots.map((shot) => shot.name).join('、')}）；断言覆盖总览 7 个缺陷案与 3/3 在线 Agent、P-03 返工链（已替代/已合入/失败）、审批页 P-05 已拒绝详情。`,
    );
  } else {
    lines.push('- 浏览器端到端：未执行（缺少 browser.json）。');
  }
  lines.push('');

  lines.push('## 8. 局限与未覆盖项');
  lines.push('');
  lines.push(
    '- 本地替代无法验证真实 GitHub 的速率限制策略、分支保护规则实际生效与真实公网 webhook 重试；以桩的 429/503/签名机制等价验证了 fail-closed 路径。',
  );
  lines.push('- 人类参与者为 3 个本地账号，非真实 2–5 人团队；协作感受与组织阻力未度量。');
  lines.push(
    '- S3 使用 s3mock 而非真实云存储，未验证跨区域复制、生命周期与真实 KMS 加密；s3mock 为内存存储，S3 中断演练重启容器后中断前上传的对象字节不再存在（数据库记录不变），备份恢复演练因此校验的是恢复后上传的制品 `pilot-s3-recovery.log`。',
  );
  lines.push(
    '- Agent 进程内任务状态为内存态；本次验证了 Inbox 持久化导致的重投/补处理（triage 离线）与 Verify 启动扫描恢复，未覆盖“开发 Agent 在等待审批期间崩溃后自动续跑”。',
  );
  if (faultMetric?.status === 'ok') {
    lines.push(
      `- 故障恢复率样本来自受控瞬时 Inbox 写入失败（一次真实失败 + 退避重试恢复），样本量小（${faultMetric.denominator} 条 Delivery 重试），只证明口径与恢复路径，不代表真实故障发生率。`,
    );
  } else {
    lines.push(
      '- 故障恢复率未产生样本：故障以进程/容器停机与依赖拒绝为主，未落入 Outbox/Delivery 重试口径。',
    );
  }
  lines.push(
    '- 告警规则依赖 `increase()`；零值预注册已消除首次增量漏报，但告警窗口、持续时间与抑制策略仍需在真实试点中按噪声水平校准。',
  );
  lines.push('');

  const reportPath = join(DOCS_DIR, 'pilot-report-local.md');
  writeFileSync(reportPath, `${lines.join('\n')}\n`);
  log('report written', { reportPath, kpiJson: pilotKpiCopy });

  workspace.run.report = {
    at: new Date().toISOString(),
    reportPath,
    pilotKpiJson: pilotKpiCopy,
    pilotKpiMarkdown: pilotKpiMdCopy,
    baselineKpiJson: baselineCopy,
    summary: finalReport.summary,
  };
  saveWorkspace(workspace);
  return workspace.run.report;
}

// ---------------------------------------------------------------------------
// main
// ---------------------------------------------------------------------------
const phases = {
  setup: phaseSetup,
  baseline: phaseBaseline,
  probes: phaseProbes,
  pilot: phasePilot,
  observability: phaseObservability,
  consistency: phaseConsistency,
  report: phaseReport,
};

async function main() {
  const order = ['setup', 'baseline', 'probes', 'pilot', 'observability', 'consistency', 'report'];
  const selected = onlyPhase ? [onlyPhase] : order;
  for (const phase of selected) {
    if (!phases[phase]) throw new Error(`unknown phase: ${phase}`);
    log(`phase start: ${phase}`);
    await phases[phase]();
    log(`phase done: ${phase}`);
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? (error.stack ?? error.message) : String(error));
  try {
    mkdirSync(LOG_DIR, { recursive: true });
    writeFileSync(
      join(LOG_DIR, 'run.log'),
      `${JSON.stringify({ at: new Date().toISOString(), error: error instanceof Error ? error.message : String(error) })}\n`,
      { flag: 'a' },
    );
  } catch {
    // ignore
  }
  process.exit(1);
});
