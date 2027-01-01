/**
 * Process manager for the three heterogeneous pilot Agents.
 *
 * Agents are outbound-only: they never listen on a port and only poll the
 * RelayForge HTTPS API. Logs are appended under `.demo/pilot/logs/`.
 */
import { spawn } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, openSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { LOG_DIR, ROOT, STATE_DIR, readJson } from './config.mjs';

const AGENTS_PATH = join(STATE_DIR, 'agents.json');
const CA_FILE = join(ROOT, 'deploy/certs/fullchain.pem');

export const AGENT_SPECS = {
  test: {
    name: 'pilot-test-agent',
    script: join(ROOT, 'scripts/pilot/agents/test_agent.py'),
    command: process.env.PILOT_PYTHON ?? 'python3',
  },
  dev: {
    name: 'pilot-dev-agent',
    script: join(ROOT, 'scripts/pilot/agents/dev_agent.mjs'),
    command: process.execPath,
  },
  verify: {
    name: 'pilot-verify-agent',
    script: join(ROOT, 'scripts/pilot/agents/verify_agent.mjs'),
    command: process.execPath,
  },
};

export function loadAgentPids() {
  return readJson(AGENTS_PATH, {}) ?? {};
}

function saveAgentPids(pids) {
  mkdirSync(STATE_DIR, { recursive: true });
  writeFileSync(AGENTS_PATH, `${JSON.stringify(pids, null, 2)}\n`);
}

function isAlive(pid) {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export function agentStatus(kind) {
  const pids = loadAgentPids();
  const pid = pids[kind]?.pid;
  return { kind, pid: pid ?? null, alive: isAlive(pid), startedAt: pids[kind]?.startedAt ?? null };
}

export function listAgentStatus() {
  return Object.keys(AGENT_SPECS).map((kind) => agentStatus(kind));
}

export function startAgent(kind, workspace) {
  const spec = AGENT_SPECS[kind];
  if (!spec) throw new Error(`unknown agent kind: ${kind}`);
  const existing = agentStatus(kind);
  if (existing.alive) return existing;
  const agent = workspace.agents[kind];
  if (!agent?.credentialId || !agent?.secret) {
    throw new Error(`agent ${kind} has no credential in workspace.json; run setup first`);
  }
  mkdirSync(LOG_DIR, { recursive: true });
  const logPath = join(LOG_DIR, `agent-${kind}.log`);
  const logFd = openSync(logPath, 'a');
  const env = {
    ...process.env,
    PILOT_BASE_URL: process.env.PILOT_BASE_URL ?? 'https://127.0.0.1:5443/api/v1',
    PILOT_CA_FILE: CA_FILE,
    PILOT_CREDENTIAL_ID: agent.credentialId,
    PILOT_AGENT_SECRET: agent.secret,
    PILOT_PROJECT_ID: workspace.project.id,
    PILOT_AGENT_PRINCIPAL_ID: agent.principalId,
    PILOT_POLL_INTERVAL_MS: process.env.PILOT_POLL_INTERVAL_MS ?? '250',
    NODE_EXTRA_CA_CERTS: CA_FILE,
  };
  const child = spawn(spec.command, [spec.script], {
    cwd: ROOT,
    env,
    detached: true,
    stdio: ['ignore', logFd, logFd],
  });
  child.unref();
  closeSync(logFd);
  const pids = loadAgentPids();
  pids[kind] = { pid: child.pid, startedAt: new Date().toISOString() };
  saveAgentPids(pids);
  return agentStatus(kind);
}

export function stopAgent(kind, signal = 'SIGTERM') {
  const pids = loadAgentPids();
  const pid = pids[kind]?.pid;
  if (!pid) return { kind, stopped: false };
  if (isAlive(pid)) {
    try {
      process.kill(pid, signal);
    } catch {
      // already gone
    }
  }
  delete pids[kind];
  saveAgentPids(pids);
  return { kind, stopped: true, pid };
}

export function agentsDirExists() {
  return existsSync(AGENTS_PATH);
}
