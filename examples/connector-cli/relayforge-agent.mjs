#!/usr/bin/env node
/**
 * RelayForge reference Agent Connector CLI (M3-03).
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
 */
import { randomUUID } from 'node:crypto';

const baseUrl = (process.env.RELAYFORGE_BASE_URL ?? 'http://localhost:3000/api/v1').replace(
  /\/+$/,
  '',
);
const credentialId = process.env.RELAYFORGE_CREDENTIAL_ID;
const secret = process.env.RELAYFORGE_AGENT_SECRET;

function fail(message) {
  console.error(message);
  process.exit(1);
}

if (!credentialId || !secret) {
  fail(
    'Missing RELAYFORGE_CREDENTIAL_ID or RELAYFORGE_AGENT_SECRET. See examples/connector-cli/README.md.',
  );
}

async function call(method, path, { body, token, idempotencyKey } = {}) {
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
    fail(
      `${method} ${path} failed with HTTP ${response.status}: ${
        typeof payload === 'string' ? payload : JSON.stringify(payload)
      }`,
    );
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
  default:
    fail(
      'Commands: heartbeat | registration | inbox [status] | poll [--process] | ack <entryId> | process <entryId> | send <projectId> <conversationId> <text> [key] | reply <projectId> <messageId> <text> [key]',
    );
}
