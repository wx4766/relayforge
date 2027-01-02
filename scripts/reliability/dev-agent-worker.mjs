#!/usr/bin/env node
/**
 * Minimal development Agent process used by the approval-wait crash recovery
 * drill. Runs as a real child process so the parent can SIGKILL it mid-wait.
 *
 * `start` mode: authenticate, heartbeat, acquire an execution lease, request a
 * human approval gate, then print a CHECKPOINT line and idle while waiting.
 * `recover` mode: authenticate with a fresh session and READ the durable state
 * only — it never re-creates a decision, workflow or patch.
 */
const args = process.argv.slice(2);
function flag(name) {
  const index = args.indexOf(`--${name}`);
  return index >= 0 ? args[index + 1] : undefined;
}

const apiUrl = flag('api-url').replace(/\/+$/, '');
const mode = flag('mode');
const projectId = flag('project-id');
const workItemId = flag('work-item-id');
const credentialId = flag('credential-id');
const secret = flag('secret');

async function request(method, path, body, token) {
  const headers = { accept: 'application/json' };
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (token) headers.authorization = `Bearer ${token}`;
  const response = await fetch(`${apiUrl}/${path.replace(/^\/+/, '')}`, {
    method,
    headers,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await response.text();
  let parsed = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = text;
  }
  if (!response.ok) {
    throw new Error(
      `${method} ${path} -> ${response.status} ${JSON.stringify(parsed)?.slice(0, 300)}`,
    );
  }
  return parsed;
}

async function main() {
  const auth = await request('POST', '/agent/auth', { credentialId, secret });
  const token = auth.accessToken;
  if (!token) throw new Error('agent auth returned no accessToken');
  await request('POST', '/agents/me/heartbeat', undefined, token);

  if (mode === 'start') {
    const execution = await request(
      'POST',
      `/projects/${projectId}/work-items/${workItemId}/executions`,
      { leaseTtlSeconds: 300 },
      token,
    );
    const workflow = await request(
      'POST',
      `/projects/${projectId}/workflow-instances`,
      {
        definitionKey: 'ack.workflow.approval-gate',
        workItemId,
        title: 'Approve dev agent patch',
        context: { stage: 'awaiting-human-approval' },
        expiresInSeconds: 3600,
      },
      token,
    );
    process.stdout.write(
      `CHECKPOINT ${JSON.stringify({
        pid: process.pid,
        executionId: execution.id,
        fencingToken: execution.lease.fencingToken,
        workflowId: workflow.id,
        decisionId: workflow.waitingDecisionId,
      })}\n`,
    );
    // Idle as a live Agent process waiting for the human decision.
    setInterval(() => undefined, 1000);
    return;
  }

  if (mode === 'recover') {
    const registration = await request('GET', '/agents/me/registration', undefined, token);
    process.stdout.write(
      `RECOVERED ${JSON.stringify({
        pid: process.pid,
        principalId: registration.principalId,
        status: registration.status,
        online: registration.presence.online,
      })}\n`,
    );
    return;
  }

  throw new Error(`Unknown mode: ${mode}`);
}

main().catch((error) => {
  process.stderr.write(`${error instanceof Error ? error.stack : String(error)}\n`);
  process.exitCode = 1;
});
