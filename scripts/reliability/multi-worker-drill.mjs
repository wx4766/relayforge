#!/usr/bin/env node
/**
 * RelayForge P0-02 multi-worker / fencing reliability drill.
 *
 * Starts one API process and N independent delivery worker processes against a
 * dedicated PostgreSQL database, drives a mixed workload (conversation
 * messages, announcement fan-out, inbox ack/process) and injects faults while
 * the queue is under load:
 *
 *   - SIGKILL one worker and immediately replace it
 *   - SIGSTOP / SIGCONT one worker (processing stall, equivalent to a network
 *     partition that freezes a worker mid-flight)
 *   - targeted PostgreSQL connection termination for one worker (`client_port`
 *     matched via `ss -tnp`), simulating a brief DB disconnect affecting only
 *     that worker
 *
 * Every phase records latency percentiles, throughput, backlog curve samples,
 * drain/recovery time, peak DB connections and queue consistency checks.
 *
 * Usage:
 *   node scripts/reliability/multi-worker-drill.mjs \
 *     --database-url postgresql://relayforge:relayforge@127.0.0.1:55432/relayforge_drill \
 *     --workers 4 --out-dir .demo/reliability
 */
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync, appendFileSync } from 'node:fs';
import os from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const backendRoot = join(root, 'applications/relayforge-engineering/backend');
const apiEntry = join(backendRoot, 'dist/main.js');
const workerEntry = join(backendRoot, 'dist/worker.js');
const bootstrapEntry = join(backendRoot, 'dist/cli/bootstrap.js');

function parseFlags(argv) {
  const flags = {};
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (!arg.startsWith('--')) continue;
    const key = arg.slice(2);
    const next = argv[index + 1];
    if (next === undefined || next.startsWith('--')) {
      flags[key] = 'true';
    } else {
      flags[key] = next;
      index += 1;
    }
  }
  return flags;
}

const flags = parseFlags(process.argv.slice(2));
const databaseUrl =
  flags['database-url'] ?? process.env.DRILL_DATABASE_URL ?? process.env.DATABASE_URL ?? '';
if (!databaseUrl) {
  console.error('Missing --database-url (or DRILL_DATABASE_URL / DATABASE_URL)');
  process.exit(2);
}
const workerCount = [2, 4, 8].includes(Number(flags.workers))
  ? Number(flags.workers)
  : Math.max(2, Number(flags.workers ?? 2) || 2);
const agentCount = Math.max(2, Number(flags.agents ?? 6) || 6);
const messageCount = Math.max(4, Number(flags['message-count'] ?? 24) || 24);
const announcementCount = Math.max(1, Number(flags.announcements ?? 1) || 1);
const outDir = resolve(root, flags['out-dir'] ?? '.demo/reliability');
const runStamp = new Date()
  .toISOString()
  .replace(/[-:TZ.]/g, '')
  .slice(0, 14);
const runId = `mw${workerCount}-${runStamp}`;
const logDir = join(outDir, 'logs', runId);
const adminEmail = flags.email ?? process.env.DRILL_ADMIN_EMAIL ?? 'drill-admin@relayforge.local';
const adminPassword = flags.password ?? process.env.DRILL_ADMIN_PASSWORD ?? 'RelayForge-drill-2026';
const jwtSecret = process.env.AUTH_JWT_SECRET ?? 'relayforge-drill-jwt-secret-0123456789abcdef';
const pollIntervalMs = Number(flags['poll-interval-ms'] ?? 200) || 200;
const drainTimeoutMs = Number(flags['drain-timeout-ms'] ?? 120_000) || 120_000;
const faults = (flags.faults ?? 'sigkill,sigstop,db-disconnect')
  .split(',')
  .map((item) => item.trim())
  .filter(Boolean);

mkdirSync(logDir, { recursive: true });

const sleep = (ms) => new Promise((resolvePromise) => setTimeout(resolvePromise, ms));
const round2 = (value) => Math.round(value * 100) / 100;
const percentile = (sorted, p) => {
  if (sorted.length === 0) return 0;
  const index = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(0, index)];
};

function summarize(records) {
  const ok = records
    .filter((record) => record.ok)
    .map((record) => record.ms)
    .sort((a, b) => a - b);
  const errors = records.filter((record) => !record.ok);
  const mean = ok.length ? ok.reduce((sum, value) => sum + value, 0) / ok.length : 0;
  return {
    requests: records.length,
    ok: ok.length,
    errors: errors.length,
    errorSamples: errors.slice(0, 5).map((item) => String(item.error).slice(0, 200)),
    p50Ms: round2(percentile(ok, 50)),
    p95Ms: round2(percentile(ok, 95)),
    p99Ms: round2(percentile(ok, 99)),
    maxMs: round2(ok.length ? ok[ok.length - 1] : 0),
    meanMs: round2(mean),
  };
}

function measure(wallMs, records) {
  return {
    ...summarize(records),
    wallMs: round2(wallMs),
    rps: wallMs > 0 ? round2((records.length / wallMs) * 1000) : 0,
  };
}

let apiUrl = `http://127.0.0.1:${flags['api-port'] ?? 3100}/api/v1`;
const apiPort = Number(apiUrl.match(/:(\d+)/)?.[1] ?? 3100);

async function request(method, path, { body, token, expect = [200, 201, 204] } = {}) {
  const headers = { accept: 'application/json' };
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (token) headers.authorization = `Bearer ${token}`;
  const started = performance.now();
  const response = await fetch(`${apiUrl}/${path.replace(/^\/+/, '')}`, {
    method,
    headers,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await response.text();
  const elapsedMs = performance.now() - started;
  let parsed = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = text;
  }
  if (!expect.includes(response.status)) {
    throw new Error(
      `${method} ${path} expected ${expect.join('/')} got ${response.status}: ${
        typeof parsed === 'string' ? parsed.slice(0, 250) : JSON.stringify(parsed)?.slice(0, 250)
      }`,
    );
  }
  return { status: response.status, body: parsed, elapsedMs };
}

async function timed(label, fn) {
  const started = performance.now();
  try {
    await fn();
    return { ok: true, ms: performance.now() - started, label };
  } catch (error) {
    return {
      ok: false,
      ms: performance.now() - started,
      label,
      error: `${label}: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

async function runPool(items, limit, fn) {
  const results = new Array(items.length);
  let cursor = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    for (;;) {
      const index = cursor;
      cursor += 1;
      if (index >= items.length) break;
      results[index] = await fn(items[index], index);
    }
  });
  await Promise.all(runners);
  return results;
}

async function waitForHealth(label, timeoutMs = 60_000) {
  const deadline = Date.now() + timeoutMs;
  let lastError = null;
  while (Date.now() < deadline) {
    try {
      const ready = await request('GET', '/health/ready');
      if (ready.body?.status === 'ok') return;
      lastError = `ready status=${ready.body?.status}`;
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
    }
    await sleep(250);
  }
  throw new Error(`Timed out waiting for ${label}: ${lastError}`);
}

function logLine(file, line) {
  appendFileSync(file, `${line}\n`, 'utf8');
}

function startProcess(label, entry, env, logFile) {
  const child = spawn(process.execPath, [entry], {
    cwd: backendRoot,
    env: { ...process.env, ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (chunk) => logLine(logFile, `[${label}] ${chunk.toString().trimEnd()}`));
  child.stderr.on('data', (chunk) =>
    logLine(logFile, `[${label}:err] ${chunk.toString().trimEnd()}`),
  );
  return child;
}

async function stopProcess(child, signal = 'SIGTERM') {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  await new Promise((resolvePromise) => {
    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {
        // already gone
      }
      resolvePromise();
    }, 3000);
    child.once('exit', () => {
      clearTimeout(timer);
      resolvePromise();
    });
    try {
      child.kill(signal);
    } catch {
      clearTimeout(timer);
      resolvePromise();
    }
  });
}

const apiLogFile = join(logDir, 'api.log');
const workers = [];

function startWorker(index) {
  const label = `worker-${index}-${Date.now()}`;
  const logFile = join(logDir, `worker-${index}.log`);
  const child = startProcess(
    label,
    workerEntry,
    {
      NODE_ENV: 'production',
      DATABASE_URL: databaseUrl,
      AUTH_JWT_SECRET: jwtSecret,
      S3_ENDPOINT: process.env.S3_ENDPOINT ?? 'http://127.0.0.1:9000',
      S3_REGION: process.env.S3_REGION ?? 'us-east-1',
      S3_BUCKET: process.env.S3_BUCKET ?? 'relayforge-artifacts',
      S3_ACCESS_KEY: process.env.S3_ACCESS_KEY ?? 'relayforge',
      S3_SECRET_KEY: process.env.S3_SECRET_KEY ?? 'relayforge-dev-secret',
      S3_FORCE_PATH_STYLE: 'true',
      S3_AUTO_CREATE_BUCKET: 'false',
      WORKER_ID: `rf-drill-${runId}-w${index}`,
      WORKER_POLL_INTERVAL_MS: String(pollIntervalMs),
      WORKER_LEASE_SECONDS: process.env.WORKER_LEASE_SECONDS ?? '15',
      OTEL_ENABLED: 'false',
    },
    logFile,
  );
  const handle = { index, child, label, logFile, restarts: 0 };
  workers[index] = handle;
  return handle;
}

async function readWorkerHealth() {
  const response = await request('GET', '/health/worker');
  const worker = response.body.worker;
  return {
    status: response.body.status,
    outboxOpen: worker.outbox.pending + worker.outbox.processing + worker.outbox.retry,
    deliveryOpen: worker.delivery.pending + worker.delivery.dispatching + worker.delivery.retry,
    outboxDeadLetter: worker.outbox.deadLetter,
    deliveryDeadLetter: worker.delivery.deadLetter,
    inboxPending: worker.inbox.pending,
    lastProcessedAt: response.body.lastProcessedAt ?? null,
    lastDeliveredAt: response.body.lastDeliveredAt ?? null,
  };
}

async function startSampler(pool) {
  const samples = [];
  let inFlight = false;
  const tick = async () => {
    if (inFlight) return;
    inFlight = true;
    try {
      const [health, db] = await Promise.all([
        readWorkerHealth().catch(() => null),
        pool
          .query(
            `SELECT count(*)::int AS total,
                    count(*) FILTER (WHERE state = 'active')::int AS active,
                    count(*) FILTER (WHERE state = 'idle in transaction')::int AS idle_tx
               FROM pg_stat_activity
              WHERE datname = current_database() AND pid <> pg_backend_pid()`,
          )
          .then((result) => result.rows[0])
          .catch(() => null),
      ]);
      samples.push({
        atMs: Date.now(),
        outboxOpen: health?.outboxOpen ?? null,
        deliveryOpen: health?.deliveryOpen ?? null,
        inboxPending: health?.inboxPending ?? null,
        dbTotal: db?.total ?? null,
        dbActive: db?.active ?? null,
        dbIdleTx: db?.idle_tx ?? null,
      });
    } finally {
      inFlight = false;
    }
  };
  await tick();
  const timer = setInterval(() => {
    void tick();
  }, 350);
  return {
    samples,
    stop: () => clearInterval(timer),
  };
}

async function waitForDrain(label, deadlineMs = drainTimeoutMs) {
  const started = performance.now();
  const curve = [];
  let drained = false;
  let idleStreak = 0;
  let last = null;
  while (performance.now() - started < deadlineMs) {
    last = await readWorkerHealth();
    const atMs = round2(performance.now() - started);
    curve.push({
      atMs,
      outboxOpen: last.outboxOpen,
      deliveryOpen: last.deliveryOpen,
      inboxPending: last.inboxPending,
    });
    if (last.outboxOpen === 0 && last.deliveryOpen === 0) {
      idleStreak += 1;
      if (idleStreak >= 3) {
        drained = true;
        break;
      }
    } else {
      idleStreak = 0;
    }
    await sleep(300);
  }
  const waitMs = round2(performance.now() - started);
  return {
    label,
    drained,
    waitMs,
    peakOutbox: Math.max(0, ...curve.map((item) => item.outboxOpen)),
    peakDelivery: Math.max(0, ...curve.map((item) => item.deliveryOpen)),
    deadLetters: last ? { outbox: last.outboxDeadLetter, delivery: last.deliveryDeadLetter } : null,
    inboxPendingAfter: last?.inboxPending ?? null,
    curve,
  };
}

async function verifyConsistency(pool, projectId, messageIds, expectedPerMessage) {
  const { rows } = await pool.query(
    `SELECT
       (SELECT count(*)::int FROM outbox_events WHERE project_id = $1 AND status <> 'DONE') AS open_outbox,
       (SELECT count(*)::int FROM outbox_events WHERE project_id = $1 AND status = 'DEAD_LETTER') AS dlq_outbox,
       (SELECT count(*)::int FROM deliveries WHERE project_id = $1 AND status <> 'DELIVERED') AS open_delivery,
       (SELECT count(*)::int FROM deliveries WHERE project_id = $1 AND status = 'DEAD_LETTER') AS dlq_delivery,
       (SELECT count(*)::int FROM (
          SELECT message_id, recipient_principal_id
            FROM inbox_entries WHERE project_id = $1
           GROUP BY message_id, recipient_principal_id HAVING count(*) > 1
        ) duplicates) AS duplicate_inbox,
       (SELECT count(*)::int FROM outbox_events WHERE project_id = $1 AND status = 'DONE' AND lease_token IS NOT NULL) AS leaked_outbox_tokens,
       (SELECT count(*)::int FROM deliveries WHERE project_id = $1 AND status = 'DELIVERED' AND lease_token IS NOT NULL) AS leaked_delivery_tokens,
       (SELECT count(*)::int FROM deliveries WHERE message_id = ANY($2::uuid[])) AS phase_deliveries,
       (SELECT count(*)::int FROM inbox_entries WHERE message_id = ANY($2::uuid[])) AS phase_inbox`,
    [projectId, messageIds],
  );
  const row = rows[0];
  const expectedDeliveries = messageIds.length * expectedPerMessage;
  const checks = {
    noOpenOutbox: row.open_outbox === 0,
    noDeadLetteredOutbox: row.dlq_outbox === 0,
    noOpenDelivery: row.open_delivery === 0,
    noDeadLetteredDelivery: row.dlq_delivery === 0,
    noDuplicateInbox: row.duplicate_inbox === 0,
    noLeakedLeaseTokens: row.leaked_outbox_tokens === 0 && row.leaked_delivery_tokens === 0,
    exactFanoutCount: row.phase_deliveries === expectedDeliveries,
    exactInboxCount: row.phase_inbox === expectedDeliveries,
  };
  return {
    ...row,
    expectedPhaseDeliveries: expectedDeliveries,
    checks,
    ok: Object.values(checks).every(Boolean),
  };
}

/** Find TCP client ports from a process to the configured database host/port. */
function workerDbClientPorts(pid, databaseUrl) {
  const parsed = new URL(databaseUrl);
  const dbHost = parsed.hostname;
  const dbPort = Number(parsed.port || 5432);
  const result = spawnSync('ss', ['-tnp'], { encoding: 'utf8' });
  if (result.status !== 0) return [];
  const ports = new Set();
  for (const line of result.stdout.split('\n')) {
    if (!line.includes(`pid=${pid},`)) continue;
    const endpoints = [...line.matchAll(/(\d+\.\d+\.\d+\.\d+):(\d+)/g)].map((match) => ({
      host: match[1],
      port: Number(match[2]),
    }));
    const dbIndex = endpoints.findIndex(
      (endpoint) => endpoint.host === dbHost && endpoint.port === dbPort,
    );
    if (dbIndex < 0) continue;
    const client = endpoints.find(
      (endpoint, index) => index !== dbIndex && endpoint.host === dbHost,
    );
    if (client) ports.add(client.port);
  }
  return [...ports];
}

async function terminateWorkerDbConnections(pool, pid, url) {
  const ports = workerDbClientPorts(pid, url);
  if (ports.length === 0) {
    return { applied: false, reason: 'no matching TCP connections found via ss -tnp', ports: [] };
  }
  const { rows } = await pool.query(
    `SELECT pid, client_port FROM pg_stat_activity
      WHERE datname = current_database() AND client_port = ANY($1::int[])`,
    [ports],
  );
  const targets = rows.map((row) => row.pid);
  if (targets.length === 0) {
    return { applied: false, reason: 'no pg_stat_activity rows matched', ports };
  }
  await pool.query(
    'SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE pid = ANY($1::int[])',
    [targets],
  );
  return { applied: true, terminatedBackends: targets.length, ports };
}

async function main() {
  console.log('RelayForge multi-worker reliability drill');
  console.log(
    `  workers=${workerCount} agents=${agentCount} messages/phase=${messageCount} announcements/phase=${announcementCount}`,
  );
  console.log(`  database=${databaseUrl.replace(/\/\/[^@]+@/, '//***@')}`);

  const pool = new pg.Client({ connectionString: databaseUrl });
  await pool.connect();
  const sampler = await startSampler(pool);
  let apiProcess = null;
  const report = {
    tool: 'relayforge-multi-worker-drill',
    runId,
    generatedAt: new Date().toISOString(),
    environment: {
      node: process.version,
      platform: `${process.platform} ${process.arch}`,
      cpus: os.cpus().length,
      totalMemGb: round2(os.totalmem() / 1024 ** 3),
      workers: workerCount,
      agents: agentCount,
      workerPollIntervalMs: pollIntervalMs,
      messageCount,
      announcementCount,
      faults,
      logDir,
      apiUrl,
    },
    setup: {},
    phases: [],
    faults: [],
    consistency: {},
    db: null,
    ok: false,
  };

  try {
    // Ensure the initial administrator exists (idempotent bootstrap).
    const bootstrap = spawnSync(
      process.execPath,
      [
        bootstrapEntry,
        '--email',
        adminEmail,
        '--password',
        adminPassword,
        '--org-name',
        `Drill ${runId}`,
        '--org-slug',
        `drill-${runId}`,
      ],
      { cwd: backendRoot, env: { ...process.env, DATABASE_URL: databaseUrl }, encoding: 'utf8' },
    );
    report.setup.bootstrap = {
      exitCode: bootstrap.status,
      output: (bootstrap.stdout + bootstrap.stderr).trim().slice(0, 500),
    };

    apiProcess = startProcess(
      'api',
      apiEntry,
      {
        NODE_ENV: 'production',
        DATABASE_URL: databaseUrl,
        AUTH_JWT_SECRET: jwtSecret,
        PORT: String(apiPort),
        S3_ENDPOINT: process.env.S3_ENDPOINT ?? 'http://127.0.0.1:9000',
        S3_REGION: process.env.S3_REGION ?? 'us-east-1',
        S3_BUCKET: process.env.S3_BUCKET ?? 'relayforge-artifacts',
        S3_ACCESS_KEY: process.env.S3_ACCESS_KEY ?? 'relayforge',
        S3_SECRET_KEY: process.env.S3_SECRET_KEY ?? 'relayforge-dev-secret',
        S3_FORCE_PATH_STYLE: 'true',
        S3_AUTO_CREATE_BUCKET: 'false',
        OTEL_ENABLED: 'false',
      },
      apiLogFile,
    );
    await waitForHealth('API');
    for (let index = 0; index < workerCount; index += 1) startWorker(index);
    await sleep(600);

    const login = await request('POST', '/auth/login', {
      body: { email: adminEmail, password: adminPassword },
    });
    const adminToken = login.body.accessToken;
    const orgs = await request('GET', '/organizations', { token: adminToken });
    const organizationId = orgs.body[0].id;
    const project = await request('POST', `/organizations/${organizationId}/projects`, {
      token: adminToken,
      body: { slug: `drill-project-${runId}`, name: `Reliability Drill ${runId}` },
    });
    const projectId = project.body.id;

    const agents = [];
    for (let index = 0; index < agentCount; index += 1) {
      const created = await request('POST', `/organizations/${organizationId}/principals`, {
        token: adminToken,
        body: {
          kind: 'AGENT',
          displayName: `Drill Agent ${index + 1}`,
          agentName: `drill-${runId}-${index}`,
          runtimeType: 'node',
          version: '0.1.0',
        },
      });
      await request('POST', `/projects/${projectId}/members`, {
        token: adminToken,
        body: { principalId: created.body.principal.id, roleKey: 'PROJECT_MEMBER' },
      });
      const auth = await request('POST', '/agent/auth', {
        body: {
          credentialId: created.body.credential.credentialId,
          secret: created.body.credential.secret,
        },
      });
      agents.push({
        index,
        principalId: created.body.principal.id,
        token: auth.body.accessToken,
      });
    }

    const conversation = await request('POST', `/projects/${projectId}/conversations`, {
      token: adminToken,
      body: {
        type: 'GROUP',
        title: `Drill Room ${runId}`,
        memberPrincipalIds: agents.map((agent) => agent.principalId),
      },
    });
    const conversationId = conversation.body.id;
    const channel = await request('POST', `/projects/${projectId}/channels`, {
      token: adminToken,
      body: {
        type: 'ANNOUNCEMENT',
        slug: `drill-ann-${runId}`,
        name: 'Drill Announcements',
      },
    });
    const channelId = channel.body.id;
    report.setup = {
      ...report.setup,
      organizationId,
      projectId,
      conversationId,
      channelId,
      agents: agents.map((agent) => ({ index: agent.index, principalId: agent.principalId })),
    };

    async function runPhase(phaseName, faultSpec = null) {
      const phaseStarted = performance.now();
      const messageIds = [];
      const records = [];
      const faultEvents = [];

      // Load command: all phases use the exact same message/announcement mix so
      // baseline and fault-injected phases are directly comparable.
      const sendRecords = await runPool(
        Array.from({ length: messageCount }, (_, index) => index),
        8,
        async (index) =>
          timed('message.send', async () => {
            const response = await request(
              'POST',
              `/projects/${projectId}/conversations/${conversationId}/messages`,
              {
                token: adminToken,
                body: {
                  intent: 'NOTIFY',
                  payload: { text: `${phaseName}-${index}` },
                },
              },
            );
            messageIds.push(response.body.id);
          }),
      );
      records.push(...sendRecords);

      for (let index = 0; index < announcementCount; index += 1) {
        records.push(
          await timed('announcement.publish', async () => {
            const response = await request(
              'POST',
              `/projects/${projectId}/channels/${channelId}/announcements`,
              {
                token: adminToken,
                body: {
                  payload: { text: `${phaseName}-announcement-${index}` },
                  audience: { scope: 'PROJECT_MEMBERS' },
                },
              },
            );
            messageIds.push(response.body.message.id);
          }),
        );
      }

      // Inject the fault while the queue has live work.
      if (faultSpec) {
        const faultAtMs = round2(performance.now() - phaseStarted);
        const faultStarted = performance.now();
        const target = workers[faultSpec.workerIndex];
        if (faultSpec.type === 'sigkill') {
          await stopProcess(target.child, 'SIGKILL');
          const replacement = startWorker(target.index);
          replacement.restarts = target.restarts + 1;
          faultEvents.push({
            type: 'sigkill',
            atMs: faultAtMs,
            workerIndex: target.index,
            restarted: true,
            durationMs: round2(performance.now() - faultStarted),
          });
        } else if (faultSpec.type === 'sigstop') {
          target.child.kill('SIGSTOP');
          await sleep(1800);
          target.child.kill('SIGCONT');
          faultEvents.push({
            type: 'sigstop',
            atMs: faultAtMs,
            workerIndex: target.index,
            stalledMs: 1800,
            resumed: true,
            durationMs: round2(performance.now() - faultStarted),
          });
        } else if (faultSpec.type === 'db-disconnect') {
          const result = await terminateWorkerDbConnections(pool, target.child.pid, databaseUrl);
          faultEvents.push({
            type: 'db-disconnect',
            atMs: faultAtMs,
            workerIndex: target.index,
            ...result,
            durationMs: round2(performance.now() - faultStarted),
          });
        }
        report.faults.push({ phase: phaseName, ...faultEvents[0] });
      }

      // Mixed read/ack workload while workers drain.
      const inboxRecords = await runPool(agents.slice(0, 3), 3, async (agent) =>
        timed('inbox.list', async () => {
          await request('GET', '/agents/me/inbox?status=PENDING&limit=20', {
            token: agent.token,
          });
        }),
      );
      records.push(...inboxRecords);

      const load = measure(performance.now() - phaseStarted, records);
      const drain = await waitForDrain(phaseName);
      const consistency = await verifyConsistency(pool, projectId, messageIds, agentCount);
      const result = {
        name: phaseName,
        fault: faultSpec?.type ?? 'none',
        load,
        drain,
        consistency,
        ok:
          load.errors === 0 &&
          drain.drained &&
          drain.deadLetters.outbox === 0 &&
          drain.deadLetters.delivery === 0 &&
          consistency.ok,
      };
      report.phases.push(result);
      console.log(
        `  ${phaseName}: load=${load.ok}/${load.requests} p50=${load.p50Ms}ms p95=${load.p95Ms}ms p99=${load.p99Ms}ms rps=${load.rps} drain=${drain.drained} recovery=${drain.waitMs}ms consistency=${consistency.ok}`,
      );
      return result;
    }

    console.log('\n[phase] baseline (no fault)');
    await runPhase('baseline');

    const faultPhases = [
      { type: 'sigkill', workerIndex: 0 },
      { type: 'sigstop', workerIndex: 1 % workerCount },
      { type: 'db-disconnect', workerIndex: workerCount - 1 },
    ];
    for (const spec of faultPhases) {
      if (!faults.includes(spec.type)) continue;
      console.log(`\n[phase] fault=${spec.type} worker=${spec.workerIndex}`);
      await runPhase(`fault-${spec.type}`, spec);
    }
  } finally {
    sampler.stop();
    const samples = sampler.samples;
    const dbTotals = samples.map((item) => item.dbTotal).filter((value) => value !== null);
    const dbActives = samples.map((item) => item.dbActive).filter((value) => value !== null);
    report.db = {
      samples: samples.length,
      peakConnections: dbTotals.length ? Math.max(...dbTotals) : null,
      peakActiveConnections: dbActives.length ? Math.max(...dbActives) : null,
      curve: samples,
    };
    for (const handle of workers) {
      if (handle) await stopProcess(handle.child, 'SIGTERM');
    }
    await stopProcess(apiProcess, 'SIGTERM');
    await pool.end().catch(() => undefined);
  }

  report.ok = report.phases.length > 0 && report.phases.every((phase) => phase.ok);
  const baseName = `multi-worker-drill-${runId}`;
  const jsonPath = join(outDir, `${baseName}.json`);
  const mdPath = join(outDir, `${baseName}.md`);
  writeFileSync(jsonPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  writeFileSync(mdPath, formatMarkdown(report), 'utf8');
  console.log(`\nJSON: ${jsonPath}`);
  console.log(`MD:   ${mdPath}`);
  if (!report.ok) {
    console.error('Reliability drill found failed checks.');
    process.exitCode = 1;
  }
}

function formatMarkdown(report) {
  const lines = [];
  lines.push(`# RelayForge 多 Worker / Fencing 压测报告（${report.environment.workers} Worker）`);
  lines.push('');
  lines.push(`- Run ID：\`${report.runId}\``);
  lines.push(`- 生成时间：${report.generatedAt}`);
  lines.push(
    `- 环境：Node ${report.environment.node}，${report.environment.cpus} vCPU，${report.environment.totalMemGb} GB RAM，WORKER_POLL_INTERVAL_MS=${report.environment.workerPollIntervalMs}`,
  );
  lines.push(
    `- 负载：每阶段 ${report.environment.messageCount} 条 GROUP 消息 + ${report.environment.announcements} 条公告 + 3 个 Agent Inbox 拉取；${report.environment.agents} 个 Agent 扇出`,
  );
  lines.push(`- 故障注入：${report.environment.faults.join(', ') || 'none'}`);
  lines.push(`- 进程日志：\`${report.environment.logDir}\``);
  lines.push('');
  lines.push('## 阶段结果');
  lines.push('');
  lines.push(
    '| 阶段 | 故障 | 请求 | 错误 | p50 (ms) | p95 (ms) | p99 (ms) | 吞吐 (req/s) | 排空 | 恢复耗时 (ms) | Outbox 峰值 | Delivery 峰值 | 一致性 |',
  );
  lines.push('|---|---|---:|---:|---:|---:|---:|---:|---|---:|---:|---:|---|');
  for (const phase of report.phases) {
    const load = phase.load;
    const drain = phase.drain;
    lines.push(
      `| ${phase.name} | ${phase.fault} | ${load.requests} | ${load.errors} | ${load.p50Ms} | ${load.p95Ms} | ${load.p99Ms} | ${load.rps} | ${drain.drained} | ${drain.waitMs} | ${drain.peakOutbox} | ${drain.peakDelivery} | ${phase.consistency.ok ? 'PASS' : 'FAIL'} |`,
    );
  }
  lines.push('');
  lines.push('## 一致性明细');
  lines.push('');
  lines.push(
    '| 阶段 | 未完 Outbox | Outbox DLQ | 未完 Delivery | Delivery DLQ | 重复 Inbox | 残留租约令牌 | 实际/期望扇出 | 实际/期望 Inbox |',
  );
  lines.push('|---|---:|---:|---:|---:|---:|---:|---:|---:|');
  for (const phase of report.phases) {
    const c = phase.consistency;
    lines.push(
      `| ${phase.name} | ${c.open_outbox} | ${c.dlq_outbox} | ${c.open_delivery} | ${c.dlq_delivery} | ${c.duplicate_inbox} | ${c.leaked_outbox_tokens + c.leaked_delivery_tokens} | ${c.phase_deliveries}/${c.expectedPhaseDeliveries} | ${c.phase_inbox}/${c.expectedPhaseDeliveries} |`,
    );
  }
  lines.push('');
  lines.push('## 故障注入记录');
  lines.push('');
  if (report.faults.length === 0) {
    lines.push('无。');
  } else {
    lines.push('| 阶段 | 类型 | 注入时刻 (ms) | Worker | 详情 |');
    lines.push('|---|---|---:|---:|---|');
    for (const fault of report.faults) {
      const detail =
        fault.type === 'db-disconnect'
          ? `terminatedBackends=${fault.terminatedBackends ?? 0} ports=${(fault.ports ?? []).join(',')} applied=${fault.applied}`
          : fault.type === 'sigstop'
            ? `stalledMs=${fault.stalledMs} resumed=${fault.resumed}`
            : `restarted=${fault.restarted} restarts=${fault.workerIndex}`;
      lines.push(
        `| ${fault.phase} | ${fault.type} | ${fault.atMs} | ${fault.workerIndex} | ${detail} |`,
      );
    }
  }
  lines.push('');
  lines.push('## 数据库与积压曲线');
  lines.push('');
  lines.push(
    `- 连接采样 ${report.db.samples} 次；峰值总连接 ${report.db.peakConnections ?? '—'}，峰值活跃连接 ${report.db.peakActiveConnections ?? '—'}。完整逐点样本见同目录 JSON 的 \`db.curve\` 与各阶段 \`drain.curve\`。`,
  );
  lines.push('');
  lines.push(
    `**总体结论**：${report.ok ? 'PASS（所有阶段排空且一致性检查通过）' : 'FAIL（存在失败阶段）'}`,
  );
  lines.push('');
  return lines.join('\n');
}

main().catch((error) => {
  console.error(
    `[multi-worker-drill] failed: ${error instanceof Error ? error.stack : String(error)}`,
  );
  process.exit(1);
});
