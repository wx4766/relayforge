#!/usr/bin/env node
/**
 * RelayForge reference Agent Connector CLI (M3-03 + Phase 2 demo agent).
 *
 * Outbound-only: talks to the platform over HTTPS/HTTP using the agent
 * credential. Does not perform any reasoning and opens no inbound port.
 *
 * Environment:
 *   RELAYFORGE_BASE_URL       e.g. http://localhost:3000/api/v1
 *   RELAYFORGE_CREDENTIAL_ID  credential id returned when the AGENT principal was created
 *   RELAYFORGE_AGENT_SECRET   one-time secret (only returned once by the platform)
 *
 * Usage:
 *   node examples/connector-cli/relayforge-agent.mjs heartbeat
 *   node examples/connector-cli/relayforge-agent.mjs registration
 *   node examples/connector-cli/relayforge-agent.mjs inbox [PENDING|ACKNOWLEDGED|PROCESSED]
 *   node examples/connector-cli/relayforge-agent.mjs poll [--process]
 *   node examples/connector-cli/relayforge-agent.mjs ack <entryId>
 *   node examples/connector-cli/relayforge-agent.mjs process <entryId>
 *   node examples/connector-cli/relayforge-agent.mjs send <projectId> <conversationId> <text> [idempotencyKey]
 *   node examples/connector-cli/relayforge-agent.mjs reply <projectId> <rootMessageId> <text> [idempotencyKey]
 *   node examples/connector-cli/relayforge-agent.mjs upload <projectId> <file> [artifactType] [workItemId]
 *   node examples/connector-cli/relayforge-agent.mjs patch create --project <id> --defect <id> --patch-file <file> --repo <owner/name> --pr <n> --branch <target> --base <sha> --head <sha> --summary <text>
 *   node examples/connector-cli/relayforge-agent.mjs patch get --project <id> --patch <id>
 *   node examples/connector-cli/relayforge-agent.mjs verification start --project <id> --patch <id> [--note <text>]
 *   node examples/connector-cli/relayforge-agent.mjs verification submit --project <id> --patch <id> --verification <id> --report <json file> --status PASSED|FAILED|ERROR --summary <text> [--attestation <json file>]
 *   node examples/connector-cli/relayforge-agent.mjs merge request --project <id> --patch <id> [--reason <text>]
 *   node examples/connector-cli/relayforge-agent.mjs merge sync --project <id> --patch <id> --decision <id>
 *   node examples/connector-cli/relayforge-agent.mjs work start --project <id> --work-item <id> [--ttl seconds]
 *   node examples/connector-cli/relayforge-agent.mjs work renew --project <id> --execution <id> --token <n> [--ttl seconds]
 *   node examples/connector-cli/relayforge-agent.mjs work complete --project <id> --execution <id> --token <n> [--result json]
 *   node examples/connector-cli/relayforge-agent.mjs work fail --project <id> --execution <id> --token <n> --error <text>
 *   node examples/connector-cli/relayforge-agent.mjs serve [--interval <ms>] [--once]
 *
 * Trace correlation (RF-014): set RELAYFORGE_TRACE_ID to a 32-hex trace id to
 * link several invocations into one trace; otherwise a fresh trace id is
 * generated per run. Every API call sends `x-trace-id` + W3C `traceparent`, and
 * the chosen trace id is printed as a JSON line on stderr.
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { basename, extname } from 'node:path';

const baseUrl = (process.env.RELAYFORGE_BASE_URL ?? 'http://localhost:3000/api/v1').replace(
  /\/+$/,
  '',
);
const credentialId = process.env.RELAYFORGE_CREDENTIAL_ID;
const secret = process.env.RELAYFORGE_AGENT_SECRET;
const configuredTraceId = process.env.RELAYFORGE_TRACE_ID;
const traceId =
  configuredTraceId && /^[0-9a-f]{32}$/.test(configuredTraceId)
    ? configuredTraceId
    : randomBytes(16).toString('hex');

const EVIDENCE_REQUEST_SCHEMA = 'relayforge.engineering.defect.evidence.request';
const EVIDENCE_SUBMITTED_SCHEMA = 'relayforge.engineering.defect.evidence.submitted';

const MIME_BY_EXTENSION = {
  '.txt': 'text/plain',
  '.log': 'text/plain',
  '.json': 'application/json',
  '.md': 'text/markdown',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.pdf': 'application/pdf',
  '.diff': 'text/plain',
  '.patch': 'text/plain',
};

function fail(message) {
  console.error(message);
  process.exit(1);
}

if (!credentialId || !secret) {
  fail(
    'Missing RELAYFORGE_CREDENTIAL_ID or RELAYFORGE_AGENT_SECRET. See examples/connector-cli/README.md.',
  );
}
console.error(JSON.stringify({ traceId }));

async function call(method, path, { body, token, idempotencyKey, soft } = {}) {
  const headers = {
    accept: 'application/json',
    'x-trace-id': traceId,
    traceparent: `00-${traceId}-${randomBytes(8).toString('hex')}-01`,
  };
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (token) headers.authorization = `Bearer ${token}`;
  if (idempotencyKey) headers['idempotency-key'] = idempotencyKey;
  const response = await fetch(`${baseUrl}/${path.replace(/^\/+/, '')}`, {
    method,
    headers,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await response.text();
  let payload = null;
  try {
    payload = text ? JSON.parse(text) : null;
  } catch {
    payload = text;
  }
  if (!response.ok) {
    const responseTraceId = response.headers.get('x-trace-id') ?? traceId;
    const message = `${method} ${path} failed with HTTP ${response.status} (traceId=${responseTraceId}): ${
      typeof payload === 'string' ? payload : JSON.stringify(payload)
    }`;
    if (soft) throw new Error(message);
    fail(message);
  }
  return payload;
}

let tokenExpiresAt = 0;

async function authenticate() {
  const payload = await call('POST', 'agent/auth', {
    body: { credentialId, secret },
  });
  // Access tokens are short-lived (default 900s); refresh well before expiry so
  // the long-running `serve` loop never goes deaf with stale credentials.
  const ttlSeconds = Number.isFinite(payload.expiresIn) ? payload.expiresIn : 900;
  tokenExpiresAt = Date.now() + Math.max(30, ttlSeconds - 60) * 1000;
  return payload.accessToken;
}

function envelope(intent, text) {
  return { intent, payload: { text } };
}

/** Minimal `--flag value` / `--boolean` parser for the engineering commands. */
function parseFlags(args) {
  const flags = {};
  const positional = [];
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg.startsWith('--')) {
      const key = arg.slice(2);
      const next = args[index + 1];
      if (next !== undefined && !next.startsWith('--')) {
        flags[key] = next;
        index += 1;
      } else {
        flags[key] = true;
      }
    } else {
      positional.push(arg);
    }
  }
  return { flags, positional };
}

function requireFlags(flags, names, usage) {
  for (const name of names) {
    if (flags[name] === undefined || flags[name] === true || String(flags[name]).length === 0) {
      fail(`Missing --${name}. Usage: ${usage}`);
    }
  }
}

function printJson(value) {
  console.log(JSON.stringify(value, null, 2));
}

async function createPatchFromFile(token, flags) {
  const usage =
    'patch create --project <id> --defect <id> --patch-file <file> --repo <owner/name> --pr <n> --branch <target> --base <sha> --head <sha> --summary <text> [--risk-notes <text>] [--key <idempotency-key>]';
  requireFlags(
    flags,
    ['project', 'defect', 'patch-file', 'repo', 'pr', 'branch', 'base', 'head', 'summary'],
    usage,
  );
  const info = await stat(flags['patch-file']);
  if (!info.isFile()) fail(`Not a file: ${flags['patch-file']}`);
  const bytes = await readFile(flags['patch-file']);
  const artifact = await uploadBytes(token, flags.project, {
    name: basename(flags['patch-file']),
    contentType: contentTypeForFile(flags['patch-file']),
    bytes,
    artifactType: 'relayforge.engineering.patch',
  });
  return call('POST', `projects/${flags.project}/patch-proposals`, {
    token,
    idempotencyKey: flags.key ?? randomUUID(),
    body: {
      defectCaseId: flags.defect,
      patchArtifactId: artifact.id,
      repository: flags.repo,
      pullRequestNumber: Number(flags.pr),
      targetBranch: flags.branch,
      baseCommit: flags.base,
      headSha: flags.head,
      summary: flags.summary,
      ...(flags['risk-notes'] ? { riskNotes: flags['risk-notes'] } : {}),
    },
  });
}

async function submitVerificationReport(token, flags) {
  const usage =
    'verification submit --project <id> --patch <id> --verification <id> --report <json file> --status PASSED|FAILED|ERROR --summary <text> [--environment <json>] [--attestation <json file>] [--key <idempotency-key>]';
  requireFlags(flags, ['project', 'patch', 'verification', 'report', 'status', 'summary'], usage);
  const status = String(flags.status).toUpperCase();
  if (!['PASSED', 'FAILED', 'ERROR'].includes(status)) {
    fail('--status must be PASSED, FAILED or ERROR');
  }
  const reportPath = flags.report;
  const info = await stat(reportPath);
  if (!info.isFile()) fail(`Not a file: ${reportPath}`);
  const reportText = await readFile(reportPath, 'utf8');
  let reportJson;
  try {
    reportJson = JSON.parse(reportText);
  } catch {
    fail('--report must contain valid JSON');
  }
  if (reportJson.verificationRunId !== flags.verification) {
    fail(
      'report.verificationRunId must equal --verification (start the run first, then bind the report to that run id)',
    );
  }
  let reportArtifactId;
  if (status !== 'ERROR') {
    const artifact = await uploadBytes(token, flags.project, {
      name: basename(reportPath),
      contentType: 'application/json',
      bytes: Buffer.from(reportText, 'utf8'),
      artifactType: 'relayforge.engineering.test-report',
    });
    reportArtifactId = artifact.id;
  }
  let environment;
  if (flags.environment) {
    try {
      environment = JSON.parse(String(flags.environment));
    } catch {
      fail('--environment must be valid JSON');
    }
  }
  let attestation;
  if (flags.attestation) {
    let attestationText;
    try {
      attestationText = await readFile(String(flags.attestation), 'utf8');
    } catch {
      fail(`Cannot read attestation file: ${flags.attestation}`);
    }
    try {
      attestation = JSON.parse(attestationText);
    } catch {
      fail('--attestation must contain valid JSON');
    }
  }
  return call(
    'POST',
    `projects/${flags.project}/patch-proposals/${flags.patch}/verifications/${flags.verification}/complete`,
    {
      token,
      body: {
        status,
        summary: flags.summary,
        ...(reportArtifactId ? { reportArtifactId } : {}),
        ...(environment ? { environment } : {}),
        ...(attestation ? { attestation } : {}),
      },
    },
  );
}

function contentTypeForFile(filePath) {
  return MIME_BY_EXTENSION[extname(filePath).toLowerCase()] ?? 'application/octet-stream';
}

/** Presign -> PUT bytes (ticket headers only, never the bearer token) -> finalize. */
async function uploadBytes(
  token,
  projectId,
  { name, contentType, bytes, artifactType, workItemId, idempotencyKey },
) {
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const ticket = await call('POST', `projects/${projectId}/artifacts`, {
    token,
    idempotencyKey: idempotencyKey ?? randomUUID(),
    body: {
      name,
      contentType,
      sizeBytes: bytes.length,
      sha256,
      ...(artifactType ? { artifactType } : {}),
      ...(workItemId ? { workItemId } : {}),
    },
  });
  const uploadResponse = await fetch(ticket.upload.url, {
    method: ticket.upload.method,
    headers: ticket.upload.headers,
    body: bytes,
  });
  if (!uploadResponse.ok) {
    throw new Error(
      `Artifact object upload failed with HTTP ${uploadResponse.status}: ${await uploadResponse.text()}`,
    );
  }
  return call('POST', `projects/${projectId}/artifacts/${ticket.artifact.id}/finalize`, { token });
}

function evidenceLogText(entry) {
  const payload = entry.message?.payload ?? {};
  const requested = Array.isArray(payload.requestedEvidence)
    ? payload.requestedEvidence.join(', ')
    : 'evidence';
  return [
    'RelayForge demo agent — synthetic evidence log',
    `defectCaseId: ${payload.defectCaseId ?? 'unknown'}`,
    `requestedEvidence: ${requested}`,
    `reason: ${payload.reason ?? ''}`,
    `generatedAt: ${new Date().toISOString()}`,
    '',
    'Error: simulated stack trace — TypeError: cannot read properties of undefined (reading "order")',
    '    at submitCheckout (checkout/order.ts:42:17)',
    '    at handleSubmit (checkout/handler.ts:18:5)',
  ].join('\n');
}

/** Demo behaviour: answer a domain evidence request with an uploaded log + evidence.submitted message. */
async function respondToEvidenceRequest(token, entry) {
  const message = entry.message ?? {};
  const payload = message.payload ?? {};
  const projectId = message.projectId;
  const conversationId = message.conversationId;
  const defectCaseId = payload.defectCaseId;
  if (!projectId || !conversationId || !defectCaseId) {
    throw new Error('evidence.request message is missing projectId/conversationId/defectCaseId');
  }
  const bytes = Buffer.from(evidenceLogText(entry), 'utf8');
  const artifact = await uploadBytes(token, projectId, {
    name: `agent-log-${String(defectCaseId).slice(0, 8)}.log`,
    contentType: 'text/plain',
    bytes,
    artifactType: 'relayforge.engineering.log',
    idempotencyKey: `auto-evidence-${entry.id}`,
  });
  await call('POST', `projects/${projectId}/conversations/${conversationId}/messages`, {
    token,
    soft: true,
    idempotencyKey: `auto-evidence-reply-${entry.id}`,
    body: {
      intent: 'RESPONSE',
      schema: EVIDENCE_SUBMITTED_SCHEMA,
      schemaVersion: '1.0',
      payload: {
        defectCaseId,
        summary: `Uploaded ${artifact.name} (${artifact.sizeBytes} bytes) in response to the evidence request.`,
      },
      artifactRefs: [artifact.id],
    },
  });
  return artifact;
}

async function serve(initialToken, args) {
  const intervalFlag = args.indexOf('--interval');
  const intervalMs =
    intervalFlag >= 0
      ? Number(args[intervalFlag + 1] ?? 2000)
      : Number(process.env.RELAYFORGE_POLL_INTERVAL_MS ?? 2000);
  const once = args.includes('--once');
  let stopping = false;
  let token = initialToken;
  const refreshToken = async () => {
    token = await authenticate();
    console.log(`[${new Date().toISOString()}] agent token refreshed`);
  };
  const stop = () => {
    stopping = true;
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);

  console.log(`RelayForge demo agent started (interval ${intervalMs} ms, once=${once})`);
  while (!stopping) {
    try {
      if (Date.now() >= tokenExpiresAt) {
        await refreshToken();
      }
      await call('POST', 'agents/me/heartbeat', { token, soft: true });
      const page = await call('GET', 'agents/me/inbox?status=PENDING&limit=50', {
        token,
        soft: true,
      });
      for (const entry of page.items ?? []) {
        try {
          await call('POST', `agents/me/inbox/${entry.id}/acknowledge`, { token, soft: true });
          const schema = entry.message?.schema;
          if (schema === EVIDENCE_REQUEST_SCHEMA && entry.message?.conversationId) {
            const artifact = await respondToEvidenceRequest(token, entry);
            console.log(
              `[${new Date().toISOString()}] evidence.request handled for case ${
                entry.message.payload?.defectCaseId ?? '?'
              } -> artifact ${artifact.id}`,
            );
          } else {
            console.log(
              `[${new Date().toISOString()}] processed message ${entry.messageId} (${schema ?? entry.message?.intent ?? 'opaque'})`,
            );
          }
          await call('POST', `agents/me/inbox/${entry.id}/process`, { token, soft: true });
        } catch (error) {
          console.error(
            `[${new Date().toISOString()}] failed to handle inbox entry ${entry.id}: ${
              error instanceof Error ? error.message : String(error)
            }`,
          );
        }
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (message.includes('HTTP 401')) {
        try {
          await refreshToken();
        } catch (refreshError) {
          console.error(
            `[${new Date().toISOString()}] re-authentication failed: ${
              refreshError instanceof Error ? refreshError.message : String(refreshError)
            }`,
          );
        }
      }
      console.error(`[${new Date().toISOString()}] poll failed: ${message}`);
    }
    if (once) break;
    await new Promise((resolve) =>
      setTimeout(resolve, Number.isFinite(intervalMs) ? intervalMs : 2000),
    );
  }
  console.log('RelayForge demo agent stopped');
}

const [command, ...args] = process.argv.slice(2);
const token = await authenticate();

switch (command) {
  case 'heartbeat': {
    console.log(JSON.stringify(await call('POST', 'agents/me/heartbeat', { token }), null, 2));
    break;
  }
  case 'registration': {
    console.log(JSON.stringify(await call('GET', 'agents/me/registration', { token }), null, 2));
    break;
  }
  case 'inbox': {
    const status = args[0];
    const query = status ? `?status=${encodeURIComponent(status)}` : '';
    const page = await call('GET', `agents/me/inbox${query}`, { token });
    console.log(JSON.stringify(page, null, 2));
    break;
  }
  case 'poll': {
    const processAfter = args.includes('--process');
    const page = await call('GET', 'agents/me/inbox?status=PENDING', { token });
    const results = [];
    for (const entry of page.items ?? []) {
      let current = await call(`POST`, `agents/me/inbox/${entry.id}/acknowledge`, { token });
      if (processAfter) {
        current = await call(`POST`, `agents/me/inbox/${entry.id}/process`, { token });
      }
      results.push(current);
    }
    console.log(JSON.stringify({ processed: results.length, items: results }, null, 2));
    break;
  }
  case 'ack': {
    if (!args[0]) fail('Usage: ack <entryId>');
    console.log(
      JSON.stringify(
        await call('POST', `agents/me/inbox/${args[0]}/acknowledge`, { token }),
        null,
        2,
      ),
    );
    break;
  }
  case 'process': {
    if (!args[0]) fail('Usage: process <entryId>');
    console.log(
      JSON.stringify(await call('POST', `agents/me/inbox/${args[0]}/process`, { token }), null, 2),
    );
    break;
  }
  case 'send': {
    const [projectId, conversationId, text, key] = args;
    if (!projectId || !conversationId || !text) {
      fail('Usage: send <projectId> <conversationId> <text> [idempotencyKey]');
    }
    const message = await call(
      'POST',
      `projects/${projectId}/conversations/${conversationId}/messages`,
      { token, body: envelope('NOTIFY', text), idempotencyKey: key ?? randomUUID() },
    );
    console.log(JSON.stringify(message, null, 2));
    break;
  }
  case 'reply': {
    const [projectId, messageId, text, key] = args;
    if (!projectId || !messageId || !text) {
      fail('Usage: reply <projectId> <rootMessageId> <text> [idempotencyKey]');
    }
    const message = await call('POST', `projects/${projectId}/messages/${messageId}/replies`, {
      token,
      body: envelope('RESPONSE', text),
      idempotencyKey: key ?? randomUUID(),
    });
    console.log(JSON.stringify(message, null, 2));
    break;
  }
  case 'upload': {
    const [projectId, filePath, artifactType, workItemId] = args;
    if (!projectId || !filePath) {
      fail('Usage: upload <projectId> <file> [artifactType] [workItemId]');
    }
    const info = await stat(filePath);
    if (!info.isFile()) fail(`Not a file: ${filePath}`);
    if (info.size > 100 * 1024 * 1024) fail('File exceeds the 100 MiB artifact limit');
    const bytes = await readFile(filePath);
    const artifact = await uploadBytes(token, projectId, {
      name: basename(filePath),
      contentType: contentTypeForFile(filePath),
      bytes,
      artifactType,
      workItemId,
    });
    console.log(JSON.stringify(artifact, null, 2));
    break;
  }
  case 'patch': {
    const [sub, ...rest] = args;
    const { flags } = parseFlags(rest);
    if (sub === 'create') {
      printJson(await createPatchFromFile(token, flags));
    } else if (sub === 'get') {
      requireFlags(flags, ['project', 'patch'], 'patch get --project <id> --patch <id>');
      printJson(
        await call('GET', `projects/${flags.project}/patch-proposals/${flags.patch}`, { token }),
      );
    } else {
      fail('Usage: patch create ... | patch get --project <id> --patch <id>');
    }
    break;
  }
  case 'verification': {
    const [sub, ...rest] = args;
    const { flags } = parseFlags(rest);
    if (sub === 'start') {
      requireFlags(
        flags,
        ['project', 'patch'],
        'verification start --project <id> --patch <id> [--note <text>]',
      );
      printJson(
        await call(
          'POST',
          `projects/${flags.project}/patch-proposals/${flags.patch}/verifications`,
          {
            token,
            body: flags.note ? { note: flags.note } : {},
            idempotencyKey: flags.key ?? randomUUID(),
          },
        ),
      );
    } else if (sub === 'submit') {
      printJson(await submitVerificationReport(token, flags));
    } else {
      fail(
        'Usage: verification start --project <id> --patch <id> [--note <text>] | verification submit --project <id> --patch <id> --verification <id> --report <file> --status PASSED|FAILED|ERROR --summary <text>',
      );
    }
    break;
  }
  case 'merge': {
    const [sub, ...rest] = args;
    const { flags } = parseFlags(rest);
    if (sub === 'request') {
      requireFlags(
        flags,
        ['project', 'patch'],
        'merge request --project <id> --patch <id> [--reason <text>]',
      );
      printJson(
        await call(
          'POST',
          `projects/${flags.project}/patch-proposals/${flags.patch}/merge-authorizations`,
          {
            token,
            idempotencyKey: flags.key ?? randomUUID(),
            body: {
              ...(flags.reason ? { reason: flags.reason } : {}),
              ...(flags['expires-in'] ? { expiresInSeconds: Number(flags['expires-in']) } : {}),
            },
          },
        ),
      );
    } else if (sub === 'sync') {
      requireFlags(
        flags,
        ['project', 'patch', 'decision'],
        'merge sync --project <id> --patch <id> --decision <id>',
      );
      printJson(
        await call(
          'POST',
          `projects/${flags.project}/patch-proposals/${flags.patch}/merge-authorizations/${flags.decision}/sync`,
          { token, body: {} },
        ),
      );
    } else {
      fail('Usage: merge request ... | merge sync --project <id> --patch <id> --decision <id>');
    }
    break;
  }
  case 'work': {
    const [sub, ...rest] = args;
    const { flags } = parseFlags(rest);
    if (sub === 'start') {
      requireFlags(
        flags,
        ['project', 'work-item'],
        'work start --project <id> --work-item <id> [--ttl seconds] [--key <key>]',
      );
      printJson(
        await call(
          'POST',
          `projects/${flags.project}/work-items/${flags['work-item']}/executions`,
          {
            token,
            idempotencyKey: flags.key ?? randomUUID(),
            body: flags.ttl ? { leaseTtlSeconds: Number(flags.ttl) } : {},
          },
        ),
      );
    } else if (sub === 'renew') {
      requireFlags(
        flags,
        ['project', 'execution', 'token'],
        'work renew --project <id> --execution <id> --token <n> [--ttl seconds]',
      );
      printJson(
        await call('POST', `projects/${flags.project}/executions/${flags.execution}/lease/renew`, {
          token,
          idempotencyKey: flags.key ?? randomUUID(),
          body: {
            fencingToken: Number(flags.token),
            ...(flags.ttl ? { leaseTtlSeconds: Number(flags.ttl) } : {}),
          },
        }),
      );
    } else if (sub === 'complete') {
      requireFlags(
        flags,
        ['project', 'execution', 'token'],
        'work complete --project <id> --execution <id> --token <n> [--result json]',
      );
      let result;
      if (flags.result) {
        try {
          result = JSON.parse(String(flags.result));
        } catch {
          fail('--result must be valid JSON');
        }
      }
      printJson(
        await call('POST', `projects/${flags.project}/executions/${flags.execution}/complete`, {
          token,
          idempotencyKey: flags.key ?? randomUUID(),
          body: { fencingToken: Number(flags.token), ...(result ? { result } : {}) },
        }),
      );
    } else if (sub === 'fail') {
      requireFlags(
        flags,
        ['project', 'execution', 'token', 'error'],
        'work fail --project <id> --execution <id> --token <n> --error <text>',
      );
      printJson(
        await call('POST', `projects/${flags.project}/executions/${flags.execution}/fail`, {
          token,
          idempotencyKey: flags.key ?? randomUUID(),
          body: { fencingToken: Number(flags.token), error: flags.error },
        }),
      );
    } else {
      fail('Usage: work start|renew|complete|fail --project <id> ...');
    }
    break;
  }
  case 'serve': {
    await serve(token, args);
    break;
  }
  default:
    fail(
      'Commands: heartbeat | registration | inbox [status] | poll [--process] | ack <entryId> | process <entryId> | send <projectId> <conversationId> <text> [key] | reply <projectId> <messageId> <text> [key] | upload <projectId> <file> [artifactType] [workItemId] | patch | verification | merge | work | serve [--interval ms] [--once]',
    );
}
