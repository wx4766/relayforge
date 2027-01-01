#!/usr/bin/env node
/**
 * Local substitutes for the two external SaaS dependencies of the Phase 7
 * pilot (E2/E3):
 *
 *   1. GitHub REST + Webhook stub (default 127.0.0.1:58001)
 *      - GET  /repos/:owner/:repo/pulls/:number
 *      - GET  /rate_limit
 *      - POST /repos/:owner/:repo/statuses/:sha
 *      - POST /__admin/pulls                register / update a synthetic PR
 *      - POST /__admin/merge                mark a PR merged and deliver a signed
 *                                           `pull_request` webhook to RelayForge
 *      - POST /__admin/webhooks/deliver     deliver an arbitrary signed event
 *      - POST /__admin/mode                 inject GitHub failures (503/429)
 *      - GET  /__admin/state                requests, PRs, statuses, deliveries
 *   2. OTLP/HTTP trace sink (default 127.0.0.1:54318)
 *      - POST /v1/traces|metrics|logs       accept and count exported payloads
 *      - GET  /__stats                      counters for evidence
 *
 * Only used by `scripts/pilot/*`; never imported by production code.
 */
import { createHmac, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';

function parseArgs(argv) {
  const args = {};
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (!token.startsWith('--')) continue;
    const key = token.slice(2);
    const next = argv[index + 1];
    if (next === undefined || next.startsWith('--')) args[key] = true;
    else {
      args[key] = next;
      index += 1;
    }
  }
  return args;
}

const args = parseArgs(process.argv.slice(2));
const githubPort = Number(args['github-port'] ?? process.env.PILOT_GITHUB_STUB_PORT ?? 58001);
const otlpPort = Number(args['otlp-port'] ?? process.env.PILOT_OTLP_SINK_PORT ?? 54318);
const expectedToken = process.env.GITHUB_TOKEN ?? 'ghp_pilot_local_token';
const webhookSecret = process.env.GITHUB_WEBHOOK_SECRET ?? 'whsec_pilot_local_webhook_secret';
const webhookUrl =
  process.env.PILOT_WEBHOOK_URL ?? 'http://127.0.0.1:53000/api/v1/integrations/github/webhook';

const state = {
  pulls: new Map(),
  statuses: [],
  requests: [],
  deliveries: [],
  mode: { prReadStatus: null, statusPostStatus: null, rateLimited: false },
  nextStatusId: 1,
};

function pullKey(repository, number) {
  return `${String(repository).toLowerCase()}#${Number(number)}`;
}

function json(res, status, body, headers = {}) {
  const payload = Buffer.from(JSON.stringify(body));
  res.writeHead(status, {
    'content-type': 'application/json',
    'content-length': payload.length,
    ...headers,
  });
  res.end(payload);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function parseJson(buffer) {
  if (!buffer || buffer.length === 0) return null;
  try {
    return JSON.parse(buffer.toString('utf8'));
  } catch {
    return null;
  }
}

function sign(rawBody) {
  return `sha256=${createHmac('sha256', webhookSecret).update(rawBody).digest('hex')}`;
}

async function deliverWebhook({ event, deliveryId, payload }) {
  const raw = Buffer.from(JSON.stringify(payload), 'utf8');
  const id = deliveryId ?? `pilot-delivery-${randomUUID()}`;
  const startedAt = Date.now();
  let status = 0;
  let responseBody = '';
  try {
    const response = await fetch(webhookUrl, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-github-event': event,
        'x-github-delivery': id,
        'x-hub-signature-256': sign(raw),
      },
      body: raw,
    });
    status = response.status;
    responseBody = await response.text();
  } catch (error) {
    responseBody = `delivery error: ${error instanceof Error ? error.message : String(error)}`;
  }
  const record = {
    deliveryId: id,
    event,
    payload,
    target: webhookUrl,
    status,
    responseBody: responseBody.slice(0, 2000),
    durationMs: Date.now() - startedAt,
    deliveredAt: new Date().toISOString(),
  };
  state.deliveries.push(record);
  return record;
}

async function handleGithub(req, res, rawBody) {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1');
  const path = url.pathname;
  const method = req.method ?? 'GET';
  const body = parseJson(rawBody);
  state.requests.push({
    method,
    path,
    body,
    authorization: req.headers.authorization ?? null,
    at: new Date().toISOString(),
  });

  if (method === 'GET' && path === '/__admin/health') {
    return json(res, 200, { ok: true, pulls: state.pulls.size, mode: state.mode });
  }

  if (method === 'GET' && path === '/__admin/state') {
    return json(res, 200, {
      pulls: [...state.pulls.values()],
      statuses: state.statuses,
      requests: state.requests,
      deliveries: state.deliveries,
      mode: state.mode,
    });
  }

  if (method === 'POST' && path === '/__admin/mode') {
    Object.assign(state.mode, body ?? {});
    return json(res, 200, { mode: state.mode });
  }

  if (method === 'POST' && path === '/__admin/pulls') {
    if (!body?.repository || !body?.number || !body?.headSha) {
      return json(res, 400, { message: 'repository, number, headSha are required' });
    }
    const key = pullKey(body.repository, body.number);
    const existing = state.pulls.get(key);
    const pull = {
      repository: body.repository,
      number: Number(body.number),
      state: body.state ?? existing?.state ?? 'open',
      merged: body.merged ?? existing?.merged ?? false,
      merge_commit_sha: body.mergeCommitSha ?? existing?.merge_commit_sha ?? null,
      draft: false,
      head: { sha: body.headSha, ref: body.headRef ?? `pilot/patch-${body.number}` },
      base: {
        ref: body.baseRef ?? 'main',
        sha: body.baseSha ?? 'b'.repeat(40),
      },
      updatedAt: new Date().toISOString(),
    };
    state.pulls.set(key, pull);
    return json(res, 201, pull);
  }

  if (method === 'POST' && /^\/__admin\/pulls\/\d+\/synchronize$/.test(path)) {
    const number = Number(path.split('/')[3]);
    const repository = body?.repository;
    const key = pullKey(repository, number);
    const pull = state.pulls.get(key);
    if (!pull) return json(res, 404, { message: 'pull not found' });
    pull.head.sha = body.headSha;
    pull.base.ref = body.baseRef ?? pull.base.ref;
    const delivery = await deliverWebhook({
      event: 'pull_request',
      payload: {
        action: 'synchronize',
        number,
        repository: { full_name: repository },
        pull_request: {
          number,
          state: pull.state,
          merged: pull.merged,
          merge_commit_sha: pull.merge_commit_sha,
          head: { sha: pull.head.sha },
          base: { ref: pull.base.ref },
        },
      },
    });
    return json(res, 200, { pull, delivery });
  }

  if (method === 'POST' && /^\/__admin\/pulls\/\d+\/merge$/.test(path)) {
    const number = Number(path.split('/')[3]);
    const repository = body?.repository;
    const key = pullKey(repository, number);
    const pull = state.pulls.get(key);
    if (!pull) return json(res, 404, { message: 'pull not found' });
    pull.state = 'closed';
    pull.merged = true;
    pull.mergedAt = new Date().toISOString();
    pull.merge_commit_sha = body?.mergeCommitSha ?? `${Math.floor(Math.random() * 16)}`.repeat(40);
    const payload = {
      action: 'closed',
      number,
      repository: { full_name: repository },
      pull_request: {
        number,
        state: 'closed',
        merged: true,
        merge_commit_sha: pull.merge_commit_sha,
        head: { sha: body?.headSha ?? pull.head.sha },
        base: { ref: pull.base.ref },
      },
    };
    const delivery = body?.skipWebhook
      ? null
      : await deliverWebhook({ event: 'pull_request', payload });
    return json(res, 200, { pull, delivery });
  }

  if (method === 'POST' && path === '/__admin/webhooks/deliver') {
    const delivery = await deliverWebhook({
      event: body?.event ?? 'pull_request',
      deliveryId: body?.deliveryId,
      payload: body?.payload ?? {},
    });
    return json(res, 200, delivery);
  }

  // Authenticated GitHub REST surface used by the RelayForge backend.
  const auth = req.headers.authorization ?? '';
  if (path.startsWith('/repos/') || path === '/rate_limit') {
    if (auth !== `Bearer ${expectedToken}`) {
      return json(res, 401, { message: 'Bad credentials' });
    }
  }

  if (method === 'GET' && path === '/rate_limit') {
    return json(res, 200, {
      resources: { core: { limit: 5000, remaining: state.mode.rateLimited ? 0 : 4999 } },
    });
  }

  const prMatch = /^\/repos\/([^/]+)\/([^/]+)\/pulls\/(\d+)$/.exec(path);
  if (method === 'GET' && prMatch) {
    if (state.mode.prReadStatus) {
      return json(res, state.mode.prReadStatus, { message: 'Injected GitHub failure' });
    }
    const repository = `${prMatch[1]}/${prMatch[2]}`;
    const pull = state.pulls.get(pullKey(repository, prMatch[3]));
    if (!pull) return json(res, 404, { message: 'Not Found' });
    return json(res, 200, {
      number: pull.number,
      state: pull.state,
      merged: pull.merged,
      draft: pull.draft,
      merge_commit_sha: pull.merge_commit_sha,
      head: { sha: pull.head.sha },
      base: { ref: pull.base.ref, sha: pull.base.sha },
    });
  }

  const statusMatch = /^\/repos\/([^/]+)\/([^/]+)\/statuses\/([0-9a-f]{7,64})$/.exec(path);
  if (method === 'POST' && statusMatch) {
    if (state.mode.rateLimited) {
      return json(
        res,
        429,
        { message: 'API rate limit exceeded' },
        { 'x-ratelimit-remaining': '0' },
      );
    }
    if (state.mode.statusPostStatus) {
      return json(res, state.mode.statusPostStatus, { message: 'Injected GitHub failure' });
    }
    const repo = `${statusMatch[1]}/${statusMatch[2]}`;
    const record = {
      id: state.nextStatusId++,
      repository: repo,
      sha: statusMatch[3],
      state: body?.state ?? 'pending',
      context: body?.context ?? 'relayforge/merge-authorization',
      description: body?.description ?? '',
      target_url: body?.target_url ?? null,
      createdAt: new Date().toISOString(),
    };
    state.statuses.push(record);
    return json(res, 201, record);
  }

  return json(res, 404, { message: 'Not Found' });
}

const otlpStats = {
  traces: { requests: 0, bytes: 0, lastAt: null },
  metrics: { requests: 0, bytes: 0, lastAt: null },
  logs: { requests: 0, bytes: 0, lastAt: null },
  other: { requests: 0, bytes: 0, lastAt: null },
};

function handleOtlp(req, res, rawBody) {
  const path = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
  if (req.method === 'GET' && path === '/__stats') {
    return json(res, 200, otlpStats);
  }
  const key = path.includes('traces')
    ? 'traces'
    : path.includes('metrics')
      ? 'metrics'
      : path.includes('logs')
        ? 'logs'
        : 'other';
  otlpStats[key].requests += 1;
  otlpStats[key].bytes += rawBody.length;
  otlpStats[key].lastAt = new Date().toISOString();
  // OTLP/HTTP JSON or protobuf response: an empty Export*ServiceResponse is
  // valid for both (protobuf empty message == zero bytes; JSON {}).
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end('{}');
}

const githubServer = createServer(async (req, res) => {
  try {
    const rawBody = await readBody(req);
    await handleGithub(req, res, rawBody);
  } catch (error) {
    json(res, 500, { message: error instanceof Error ? error.message : String(error) });
  }
});

const otlpServer = createServer(async (req, res) => {
  try {
    const rawBody = await readBody(req);
    handleOtlp(req, res, rawBody);
  } catch (error) {
    json(res, 500, { message: error instanceof Error ? error.message : String(error) });
  }
});

githubServer.listen(githubPort, '127.0.0.1', () => {
  console.log(`[pilot-stubs] github stub listening on http://127.0.0.1:${githubPort}`);
});
otlpServer.listen(otlpPort, '127.0.0.1', () => {
  console.log(`[pilot-stubs] otlp sink listening on http://127.0.0.1:${otlpPort}`);
});

const stop = () => {
  githubServer.close();
  otlpServer.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 500).unref();
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
