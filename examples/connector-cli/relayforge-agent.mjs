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
 *   node examples/connector-cli/relayforge-agent.mjs serve [--interval <ms>] [--once]
 */
import { createHash, randomUUID } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { basename, extname } from 'node:path';

const baseUrl = (process.env.RELAYFORGE_BASE_URL ?? 'http://localhost:3000/api/v1').replace(
  /\/+$/,
  '',
);
const credentialId = process.env.RELAYFORGE_CREDENTIAL_ID;
const secret = process.env.RELAYFORGE_AGENT_SECRET;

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

async function call(method, path, { body, token, idempotencyKey, soft } = {}) {
  const headers = { accept: 'application/json' };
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
    const message = `${method} ${path} failed with HTTP ${response.status}: ${
      typeof payload === 'string' ? payload : JSON.stringify(payload)
    }`;
    if (soft) throw new Error(message);
    fail(message);
  }
  return payload;
}

async function authenticate() {
  const payload = await call('POST', 'agent/auth', {
    body: { credentialId, secret },
  });
  return payload.accessToken;
}

function envelope(intent, text) {
  return { intent, payload: { text } };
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

async function serve(token, args) {
  const intervalFlag = args.indexOf('--interval');
  const intervalMs =
    intervalFlag >= 0
      ? Number(args[intervalFlag + 1] ?? 2000)
      : Number(process.env.RELAYFORGE_POLL_INTERVAL_MS ?? 2000);
  const once = args.includes('--once');
  let stopping = false;
  const stop = () => {
    stopping = true;
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);

  console.log(`RelayForge demo agent started (interval ${intervalMs} ms, once=${once})`);
  while (!stopping) {
    try {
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
      console.error(
        `[${new Date().toISOString()}] poll failed: ${error instanceof Error ? error.message : String(error)}`,
      );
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
  case 'serve': {
    await serve(token, args);
    break;
  }
  default:
    fail(
      'Commands: heartbeat | registration | inbox [status] | poll [--process] | ack <entryId> | process <entryId> | send <projectId> <conversationId> <text> [key] | reply <projectId> <messageId> <text> [key] | upload <projectId> <file> [artifactType] [workItemId] | serve [--interval ms] [--once]',
    );
}
