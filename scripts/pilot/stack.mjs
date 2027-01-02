#!/usr/bin/env node
/**
 * Local pilot stack supervisor (Pilot-D).
 *
 *   node scripts/pilot/stack.mjs up       start containers + stubs + API + worker
 *   node scripts/pilot/stack.mjs status   show process / endpoint status
 *   node scripts/pilot/stack.mjs restart  restart API or worker: `restart worker`
 *   node scripts/pilot/stack.mjs down     stop host processes and remove containers
 *
 * Containers: PostgreSQL, s3mock (S3-compatible with versioning), OTel
 * Collector, Prometheus (13 production alert rules), nginx (production TLS
 * config, self-signed cert). Host processes use the production build
 * (`dist/main.js`, `dist/worker.js`) and talk to each other over localhost.
 */
import { spawn, spawnSync } from 'node:child_process';
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import {
  API_DIRECT_URL,
  BASE_URL,
  DATABASE_URL,
  GITHUB_STUB_URL,
  LOG_DIR,
  PORTS,
  PROMETHEUS_URL,
  ROOT,
  S3_ENDPOINT,
  STATE_DIR,
  appEnv,
  ensureStateDir,
} from './lib/config.mjs';
import { listAgentStatus, stopAgent } from './lib/agents.mjs';

const PROCESS_FILE = join(STATE_DIR, 'processes.json');

function log(message) {
  console.log(`[pilot-stack] ${message}`);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function loadProcesses() {
  try {
    return JSON.parse(readFileSync(PROCESS_FILE, 'utf8'));
  } catch {
    return {};
  }
}

function saveProcesses(processes) {
  ensureStateDir();
  writeFileSync(PROCESS_FILE, `${JSON.stringify(processes, null, 2)}\n`);
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: ROOT,
    encoding: 'utf8',
    ...options,
  });
  if (result.status !== 0) {
    throw new Error(
      `${command} ${args.join(' ')} failed (status ${result.status}): ${(
        result.stderr ||
        result.stdout ||
        ''
      )
        .trim()
        .slice(0, 2000)}`,
    );
  }
  return result.stdout;
}

function docker(args, options = {}) {
  const result = spawnSync('docker', args, { cwd: ROOT, encoding: 'utf8', ...options });
  if (result.status !== 0) {
    throw new Error(
      `docker ${args.join(' ')} failed: ${(result.stderr || result.stdout || '').trim().slice(0, 1500)}`,
    );
  }
  return result.stdout.trim();
}

async function waitFor(label, check, { attempts = 120, delayMs = 500 } = {}) {
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      if (await check()) {
        log(`${label} ready`);
        return;
      }
    } catch {
      // keep waiting
    }
    if (attempt === attempts) throw new Error(`${label} not ready after ${attempts} attempts`);
    await sleep(delayMs);
  }
}

async function httpOk(url) {
  const response = await fetch(url);
  return response.ok;
}

async function curlTls(url) {
  const result = spawnSync(
    'curl',
    [
      '-sS',
      '--no-alpn',
      '--max-time',
      '3',
      '--cacert',
      join(ROOT, 'deploy/certs/fullchain.pem'),
      url,
    ],
    { cwd: ROOT, encoding: 'utf8' },
  );
  return result.status === 0;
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

/**
 * Creates the pilot artifact bucket and enables versioning through the same
 * S3 API surface the production adapter uses. s3mock ignores
 * `initialBuckets` on some versions, so create it explicitly.
 */
async function ensureBucket() {
  const { createRequire } = await import('node:module');
  const requireBackend = createRequire(
    join(ROOT, 'applications/relayforge-engineering/backend/package.json'),
  );
  const s3 = requireBackend('@aws-sdk/client-s3');
  const client = new s3.S3Client({
    region: 'us-east-1',
    endpoint: S3_ENDPOINT,
    forcePathStyle: true,
    credentials: {
      accessKeyId: 'pilot-s3-access-key',
      secretAccessKey: 'pilot-s3-secret-key-0123456789',
    },
  });
  try {
    await client.send(new s3.CreateBucketCommand({ Bucket: 'relayforge-artifacts' }));
  } catch (error) {
    const name = error && typeof error === 'object' ? error.name : '';
    if (name !== 'BucketAlreadyOwnedByYou' && name !== 'BucketAlreadyExists') throw error;
  }
  await client.send(
    new s3.PutBucketVersioningCommand({
      Bucket: 'relayforge-artifacts',
      VersioningConfiguration: { Status: 'Enabled' },
    }),
  );
  log('S3 bucket relayforge-artifacts ready (versioning Enabled)');
}

function writeNginxConfig() {
  const source = readFileSync(join(ROOT, 'deploy/nginx/relayforge.conf'), 'utf8');
  const adapted = source
    .replace(/listen 80 default_server;/g, 'listen 5080 default_server;')
    .replace(/listen \[::\]:80 default_server;/g, 'listen [::]:5080 default_server;')
    .replace(/listen 443 ssl;/g, `listen ${PORTS.https} ssl;`)
    .replace(/listen \[::\]:443 ssl;/g, `listen [::]:${PORTS.https} ssl;`)
    .replace(/proxy_pass http:\/\/api:3000;/g, `proxy_pass http://127.0.0.1:${PORTS.api};`)
    .replace(/http2 on;/g, '# http2 on;  # sandbox egress proxy hijacks h2 ALPN (P1-5 drill)');
  const path = join(STATE_DIR, 'nginx.conf');
  writeFileSync(path, adapted);
  return path;
}

function writePrometheusConfig() {
  const config = `# Generated for the local pilot; scrapes the production OTel Collector
# Prometheus exporter and loads the repository's 13 production alert rules.
global:
  scrape_interval: 5s
  evaluation_interval: 5s

rule_files:
  - /etc/prometheus/prometheus-alerts.yml

scrape_configs:
  - job_name: relayforge-collector
    static_configs:
      - targets: ['127.0.0.1:8889']
`;
  const path = join(STATE_DIR, 'prometheus.yml');
  writeFileSync(path, config);
  return path;
}

function startProcess(name, script, env) {
  const existing = loadProcesses();
  const out = openSync(join(LOG_DIR, `${name}.log`), 'a');
  const child = spawn(process.execPath, [script], {
    cwd: ROOT,
    env,
    detached: true,
    stdio: ['ignore', out, out],
  });
  child.unref();
  closeSync(out);
  existing[name] = child.pid;
  saveProcesses(existing);
  log(`started ${name} (pid ${child.pid}) -> .demo/pilot/logs/${name}.log`);
  return child.pid;
}

function stopProcess(name) {
  const processes = loadProcesses();
  const pid = processes[name];
  if (!pid) return;
  try {
    process.kill(-pid, 'SIGTERM');
  } catch {
    try {
      process.kill(pid, 'SIGTERM');
    } catch {
      // already gone
    }
  }
  delete processes[name];
  saveProcesses(processes);
}

function spawnHostProcesses() {
  const env = appEnv();
  startProcess('stubs', join(ROOT, 'scripts/pilot/stubs.mjs'), {
    ...process.env,
    PILOT_GITHUB_STUB_PORT: String(PORTS.githubStub),
    PILOT_OTLP_SINK_PORT: String(PORTS.otlpSink),
    GITHUB_TOKEN: env.GITHUB_TOKEN,
    GITHUB_WEBHOOK_SECRET: env.GITHUB_WEBHOOK_SECRET,
    PILOT_WEBHOOK_URL: `${BASE_URL}/integrations/github/webhook`,
    NODE_TLS_REJECT_UNAUTHORIZED: '0',
  });
  startProcess('api', join(ROOT, 'applications/relayforge-engineering/backend/dist/main.js'), {
    ...process.env,
    ...env,
    OTEL_SERVICE_NAME: 'relayforge-pilot-api',
  });
  startProcess('worker', join(ROOT, 'applications/relayforge-engineering/backend/dist/worker.js'), {
    ...process.env,
    ...env,
    OTEL_SERVICE_NAME: 'relayforge-pilot-worker',
  });
}

async function up() {
  ensureStateDir();
  mkdirSync(LOG_DIR, { recursive: true });
  if (existsSync(join(STATE_DIR, 'runner/runner-public.json')) === false) {
    log('generating trusted-runner key pair');
    run(process.execPath, [
      'scripts/trusted-runner.mjs',
      'keygen',
      '--out',
      '.demo/pilot/runner',
      '--issuer',
      'pilot-runner',
    ]);
  }

  log('starting containers (postgres, s3mock, otel-collector, prometheus, nginx)');
  for (const name of ['pilot-postgres', 'pilot-s3', 'pilot-otel', 'pilot-prom', 'pilot-nginx']) {
    spawnSync('docker', ['rm', '-f', name], { stdio: 'ignore' });
  }
  docker([
    'run',
    '-d',
    '--name',
    'pilot-postgres',
    '-e',
    'POSTGRES_USER=relayforge',
    '-e',
    'POSTGRES_PASSWORD=relayforge',
    '-e',
    'POSTGRES_DB=relayforge_pilot',
    '-p',
    `127.0.0.1:${PORTS.postgres}:5432`,
    'postgres:16-alpine',
  ]);
  docker([
    'run',
    '-d',
    '--name',
    'pilot-s3',
    '-e',
    'initialBuckets=relayforge-artifacts',
    '-p',
    `127.0.0.1:${PORTS.s3}:9090`,
    'adobe/s3mock:latest',
  ]);
  await waitFor(
    'PostgreSQL',
    () =>
      spawnSync('docker', [
        'exec',
        'pilot-postgres',
        'pg_isready',
        '-U',
        'relayforge',
        '-d',
        'relayforge_pilot',
      ]).status === 0,
    { attempts: 60 },
  );
  await waitFor('s3mock', () => httpOk(S3_ENDPOINT).catch(() => false), { attempts: 60 });
  await ensureBucket();

  docker([
    'run',
    '-d',
    '--name',
    'pilot-otel',
    '--network',
    'host',
    '-e',
    'TRACE_BACKEND_ENDPOINT=http://127.0.0.1:54318',
    '-e',
    'TRACE_BACKEND_AUTH_HEADER=Bearer local-sink',
    '-v',
    `${ROOT}/deploy/observability/otel-collector.yaml:/etc/otelcol-contrib/config.yaml:ro`,
    'otel/opentelemetry-collector-contrib:0.115.1',
    '--config=/etc/otelcol-contrib/config.yaml',
  ]);
  const prometheusConfig = writePrometheusConfig();
  docker([
    'run',
    '-d',
    '--name',
    'pilot-prom',
    '--network',
    'host',
    '-v',
    `${prometheusConfig}:/etc/prometheus/prometheus.yml:ro`,
    '-v',
    `${ROOT}/deploy/observability/prometheus-alerts.yml:/etc/prometheus/prometheus-alerts.yml:ro`,
    'prom/prometheus:v2.55.1',
    '--config.file=/etc/prometheus/prometheus.yml',
    '--web.listen-address=127.0.0.1:59090',
    '--storage.tsdb.path=/prometheus',
    '--web.enable-lifecycle',
  ]);
  await waitFor('OTel Collector exporter', () => httpOk('http://127.0.0.1:8889/metrics'), {
    attempts: 80,
  });
  await waitFor('Prometheus', () => httpOk(`${PROMETHEUS_URL}/-/ready`), { attempts: 80 });

  log('applying migrations');
  run(process.execPath, ['scripts/migrate-all.mjs'], {
    env: { ...process.env, DATABASE_URL },
    stdio: 'pipe',
  });

  spawnHostProcesses();
  await waitFor('GitHub stub', () => httpOk(`${GITHUB_STUB_URL}/__admin/health`), {
    attempts: 40,
    delayMs: 200,
  });
  await waitFor('API readiness', () => httpOk(`${API_DIRECT_URL}/health/ready`), {
    attempts: 120,
  });

  const nginxConfig = writeNginxConfig();
  docker([
    'run',
    '-d',
    '--name',
    'pilot-nginx',
    '--network',
    'host',
    '-v',
    `${nginxConfig}:/etc/nginx/conf.d/default.conf:ro`,
    '-v',
    `${ROOT}/deploy/certs/fullchain.pem:/etc/nginx/certs/fullchain.pem:ro`,
    '-v',
    `${ROOT}/deploy/certs/privkey.pem:/etc/nginx/certs/privkey.pem:ro`,
    'nginx:1.27-alpine',
  ]);
  await waitFor('nginx TLS -> API', () => curlTls(`${BASE_URL}/health/live`), {
    attempts: 60,
    delayMs: 300,
  });

  const status = checkStatus();
  console.log(JSON.stringify(status, null, 2));
  log(`ready — console ${BASE_URL.replace('/api/v1', '')}, API via TLS ${BASE_URL}`);
}

function checkStatus() {
  const processes = loadProcesses();
  const result = {
    processes: {},
    containers: {},
  };
  for (const name of ['stubs', 'api', 'worker']) {
    result.processes[name] = { pid: processes[name] ?? null, alive: isAlive(processes[name]) };
  }
  for (const name of ['pilot-postgres', 'pilot-s3', 'pilot-otel', 'pilot-prom', 'pilot-nginx']) {
    const running = spawnSync('docker', ['inspect', '-f', '{{.State.Running}}', name], {
      encoding: 'utf8',
    });
    result.containers[name] = running.stdout?.trim() === 'true';
  }
  return result;
}

async function status() {
  const result = checkStatus();
  let health = null;
  try {
    const response = await fetch(`${API_DIRECT_URL}/health/dependencies`);
    health = await response.json();
  } catch {
    health = null;
  }
  console.log(JSON.stringify({ ...result, health }, null, 2));
}

async function down() {
  for (const agent of listAgentStatus()) {
    if (agent.alive) stopAgent(agent.kind);
  }
  await sleep(300);
  for (const name of ['api', 'worker', 'stubs']) {
    stopProcess(name);
  }
  await sleep(500);
  for (const name of ['pilot-nginx', 'pilot-prom', 'pilot-otel', 'pilot-s3', 'pilot-postgres']) {
    spawnSync('docker', ['rm', '-f', name], { stdio: 'ignore' });
  }
  if (existsSync(PROCESS_FILE)) rmSync(PROCESS_FILE);
  log('stopped host processes and removed containers');
}

async function restart(target) {
  if (!target) throw new Error('restart requires a process name: api | worker | stubs');
  const script =
    target === 'api'
      ? join(ROOT, 'applications/relayforge-engineering/backend/dist/main.js')
      : target === 'worker'
        ? join(ROOT, 'applications/relayforge-engineering/backend/dist/worker.js')
        : target === 'stubs'
          ? join(ROOT, 'scripts/pilot/stubs.mjs')
          : null;
  if (!script) throw new Error(`unknown process: ${target}`);
  stopProcess(target);
  await sleep(500);
  const env = appEnv();
  const extra =
    target === 'stubs'
      ? {
          PILOT_GITHUB_STUB_PORT: String(PORTS.githubStub),
          PILOT_OTLP_SINK_PORT: String(PORTS.otlpSink),
          GITHUB_TOKEN: env.GITHUB_TOKEN,
          GITHUB_WEBHOOK_SECRET: env.GITHUB_WEBHOOK_SECRET,
          PILOT_WEBHOOK_URL: `${BASE_URL}/integrations/github/webhook`,
          NODE_TLS_REJECT_UNAUTHORIZED: '0',
        }
      : {
          ...env,
          OTEL_SERVICE_NAME: target === 'api' ? 'relayforge-pilot-api' : 'relayforge-pilot-worker',
        };
  startProcess(target, script, { ...process.env, ...extra });
  if (target === 'api') {
    await waitFor('API readiness', () => httpOk(`${API_DIRECT_URL}/health/ready`), {
      attempts: 80,
    });
  }
  if (target === 'stubs') {
    await waitFor('GitHub stub', () => httpOk(`${GITHUB_STUB_URL}/__admin/health`), {
      attempts: 40,
      delayMs: 200,
    });
  }
  log(`${target} restarted`);
}

const [command, ...rest] = process.argv.slice(2);
const commands = { up, down, status, restart };
if (!commands[command] || (command === 'restart' && !rest[0])) {
  console.error('usage: node scripts/pilot/stack.mjs up|down|status|restart <api|worker|stubs>');
  process.exit(2);
}
commands[command](...rest).catch((error) => {
  console.error(`[pilot-stack] ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
