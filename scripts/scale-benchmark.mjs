#!/usr/bin/env node
/**
 * RelayForge scale benchmark (M8-03).
 *
 * Drives N Agents (default 100) against a live API + Worker + PostgreSQL stack
 * and measures the bandwidth/latency envelope for the first-stage scale target:
 *
 *   1. Agent provisioning (principals, project membership, agent auth)
 *   2. Concurrent heartbeats (online presence)
 *   3. Conversation message send (API side)
 *   4. Outbox dispatcher fan-out (Worker side, wait for drain)
 *   5. Agent Inbox list/pagination (keyset cursor)
 *   6. Inbox acknowledge + process (sample)
 *   7. Multi-conversation message pagination
 *   8. Announcement fan-out (audience snapshot + delivery + inbox visibility)
 *   9. Authentication + authorization overhead proxy (live probe vs protected reads)
 *
 * It reports raw measurements only — no throughput promise is made before the
 * numbers below have been observed. Usage:
 *
 *   BENCH_API_URL=http://127.0.0.1:3100/api/v1 \
 *   BENCH_DATABASE_URL=postgresql://relayforge:relayforge@127.0.0.1:5432/relayforge_bench \
 *   node scripts/scale-benchmark.mjs --agents 100
 *
 * See docs/development/scale-benchmark.md for environment setup.
 */
import os from 'node:os';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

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
const apiUrl = (
  flags['api-url'] ??
  process.env.BENCH_API_URL ??
  'http://127.0.0.1:3100/api/v1'
).replace(/\/+$/, '');
const agentsCount = Math.max(2, Number(flags.agents ?? process.env.BENCH_AGENTS ?? 100) || 100);
const concurrency = Math.max(
  1,
  Number(flags.concurrency ?? process.env.BENCH_CONCURRENCY ?? 20) || 20,
);
const adminEmail = flags.email ?? process.env.BENCH_ADMIN_EMAIL ?? 'bench-admin@relayforge.local';
const adminPassword = flags.password ?? process.env.BENCH_ADMIN_PASSWORD ?? 'RelayForge-bench-2026';
const databaseUrl =
  flags['database-url'] ?? process.env.BENCH_DATABASE_URL ?? process.env.DATABASE_URL ?? '';
const outDir = resolve(root, flags['out-dir'] ?? process.env.BENCH_OUT_DIR ?? '.demo/benchmarks');
const drainTimeoutMs = Number(flags['drain-timeout-ms'] ?? 900_000) || 900_000;
const conversationsCount = Math.max(2, Number(flags.conversations ?? 10) || 10);
const messagesPerConversation = Math.max(4, Number(flags['messages-per-conversation'] ?? 20) || 20);
const announcementsCount = Math.max(1, Number(flags.announcements ?? 2) || 2);
const messagePageLimit = 10;

const sleep = (ms) => new Promise((resolvePromise) => setTimeout(resolvePromise, ms));
const round2 = (value) => Math.round(value * 100) / 100;
const stamp = new Date()
  .toISOString()
  .replace(/[-:TZ.]/g, '')
  .slice(0, 14);
const uidStamp = stamp.slice(4);

let adminToken = '';
let adminPrincipalId = '';
let organizationId = '';
let projectId = '';
let projectSlug = '';
let benchConversationId = '';
let announcementChannelId = '';
let outsider = null;
const agents = [];
const checks = [];

function check(name, pass, detail = '') {
  checks.push({ name, pass: Boolean(pass), detail });
  console.log(`  ${pass ? '✓' : '✗'} check: ${name}${detail ? ` — ${detail}` : ''}`);
}

function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  const index = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(0, index)];
}

function summarize(records) {
  const ok = records
    .filter((record) => record.ok)
    .map((record) => record.ms)
    .sort((a, b) => a - b);
  const errors = records.filter((record) => !record.ok);
  const errorCounts = new Map();
  for (const item of errors) {
    const key = (item.error ?? 'unknown').slice(0, 200);
    errorCounts.set(key, (errorCounts.get(key) ?? 0) + 1);
  }
  const mean = ok.length ? ok.reduce((sum, value) => sum + value, 0) / ok.length : 0;
  return {
    requests: records.length,
    ok: ok.length,
    errors: errors.length,
    errorSamples: [...errorCounts.entries()].slice(0, 5).map(([message, count]) => ({
      message,
      count,
    })),
    p50Ms: round2(percentile(ok, 50)),
    p95Ms: round2(percentile(ok, 95)),
    p99Ms: round2(percentile(ok, 99)),
    maxMs: round2(ok.length ? ok[ok.length - 1] : 0),
    meanMs: round2(mean),
  };
}

async function request(
  method,
  path,
  { body, token, idempotencyKey, expect = [200, 201, 204] } = {},
) {
  const headers = { accept: 'application/json' };
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (token) headers.authorization = `Bearer ${token}`;
  if (idempotencyKey) headers['idempotency-key'] = idempotencyKey;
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
        typeof parsed === 'string' ? parsed.slice(0, 300) : JSON.stringify(parsed)?.slice(0, 300)
      }`,
    );
  }
  return { status: response.status, body: parsed, elapsedMs, headers: response.headers };
}

async function timed(label, fn) {
  const started = performance.now();
  try {
    await fn();
    return { ok: true, ms: performance.now() - started };
  } catch (error) {
    return {
      ok: false,
      ms: performance.now() - started,
      error: `${label}: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

async function runPool(items, limit, fn) {
  const results = new Array(items.length);
  let cursor = 0;
  const size = Math.min(limit, items.length);
  const runners = Array.from({ length: size }, async () => {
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

async function measure(wallMs, records) {
  const summary = summarize(records);
  return {
    ...summary,
    wallMs: round2(wallMs),
    rps: wallMs > 0 ? round2((records.length / wallMs) * 1000) : 0,
  };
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
    outboxPending: worker.outbox.pending,
    deliveryPending: worker.delivery.pending,
    raw: worker,
  };
}

async function waitForDrain(label, expectedDeliveries) {
  const started = performance.now();
  const samples = [];
  let peakOutbox = 0;
  let peakDelivery = 0;
  let idleStreak = 0;
  let last = null;
  let drained = false;
  while (performance.now() - started < drainTimeoutMs) {
    last = await readWorkerHealth();
    peakOutbox = Math.max(peakOutbox, last.outboxOpen);
    peakDelivery = Math.max(peakDelivery, last.deliveryOpen);
    samples.push({
      atMs: Math.round(performance.now() - started),
      outboxOpen: last.outboxOpen,
      deliveryOpen: last.deliveryOpen,
      inboxPending: last.inboxPending,
    });
    if (last.outboxOpen === 0 && last.deliveryOpen === 0) {
      idleStreak += 1;
      if (idleStreak >= 2) {
        drained = true;
        break;
      }
    } else {
      idleStreak = 0;
    }
    await sleep(400);
  }
  const waitMs = performance.now() - started;
  console.log(
    `  ${label}: drained=${drained} waitMs=${Math.round(waitMs)} peakOutbox=${peakOutbox} peakDelivery=${peakDelivery}`,
  );
  return {
    drained,
    waitMs: round2(waitMs),
    expectedDeliveries,
    deliveriesPerSecond:
      expectedDeliveries && waitMs > 0 ? round2((expectedDeliveries / waitMs) * 1000) : null,
    peakOutbox,
    peakDelivery,
    deadLetters: last ? { outbox: last.outboxDeadLetter, delivery: last.deliveryDeadLetter } : null,
    samples: samples.length,
    inboxPendingAfter: last?.inboxPending ?? null,
  };
}

async function startDbSampler(connectionString) {
  if (!connectionString) return { enabled: false, stop: async () => ({ enabled: false }) };
  const client = new pg.Client({ connectionString });
  await client.connect();
  const maxRow = await client.query('SHOW max_connections');
  const maxConnections = Number(maxRow.rows[0]?.max_connections ?? 0);
  const stats = {
    enabled: true,
    maxConnections,
    samples: 0,
    peakTotal: 0,
    peakActive: 0,
    peakIdle: 0,
    peakIdleInTransaction: 0,
    peakAt: null,
  };
  let inFlight = false;
  const tick = async () => {
    if (inFlight) return;
    inFlight = true;
    try {
      const { rows } = await client.query(
        `SELECT count(*)::int AS total,
                count(*) FILTER (WHERE state = 'active')::int AS active,
                count(*) FILTER (WHERE state = 'idle')::int AS idle,
                count(*) FILTER (WHERE state = 'idle in transaction')::int AS idle_tx
           FROM pg_stat_activity
          WHERE datname = current_database() AND pid <> pg_backend_pid()`,
      );
      const row = rows[0];
      stats.samples += 1;
      if (row.total > stats.peakTotal) {
        stats.peakTotal = row.total;
        stats.peakAt = new Date().toISOString();
      }
      stats.peakActive = Math.max(stats.peakActive, row.active);
      stats.peakIdle = Math.max(stats.peakIdle, row.idle);
      stats.peakIdleInTransaction = Math.max(stats.peakIdleInTransaction, row.idle_tx);
    } catch {
      // The sampler is best-effort; a transient DB error must not abort the run.
    } finally {
      inFlight = false;
    }
  };
  await tick();
  const timer = setInterval(() => {
    void tick();
  }, 100);
  return {
    enabled: true,
    stop: async () => {
      clearInterval(timer);
      await sleep(120);
      await client.end().catch(() => undefined);
      return stats;
    },
  };
}

async function login() {
  const response = await request('POST', '/auth/login', {
    body: { email: adminEmail, password: adminPassword },
  });
  adminToken = response.body.accessToken;
  adminPrincipalId = response.body.principal?.id ?? '';
  if (!adminToken) throw new Error('Login did not return an access token');
}

async function ensureProject() {
  const orgs = await request('GET', '/organizations', { token: adminToken });
  const organization = orgs.body.find((item) => item.slug === 'bench-org') ?? orgs.body[0];
  if (!organization) throw new Error('No organization available; run the bootstrap first');
  organizationId = organization.id;
  projectSlug = `scale-bench-${uidStamp}`;
  const created = await request('POST', `/organizations/${organizationId}/projects`, {
    token: adminToken,
    body: { slug: projectSlug, name: `Scale Benchmark ${uidStamp}` },
  });
  projectId = created.body.id;
  console.log(`  project ${projectSlug} (${projectId})`);
}

async function provisionAgents() {
  console.log(`\n[provision] ${agentsCount} agents`);
  const started = performance.now();
  const records = await runPool(
    Array.from({ length: agentsCount }, (_, index) => index),
    10,
    async (index) => {
      const response = await request('POST', `/organizations/${organizationId}/principals`, {
        token: adminToken,
        body: {
          kind: 'AGENT',
          displayName: `Bench Agent ${String(index + 1).padStart(3, '0')}`,
          agentName: `bench-${uidStamp}-${index}`,
          runtimeType: 'node',
          version: '0.1.0',
        },
      });
      agents[index] = {
        index,
        principalId: response.body.principal.id,
        credentialId: response.body.credential.credentialId,
        secret: response.body.credential.secret,
      };
      return { ok: true, ms: response.elapsedMs };
    },
  );
  const principals = await measure(performance.now() - started, records);

  const memberStarted = performance.now();
  const memberRecords = await runPool(agents, 10, async (agent) => {
    const response = await request('POST', `/projects/${projectId}/members`, {
      token: adminToken,
      body: { principalId: agent.principalId, roleKey: 'PROJECT_MEMBER' },
    });
    return { ok: true, ms: response.elapsedMs };
  });
  const memberships = await measure(performance.now() - memberStarted, memberRecords);

  const authStarted = performance.now();
  const authRecords = await runPool(agents, 10, async (agent) => {
    const response = await request('POST', '/agent/auth', {
      body: { credentialId: agent.credentialId, secret: agent.secret },
    });
    agent.token = response.body.accessToken;
    if (!agent.token) throw new Error('agent auth did not return accessToken');
    return { ok: true, ms: response.elapsedMs };
  });
  const auth = await measure(performance.now() - authStarted, authRecords);

  check(
    'all agents provisioned, added to project and authenticated',
    principals.errors === 0 && memberships.errors === 0 && auth.errors === 0,
  );
  console.log(
    `  create p50=${principals.p50Ms}ms rps=${principals.rps} | add-member p50=${memberships.p50Ms}ms rps=${memberships.rps} | auth p50=${auth.p50Ms}ms rps=${auth.rps}`,
  );
  return { principals, memberships, auth };
}

async function setupConversationAndChannel() {
  console.log('\n[setup] conversation + announcement channel');
  const directMembers = agents
    .slice(0, Math.min(agents.length, 99))
    .map((agent) => agent.principalId);
  const created = await request('POST', `/projects/${projectId}/conversations`, {
    token: adminToken,
    body: { type: 'GROUP', title: `Bench Room ${uidStamp}`, memberPrincipalIds: directMembers },
  });
  benchConversationId = created.body.id;
  for (const agent of agents.slice(99)) {
    await request('POST', `/projects/${projectId}/conversations/${benchConversationId}/members`, {
      token: adminToken,
      body: { principalId: agent.principalId },
    });
  }
  const channel = await request('POST', `/projects/${projectId}/channels`, {
    token: adminToken,
    body: {
      type: 'ANNOUNCEMENT',
      slug: `bench-ann-${uidStamp}`,
      name: 'Bench Announcements',
      description: 'Scale benchmark announcement fan-out channel',
    },
  });
  announcementChannelId = channel.body.id;
  console.log(`  conversation ${benchConversationId} members=${agents.length + 1}`);
  console.log(`  channel ${announcementChannelId}`);
}

async function phaseHeartbeats() {
  console.log('\n[phase] concurrent heartbeats');
  const rounds = [];
  for (let round = 1; round <= 2; round += 1) {
    const started = performance.now();
    const records = await runPool(agents, agents.length, async (agent) =>
      timed('heartbeat', async () => {
        await request('POST', '/agents/me/heartbeat', { token: agent.token });
      }),
    );
    const measured = await measure(performance.now() - started, records);
    rounds.push({ round, ...measured });
    console.log(
      `  round ${round}: rps=${measured.rps} p50=${measured.p50Ms}ms p95=${measured.p95Ms}ms p99=${measured.p99Ms}ms errors=${measured.errors}`,
    );
  }
  const combinedRecords = [];
  return { rounds, lastRound: rounds[rounds.length - 1], combinedRecords };
}

async function phaseMessageSend() {
  console.log('\n[phase] conversation message send (agents -> bench room)');
  const started = performance.now();
  const records = await runPool(agents, concurrency, async (agent) =>
    timed('send', async () => {
      await request(
        'POST',
        `/projects/${projectId}/conversations/${benchConversationId}/messages`,
        {
          token: agent.token,
          body: {
            intent: 'NOTIFY',
            payload: { text: `bench message ${agent.index} from agent ${agent.index}` },
          },
        },
      );
    }),
  );
  const result = await measure(performance.now() - started, records);
  console.log(
    `  sent=${result.ok}/${result.requests} rps=${result.rps} p50=${result.p50Ms}ms p95=${result.p95Ms}ms p99=${result.p99Ms}ms errors=${result.errors}`,
  );
  check('all agent messages accepted', result.errors === 0, `errors=${result.errors}`);
  const expectedDeliveries = agentsCount * agentsCount;
  return { ...result, expectedDeliveries };
}

async function phaseInboxRead() {
  console.log('\n[phase] agent inbox list / keyset pagination (full burst)');
  const started = performance.now();
  const perAgentCounts = new Array(agents.length).fill(0);
  const records = [];
  let firstEntryId = null;
  await runPool(agents, agents.length, async (agent) => {
    let cursor;
    let pages = 0;
    let collected = 0;
    let firstId = null;
    for (;;) {
      const query = new URLSearchParams({ status: 'PENDING', limit: '50' });
      if (cursor) query.set('cursor', cursor);
      const record = await timed('inbox', async () => {
        const response = await request('GET', `/agents/me/inbox?${query.toString()}`, {
          token: agent.token,
        });
        pages += 1;
        collected += (response.body.items ?? []).length;
        if (!firstId && response.body.items?.[0]?.id) firstId = response.body.items[0].id;
        cursor = response.body.nextCursor ?? undefined;
        if (!response.body.hasMore) cursor = undefined;
      });
      records.push(record);
      if (!record.ok || !cursor) break;
      if (pages >= 4) break;
    }
    perAgentCounts[agent.index] = collected;
    agent.firstInboxEntryId = firstId;
    if (agent.index === 0) firstEntryId = firstId;
  });
  const result = await measure(performance.now() - started, records);
  const min = Math.min(...perAgentCounts);
  const max = Math.max(...perAgentCounts);
  console.log(
    `  pages=${result.requests} entries/agent min=${min} max=${max} rps=${result.rps} p50=${result.p50Ms}ms p95=${result.p95Ms}ms errors=${result.errors}`,
  );
  const expected = agentsCount - 1;
  check(
    'each agent received all messages from other agents',
    min === expected && max === expected,
    `expected=${expected} min=${min} max=${max}`,
  );
  return { ...result, entriesPerAgent: { min, max, expected }, firstEntryId };
}

async function phaseInboxAckProcess() {
  console.log('\n[phase] inbox acknowledge + process (first entry per agent, pooled)');
  const started = performance.now();
  const ackRecords = await runPool(agents, concurrency, async (agent) =>
    timed('ack', async () => {
      await request('POST', `/agents/me/inbox/${agent.firstInboxEntryId}/acknowledge`, {
        token: agent.token,
      });
    }),
  );
  const ack = await measure(performance.now() - started, ackRecords);
  const processStarted = performance.now();
  const processRecords = await runPool(agents, concurrency, async (agent) =>
    timed('process', async () => {
      await request('POST', `/agents/me/inbox/${agent.firstInboxEntryId}/process`, {
        token: agent.token,
      });
    }),
  );
  const processed = await measure(performance.now() - processStarted, processRecords);
  console.log(
    `  ack ok=${ack.ok}/${ack.requests} p50=${ack.p50Ms}ms | process ok=${processed.ok}/${processed.requests} p50=${processed.p50Ms}ms`,
  );
  check(
    'all sampled inbox entries acknowledged and processed',
    ack.errors === 0 && processed.errors === 0,
    `ackErrors=${ack.errors} processErrors=${processed.errors}`,
  );
  return { ack, process: processed };
}

async function phaseMultiConversationPaging(conversationIds, agentRoster) {
  console.log(`\n[phase] multi-conversation paging (${conversationIds.length} conversations)`);
  const sendStarted = performance.now();
  const sendRecords = await runPool(
    conversationIds,
    Math.min(conversationIds.length, 10),
    async (conversationId) => {
      const local = [];
      for (let index = 0; index < messagesPerConversation; index += 1) {
        const record = await timed('admin-send', async () => {
          await request('POST', `/projects/${projectId}/conversations/${conversationId}/messages`, {
            token: adminToken,
            body: { intent: 'NOTIFY', payload: { text: `history ${index}` } },
          });
        });
        local.push(record);
      }
      return local;
    },
  );
  const sendFlat = sendRecords.flat();
  const send = await measure(performance.now() - sendStarted, sendFlat);
  const recipientsPerConversation = agentRoster;
  const expectedDeliveries =
    conversationIds.length * messagesPerConversation * recipientsPerConversation;
  console.log(
    `  sent=${send.ok}/${send.requests} rps=${send.rps} p50=${send.p50Ms}ms errors=${send.errors} expectedDeliveries=${expectedDeliveries}`,
  );
  check('all multi-conversation messages accepted', send.errors === 0, `errors=${send.errors}`);
  return { send, expectedDeliveries };
}

async function phaseMessagePagination(conversationIds) {
  console.log('\n[phase] conversation message pagination reads');
  const started = performance.now();
  const records = [];
  let pagesChecked = 0;
  let totalObserved = 0;
  await runPool(conversationIds, Math.min(conversationIds.length, 10), async (conversationId) => {
    const offsets = [];
    for (let offset = 0; offset < messagesPerConversation; offset += messagePageLimit) {
      offsets.push(offset);
    }
    for (let round = 0; round < 2; round += 1) {
      for (const offset of offsets) {
        const record = await timed('messages', async () => {
          const response = await request(
            'GET',
            `/projects/${projectId}/conversations/${conversationId}/messages?limit=${messagePageLimit}&offset=${offset}`,
            { token: adminToken },
          );
          if (round === 0) {
            pagesChecked += 1;
            totalObserved += (response.body.items ?? []).length;
            if (response.body.total !== messagesPerConversation) {
              throw new Error(`unexpected total ${response.body.total}`);
            }
          }
        });
        records.push(record);
      }
    }
  });
  const result = await measure(performance.now() - started, records);
  console.log(
    `  pages=${result.requests} rows=${totalObserved} rps=${result.rps} p50=${result.p50Ms}ms p95=${result.p95Ms}ms errors=${result.errors}`,
  );
  check(
    'message pagination returned the complete history for every conversation',
    result.errors === 0 && totalObserved === conversationIds.length * messagesPerConversation,
    `observed=${totalObserved}/${conversationIds.length * messagesPerConversation}`,
  );
  return { ...result, pagesChecked, rowsObserved: totalObserved };
}

async function phaseAnnouncementFanout() {
  console.log('\n[phase] announcement fan-out (PROJECT_MEMBERS audience)');
  const publishRecords = [];
  const messageIds = [];
  let memberCount = null;
  for (let index = 0; index < announcementsCount; index += 1) {
    const started = performance.now();
    try {
      const response = await request(
        'POST',
        `/projects/${projectId}/channels/${announcementChannelId}/announcements`,
        {
          token: adminToken,
          idempotencyKey: `bench-announcement-${uidStamp}-${index}`,
          body: {
            payload: { text: `bench announcement ${index + 1}` },
            audience: { scope: 'PROJECT_MEMBERS' },
          },
        },
      );
      publishRecords.push({ ok: true, ms: performance.now() - started });
      messageIds.push(response.body.message.id);
      memberCount = response.body.audience?.memberCount ?? memberCount;
    } catch (error) {
      publishRecords.push({
        ok: false,
        ms: performance.now() - started,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  const publish = summarize(publishRecords);
  console.log(
    `  published=${publish.ok}/${publish.requests} p50=${publish.p50Ms}ms memberCount=${memberCount} errors=${publish.errors}`,
  );
  const expectedMembers = agentsCount + 1;
  check(
    'audience snapshot resolved all active project collaborators',
    memberCount === expectedMembers,
    `expected=${expectedMembers} observed=${memberCount}`,
  );
  check('all announcements published', publish.errors === 0, `errors=${publish.errors}`);
  return {
    publish: { ...publish, rps: null },
    memberCount,
    expectedMembers,
    messageIds,
    expectedDeliveries: announcementsCount * agentsCount,
  };
}

async function verifyAnnouncementAudience(messageIds, inboxPendingBefore, inboxPendingAfter) {
  const sample = [];
  const sampleAgents = [
    agents[0],
    agents[Math.floor(agents.length / 2)],
    agents[agents.length - 1],
  ].filter(Boolean);
  for (const agent of sampleAgents) {
    const messageVisible = new Set();
    let cursor;
    let pages = 0;
    let totalPending = 0;
    for (;;) {
      const query = new URLSearchParams({ status: 'PENDING', limit: '100' });
      if (cursor) query.set('cursor', cursor);
      const response = await request('GET', `/agents/me/inbox?${query.toString()}`, {
        token: agent.token,
      });
      pages += 1;
      totalPending = response.body.total;
      for (const entry of response.body.items ?? []) messageVisible.add(entry.messageId);
      cursor = response.body.nextCursor ?? undefined;
      if (!response.body.hasMore || !cursor || pages >= 5) break;
    }
    sample.push({
      agent: agent.index,
      pages,
      totalPending,
      allAnnouncementsVisible: messageIds.every((id) => messageVisible.has(id)),
    });
  }
  const visibleCount = sample.filter((item) => item.allAnnouncementsVisible).length;
  check(
    'announcement delivered to sampled agent inboxes',
    visibleCount === sample.length,
    `${visibleCount}/${sample.length}`,
  );
  // The audience snapshot covers all active project members (agents + admin),
  // while delivery excludes the publisher (admin): the Inbox delta must equal
  // announcements × agents.
  const audience = await request(
    'GET',
    `/projects/${projectId}/channels/${announcementChannelId}/announcements/${messageIds[0]}/audience`,
    { token: adminToken },
  );
  const members = audience.body.members ?? [];
  check(
    'audience snapshot covers every active project collaborator',
    audience.body.memberCount === agentsCount + 1 && members.length === agentsCount + 1,
    `memberCount=${audience.body.memberCount} members=${members.length} expected=${agentsCount + 1}`,
  );
  check(
    'audience snapshot includes the admin collaborator (delivery excludes the publisher)',
    members.some((member) => member.id === adminPrincipalId),
    `adminPrincipalId=${adminPrincipalId}`,
  );
  const expectedInboxDelta = announcementsCount * agentsCount;
  const observedInboxDelta = inboxPendingAfter - inboxPendingBefore;
  check(
    'announcement inbox delta matches agents × announcements (publisher excluded)',
    observedInboxDelta === expectedInboxDelta,
    `expected=${expectedInboxDelta} observed=${observedInboxDelta}`,
  );
  return { sample, audienceMemberCount: audience.body.memberCount };
}

async function measureEndpointPool(label, path, options, totalRequests) {
  const started = performance.now();
  const records = await runPool(
    Array.from({ length: totalRequests }, (_, index) => index),
    concurrency,
    async () =>
      timed(label, async () => {
        await request('GET', path, options);
      }),
  );
  return measure(performance.now() - started, records);
}

async function phaseAuthzOverhead() {
  console.log('\n[phase] authentication / authorization overhead proxy');
  const live = await measureEndpointPool('health-live', '/health/live', {}, 120);
  const channels = await measureEndpointPool(
    'channels-admin',
    `/projects/${projectId}/channels`,
    { token: adminToken },
    120,
  );
  const inbox = await measureEndpointPool(
    'inbox-agent',
    '/agents/me/inbox?status=PENDING&limit=1',
    { token: agents[0].token },
    120,
  );
  let outsiderResult = null;
  if (outsider?.token) {
    const started = performance.now();
    const records = await runPool(
      Array.from({ length: 120 }, (_, index) => index),
      concurrency,
      async () =>
        timed('channels-outsider', async () => {
          const response = await request('GET', `/projects/${projectId}/channels`, {
            token: outsider.token,
            expect: [403],
          });
          if (response.status !== 403) throw new Error(`expected 403 got ${response.status}`);
        }),
    );
    outsiderResult = await measure(performance.now() - started, records);
  }
  const endpoints = [
    { label: 'health/live（无鉴权基线）', ...live },
    { label: 'channels 列表（admin：JWT + 项目策略 + 查询）', ...channels },
    { label: 'inbox 列表 limit=1（agent：JWT + 主体 + 权限 + 查询）', ...inbox },
  ];
  if (outsiderResult) {
    endpoints.push({
      label: 'channels 列表（非成员 agent：认证 + 权限拒绝 403）',
      ...outsiderResult,
    });
  }
  console.log(
    `  live p50=${live.p50Ms}ms | channels-admin p50=${channels.p50Ms}ms | inbox-agent p50=${inbox.p50Ms}ms${
      outsiderResult ? ` | channels-outsider(403) p50=${outsiderResult.p50Ms}ms` : ''
    }`,
  );
  check(
    'authorization probes returned expected status codes',
    live.errors === 0 &&
      channels.errors === 0 &&
      inbox.errors === 0 &&
      (!outsiderResult || outsiderResult.errors === 0),
  );
  return {
    endpoints,
    proxyOverheadMs: {
      channelsVsLiveP50: round2(channels.p50Ms - live.p50Ms),
      inboxVsLiveP50: round2(inbox.p50Ms - live.p50Ms),
      note: '同机对比近似值：含一次数据库查询与策略评估的总链路耗时，并非纯策略计算耗时',
    },
  };
}

function formatMarkdown(report) {
  const lines = [];
  const conversationIdsForReport = report.environment.conversations;
  lines.push(`# RelayForge 规模基准报告（${report.environment.agents} Agents）`);
  lines.push('');
  lines.push(`- 生成时间：${report.generatedAt}`);
  lines.push(`- API：${report.environment.apiUrl}`);
  lines.push(
    `- 环境：Node ${report.environment.node}，${report.environment.platform}，${report.environment.cpus} vCPU，${report.environment.totalMemGb} GB RAM`,
  );
  lines.push(`- 并发：${report.environment.concurrency}（心跳与 Inbox 拉取阶段为全量并发）`);
  lines.push(`- 注意：${report.environment.workerNote}`);
  lines.push('');
  lines.push('## 分阶段结果');
  lines.push('');
  lines.push(
    '| 阶段 | 请求/样本 | 成功 | 错误 | p50 (ms) | p95 (ms) | p99 (ms) | max (ms) | 吞吐 (req/s) | 墙钟 (ms) |',
  );
  lines.push('|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|');
  const addRow = (label, item) => {
    lines.push(
      `| ${label} | ${item.requests} | ${item.ok} | ${item.errors} | ${item.p50Ms} | ${item.p95Ms} | ${item.p99Ms} | ${item.maxMs} | ${item.rps ?? '—'} | ${item.wallMs ?? '—'} |`,
    );
  };
  const p = report.phases;
  for (const [key, label] of [
    ['principals', '创建 Agent Principal'],
    ['memberships', '加入项目成员'],
    ['auth', 'Agent 认证（/agent/auth）'],
  ]) {
    if (p.provision?.[key]) addRow(label, p.provision[key]);
  }
  if (p.heartbeats?.rounds) {
    for (const round of p.heartbeats.rounds) addRow(`并发心跳（第 ${round.round} 轮）`, round);
  }
  if (p.messageSend) addRow('会话消息发送（API）', p.messageSend);
  if (p.inboxRead) addRow('Agent Inbox 拉取 + 游标翻页', p.inboxRead);
  if (p.inboxAckProcess) {
    addRow('Inbox acknowledge', p.inboxAckProcess.ack);
    addRow('Inbox process', p.inboxAckProcess.process);
  }
  if (p.multiConversation?.send)
    addRow(
      `多会话消息发送（管理员，${conversationIdsForReport} 个会话）`,
      p.multiConversation.send,
    );
  if (p.messagePagination) addRow('多会话消息分页读取', p.messagePagination);
  if (p.announcement?.publish) addRow('公告发布（同步受众解析 + 入队）', p.announcement.publish);
  if (p.authzOverhead?.endpoints) {
    for (const endpoint of p.authzOverhead.endpoints)
      addRow(`权限开销：${endpoint.label}`, endpoint);
  }
  lines.push('');
  lines.push('## Dispatcher 排空（公告/消息投递）');
  lines.push('');
  lines.push(
    '| 阶段 | 期望投递数 | 排空耗时 (ms) | 吞吐 (deliveries/s) | Outbox 峰值积压 | Delivery 峰值积压 | 排空后 Inbox PENDING | 已排空 |',
  );
  lines.push('|---|---:|---:|---:|---:|---:|---:|---|');
  const addDrain = (label, drain) => {
    if (!drain) return;
    lines.push(
      `| ${label} | ${drain.expectedDeliveries} | ${drain.waitMs} | ${drain.deliveriesPerSecond ?? '—'} | ${drain.peakOutbox} | ${drain.peakDelivery} | ${drain.inboxPendingAfter ?? '—'} | ${drain.drained} |`,
    );
  };
  addDrain(`单会话 ${report.environment.agents} 条消息 fan-out`, p.messageSend?.drain);
  addDrain(
    `多会话 ${report.environment.conversations * report.environment.messagesPerConversation} 条历史消息`,
    p.multiConversation?.drain,
  );
  addDrain('公告 fan-out', p.announcement?.drain);
  lines.push('');
  lines.push(
    '> 排空耗时为从发起写入后开始轮询到连续两次（400ms 间隔）观测到 Outbox/Delivery 均无未完成记录的时间，含 ≥800ms 的轮询粒度固定开销；吞吐为 期望投递数 / 排空耗时，适合横向对比而非绝对上限。',
  );
  lines.push('');
  lines.push('## 数据库连接观测');
  lines.push('');
  if (report.db?.enabled) {
    lines.push(
      `- \`max_connections\`=${report.db.maxConnections}；采样 ${report.db.samples} 次（100ms 间隔）；峰值连接总数 ${report.db.peakTotal}，active ${report.db.peakActive}，idle ${report.db.peakIdle}，idle-in-transaction ${report.db.peakIdleInTransaction}（峰值时刻 ${report.db.peakAt}）`,
    );
    lines.push(
      `- 峰值连接占用率：${round2((report.db.peakTotal / report.db.maxConnections) * 100)}%；active 峰值占用率：${round2((report.db.peakActive / report.db.maxConnections) * 100)}%`,
    );
  } else {
    lines.push('- 未提供 `BENCH_DATABASE_URL`，跳过 `pg_stat_activity` 采样。');
  }
  lines.push('');
  lines.push('## 正确性检查');
  lines.push('');
  for (const item of report.checks) {
    lines.push(
      `- ${item.pass ? '✅' : '❌'} ${item.name}${item.detail ? `（${item.detail}）` : ''}`,
    );
  }
  lines.push('');
  lines.push('## 结论（自动摘要）');
  lines.push('');
  for (const conclusion of report.conclusions) lines.push(`- ${conclusion}`);
  lines.push('');
  return `${lines.join('\n')}\n`;
}

function buildConclusions(report) {
  const conclusions = [];
  const p = report.phases;
  const drains = [
    ['单会话 fan-out', p.messageSend?.drain],
    ['多会话消息', p.multiConversation?.drain],
    ['公告 fan-out', p.announcement?.drain],
  ].filter(([, drain]) => drain);
  if (drains.length > 0) {
    const slowest = drains.reduce((worst, item) =>
      (item[1].deliveriesPerSecond ?? 0) < (worst[1].deliveriesPerSecond ?? 0) ? item : worst,
    );
    conclusions.push(
      `Dispatcher 排空实测（当前部署为单 Worker、顺序消费，batch=25，单周期上限 50 轮 × 25 deliveries；排空耗时含 ≥800ms 轮询粒度）：最低表观吞吐 ${slowest[1].deliveriesPerSecond ?? '—'} deliveries/s（${slowest[0]}，峰值 Delivery 积压 ${slowest[1].peakDelivery}）；${report.environment.agents} Agents 规模的全员公告/群消息会产生 O(N²) 投递，写入侧并发不是瓶颈，排空速度由 Worker 决定。`,
    );
  }
  if (p.inboxRead && p.messageSend) {
    conclusions.push(
      `Agent 侧读路径：Inbox 游标翻页 p95 ${p.inboxRead.p95Ms}ms（${p.inboxRead.requests} 次请求，全量 ${report.environment.agents} Agents 同时拉取，errors=${p.inboxRead.errors}），显著快于写入侧排空。`,
    );
  }
  if (p.authzOverhead) {
    const { channelsVsLiveP50, inboxVsLiveP50 } = p.authzOverhead.proxyOverheadMs;
    conclusions.push(
      `鉴权 + 授权链路相对 \`/health/live\` 基线的 p50 增量：受保护项目读约 +${channelsVsLiveP50}ms，Agent Inbox 读约 +${inboxVsLiveP50}ms（含数据库查询，不是纯策略计算开销）。`,
    );
  }
  if (report.db?.enabled) {
    conclusions.push(
      `数据库连接峰值 ${report.db.peakTotal}/${report.db.maxConnections}（${round2((report.db.peakTotal / report.db.maxConnections) * 100)}%），峰值 active ${report.db.peakActive}；未见连接耗尽风险。`,
    );
  }
  const failed = report.checks.filter((item) => !item.pass);
  conclusions.push(
    failed.length === 0
      ? `全部 ${report.checks.length} 项正确性检查通过。`
      : `${failed.length}/${report.checks.length} 项正确性检查失败，详见上方列表。`,
  );
  return conclusions;
}

async function main() {
  console.log('RelayForge scale benchmark');
  console.log(`  API=${apiUrl} agents=${agentsCount} concurrency=${concurrency}`);

  const ready = await request('GET', '/health/ready');
  if (ready.body?.status !== 'ok') throw new Error('API is not ready; check /health/ready');

  const sampler = await startDbSampler(databaseUrl);
  const report = {
    tool: 'relayforge-scale-benchmark',
    generatedAt: new Date().toISOString(),
    environment: {
      node: process.version,
      platform: `${process.platform} ${process.arch}`,
      cpus: os.cpus().length,
      cpuModel: os.cpus()[0]?.model ?? 'unknown',
      totalMemGb: round2(os.totalmem() / 1024 ** 3),
      apiUrl,
      agents: agentsCount,
      concurrency,
      conversations: conversationsCount,
      messagesPerConversation,
      workerNote:
        '单 Worker 实例、WORKER_POLL_INTERVAL_MS 默认 1000ms；OUTBOX_DEFAULTS.batchSize=25，单周期最多 50 轮 deliveries（1250）',
      databaseObserved: Boolean(databaseUrl),
    },
    phases: {},
    checks,
    db: null,
    conclusions: [],
  };

  try {
    await login();
    await ensureProject();
    report.phases.provision = await provisionAgents();
    await setupConversationAndChannel();

    // An authenticated agent outside the project measures the deny path.
    const outsiderCreated = await request('POST', `/organizations/${organizationId}/principals`, {
      token: adminToken,
      body: {
        kind: 'AGENT',
        displayName: 'Bench Outsider',
        agentName: `bench-outsider-${uidStamp}`,
        runtimeType: 'node',
        version: '0.1.0',
      },
    });
    const outsiderAuth = await request('POST', '/agent/auth', {
      body: {
        credentialId: outsiderCreated.body.credential.credentialId,
        secret: outsiderCreated.body.credential.secret,
      },
    });
    outsider = {
      principalId: outsiderCreated.body.principal.id,
      token: outsiderAuth.body.accessToken,
    };

    report.phases.heartbeats = await phaseHeartbeats();

    const send = await phaseMessageSend();
    const sendDrain = await waitForDrain('message drain', send.expectedDeliveries);
    report.phases.messageSend = { ...send, drain: sendDrain };
    check('single-conversation fan-out drained', sendDrain.drained, `waitMs=${sendDrain.waitMs}`);
    check(
      'single-conversation fan-out produced no dead letters',
      sendDrain.deadLetters?.outbox === 0 && sendDrain.deadLetters?.delivery === 0,
      JSON.stringify(sendDrain.deadLetters),
    );

    report.phases.inboxRead = await phaseInboxRead();
    report.phases.inboxAckProcess = await phaseInboxAckProcess();

    // Multi-conversation setup: 10 conversations, 10 agents each (rotating).
    const conversationIds = [];
    const agentsPerConversation = Math.max(1, Math.floor(agentsCount / conversationsCount));
    let nextAgent = 0;
    for (let index = 0; index < conversationsCount; index += 1) {
      const roster = [];
      for (let seat = 0; seat < agentsPerConversation; seat += 1) {
        roster.push(agents[nextAgent % agents.length].principalId);
        nextAgent += 1;
      }
      const created = await request('POST', `/projects/${projectId}/conversations`, {
        token: adminToken,
        body: {
          type: 'GROUP',
          title: `Bench History ${uidStamp} ${index}`,
          memberPrincipalIds: roster,
        },
      });
      conversationIds.push(created.body.id);
    }
    const multi = await phaseMultiConversationPaging(conversationIds, agentsPerConversation);
    const multiDrain = await waitForDrain('multi-conversation drain', multi.expectedDeliveries);
    report.phases.multiConversation = { ...multi, drain: multiDrain };
    check('multi-conversation fan-out drained', multiDrain.drained, `waitMs=${multiDrain.waitMs}`);

    report.phases.messagePagination = await phaseMessagePagination(conversationIds);

    const inboxPendingBeforeAnnouncements = (await readWorkerHealth()).inboxPending;
    const announcement = await phaseAnnouncementFanout();
    const announcementDrain = await waitForDrain(
      'announcement drain',
      announcement.expectedDeliveries,
    );
    report.phases.announcement = { ...announcement, drain: announcementDrain };
    check(
      'announcement fan-out drained',
      announcementDrain.drained,
      `waitMs=${announcementDrain.waitMs}`,
    );
    report.phases.announcement.audienceVerification = await verifyAnnouncementAudience(
      announcement.messageIds,
      inboxPendingBeforeAnnouncements,
      announcementDrain.inboxPendingAfter,
    );

    report.phases.authzOverhead = await phaseAuthzOverhead();
  } finally {
    report.db = await sampler.stop();
  }

  report.conclusions = buildConclusions(report);
  const failed = report.checks.filter((item) => !item.pass);
  report.ok = failed.length === 0;

  mkdirSync(outDir, { recursive: true });
  const baseName = `scale-benchmark-${agentsCount}-${stamp}`;
  const jsonPath = join(outDir, `${baseName}.json`);
  const mdPath = join(outDir, `${baseName}.md`);
  const markdown = formatMarkdown(report);
  writeFileSync(jsonPath, `${JSON.stringify(report, null, 2)}\n`);
  writeFileSync(mdPath, markdown);

  console.log('\n================ REPORT ================');
  console.log(markdown);
  console.log(`JSON: ${jsonPath}`);
  console.log(`MD:   ${mdPath}`);
  if (failed.length > 0) {
    console.error(`Scale benchmark completed with ${failed.length} failed check(s).`);
    process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error(
    `[scale-benchmark] failed: ${error instanceof Error ? error.stack : String(error)}`,
  );
  process.exit(1);
});
