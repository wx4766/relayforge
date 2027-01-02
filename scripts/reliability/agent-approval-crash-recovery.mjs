#!/usr/bin/env node
/**
 * RelayForge P0-03 real-process crash recovery drill.
 *
 * For each approval outcome (APPROVED / REJECTED / EXPIRED):
 *   1. A real development Agent process starts an execution lease and requests
 *      a human approval gate (WorkflowInstance + Decision), then idles.
 *   2. The parent SIGKILLs the Agent process while the decision is PENDING.
 *   3. Durable state is verified: Decision PENDING, Workflow WAITING_DECISION,
 *      Lease RELEASED, Execution WAITING; an expired lease cannot be renewed.
 *   4. A fresh Agent process restarts with a new session and reads state only.
 *   5. A human resolves the decision (approve / reject / worker expiry);
 *      no duplicate Decision or Workflow is created and approval is never
 *      bypassed.
 *
 * Usage:
 *   node scripts/reliability/agent-approval-crash-recovery.mjs \
 *     --database-url postgresql://relayforge:relayforge@127.0.0.1:55432/relayforge_drill \
 *     --out-dir .demo/reliability
 */
import { spawn, spawnSync } from 'node:child_process';
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const backendRoot = join(root, 'applications/relayforge-engineering/backend');
const apiEntry = join(backendRoot, 'dist/main.js');
const workerEntry = join(backendRoot, 'dist/worker.js');
const bootstrapEntry = join(backendRoot, 'dist/cli/bootstrap.js');
const agentScript = join(root, 'scripts/reliability/dev-agent-worker.mjs');

function parseFlags(argv) {
  const flags = {};
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (!arg.startsWith('--')) continue;
    const key = arg.slice(2);
    const next = argv[index + 1];
    if (next === undefined || next.startsWith('--')) flags[key] = 'true';
    else {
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
  console.error('Missing --database-url');
  process.exit(2);
}
const apiPort = Number(flags['api-port'] ?? 3101);
const apiUrl = `http://127.0.0.1:${apiPort}/api/v1`;
const outDir = resolve(root, flags['out-dir'] ?? '.demo/reliability');
const stamp = new Date()
  .toISOString()
  .replace(/[-:TZ.]/g, '')
  .slice(0, 14);
const runId = `agent-crash-${stamp}`;
const logDir = join(outDir, 'logs', runId);
mkdirSync(logDir, { recursive: true });

const adminEmail = flags.email ?? process.env.DRILL_ADMIN_EMAIL ?? 'drill-admin@relayforge.local';
const adminPassword = flags.password ?? process.env.DRILL_ADMIN_PASSWORD ?? 'RelayForge-drill-2026';
const jwtSecret = process.env.AUTH_JWT_SECRET ?? 'relayforge-drill-jwt-secret-0123456789abcdef';
const sleep = (ms) => new Promise((resolvePromise) => setTimeout(resolvePromise, ms));
const round2 = (value) => Math.round(value * 100) / 100;

function logLine(file, line) {
  appendFileSync(file, `${line}\n`, 'utf8');
}

function startProcess(label, entry, env, logFile, args = []) {
  const child = spawn(process.execPath, [entry, ...args], {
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

async function request(method, path, { body, token, expect = [200, 201, 204] } = {}) {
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
  if (!expect.includes(response.status)) {
    throw new Error(
      `${method} ${path} expected ${expect.join('/')} got ${response.status}: ${JSON.stringify(parsed)?.slice(0, 300)}`,
    );
  }
  return { status: response.status, body: parsed };
}

async function waitForHealth(timeoutMs = 60_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const ready = await request('GET', '/health/ready');
      if (ready.body?.status === 'ok') return;
    } catch {
      // retry
    }
    await sleep(250);
  }
  throw new Error('API did not become ready');
}

function waitForLine(child, prefix, timeoutMs = 20_000) {
  return new Promise((resolvePromise, reject) => {
    let buffer = '';
    const timer = setTimeout(() => reject(new Error(`Timed out waiting for ${prefix}`)), timeoutMs);
    child.stdout.on('data', (chunk) => {
      buffer += chunk.toString();
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      for (const line of lines) {
        if (line.startsWith(`${prefix} `)) {
          clearTimeout(timer);
          resolvePromise(JSON.parse(line.slice(prefix.length + 1)));
          return;
        }
      }
    });
    child.once('exit', (code, signal) => {
      clearTimeout(timer);
      reject(new Error(`Agent exited before ${prefix}: code=${code} signal=${signal}`));
    });
  });
}

function startAgent(mode, options, logFile) {
  const args = [
    agentScript,
    '--api-url',
    apiUrl,
    '--mode',
    mode,
    '--project-id',
    options.projectId,
    '--work-item-id',
    options.workItemId ?? '00000000-0000-0000-0000-000000000000',
    '--credential-id',
    options.credentialId,
    '--secret',
    options.secret,
  ];
  const child = spawn(process.execPath, args, {
    cwd: root,
    env: { ...process.env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (chunk) => logLine(logFile, `[${mode}] ${chunk.toString().trimEnd()}`));
  child.stderr.on('data', (chunk) =>
    logLine(logFile, `[${mode}:err] ${chunk.toString().trimEnd()}`),
  );
  return child;
}

async function main() {
  console.log('RelayForge agent approval-wait crash recovery drill');
  console.log(`  database=${databaseUrl.replace(/\/\/[^@]+@/, '//***@')}`);

  const pool = new pg.Client({ connectionString: databaseUrl });
  await pool.connect();
  let apiProcess = null;
  let workerProcess = null;
  const report = {
    tool: 'relayforge-agent-approval-crash-recovery',
    runId,
    generatedAt: new Date().toISOString(),
    environment: {
      node: process.version,
      apiUrl,
      logDir,
      approvalDefinition: 'ack.workflow.approval-gate',
    },
    setup: {},
    paths: [],
    ok: false,
  };

  try {
    const bootstrap = spawnSync(
      process.execPath,
      [
        bootstrapEntry,
        '--email',
        adminEmail,
        '--password',
        adminPassword,
        '--org-name',
        `Crash Drill ${runId}`,
        '--org-slug',
        `crash-drill-${runId}`,
      ],
      { cwd: backendRoot, env: { ...process.env, DATABASE_URL: databaseUrl }, encoding: 'utf8' },
    );
    report.setup.bootstrap = {
      exitCode: bootstrap.status,
      output: (bootstrap.stdout + bootstrap.stderr).trim().slice(0, 400),
    };
    const appEnv = {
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
      OTEL_ENABLED: 'false',
    };
    apiProcess = startProcess(
      'api',
      apiEntry,
      { ...appEnv, PORT: String(apiPort) },
      join(logDir, 'api.log'),
    );
    workerProcess = startProcess(
      'worker',
      workerEntry,
      { ...appEnv, WORKER_ID: `crash-drill-${runId}`, WORKER_POLL_INTERVAL_MS: '250' },
      join(logDir, 'worker.log'),
    );
    await waitForHealth();

    const login = await request('POST', '/auth/login', {
      body: { email: adminEmail, password: adminPassword },
    });
    const adminToken = login.body.accessToken;
    const orgs = await request('GET', '/organizations', { token: adminToken });
    const organizationId = orgs.body[0].id;

    for (const outcome of ['APPROVED', 'REJECTED', 'EXPIRED']) {
      const started = performance.now();
      const checks = {};
      const project = await request('POST', `/organizations/${organizationId}/projects`, {
        token: adminToken,
        body: { slug: `crash-${outcome.toLowerCase()}-${runId}`, name: `Crash ${outcome}` },
      });
      const projectId = project.body.id;
      const path = `/projects/${projectId}`;

      const createdAgent = await request('POST', `/organizations/${organizationId}/principals`, {
        token: adminToken,
        body: {
          kind: 'AGENT',
          displayName: `Crash Agent ${outcome}`,
          agentName: `crash-${outcome.toLowerCase()}-${runId}`,
          runtimeType: 'node',
          version: '0.1.0',
        },
      });
      const agentPrincipalId = createdAgent.body.principal.id;
      await request('POST', `${path}/members`, {
        token: adminToken,
        body: { principalId: agentPrincipalId, roleKey: 'PROJECT_MEMBER' },
      });
      const workItem = await request('POST', `${path}/work-items`, {
        token: adminToken,
        body: {
          title: `Approve dev agent patch (${outcome})`,
          description: 'crash recovery drill',
        },
      });
      const workItemId = workItem.body.id;
      const agentOptions = {
        projectId,
        workItemId,
        credentialId: createdAgent.body.credential.credentialId,
        secret: createdAgent.body.credential.secret,
      };
      const agentAuth = await request('POST', '/agent/auth', {
        body: { credentialId: agentOptions.credentialId, secret: agentOptions.secret },
      });
      const agentToken = agentAuth.body.accessToken;

      // 1. Start a real Agent process and wait for the approval-wait checkpoint.
      const agentProcess = startAgent(
        'start',
        agentOptions,
        join(logDir, `agent-${outcome}-start.log`),
      );
      const checkpoint = await waitForLine(agentProcess, 'CHECKPOINT');
      const killAt = performance.now();
      agentProcess.kill('SIGKILL');
      await new Promise((resolvePromise) => agentProcess.once('exit', resolvePromise));

      // 2. Verify durable state immediately after SIGKILL.
      const decisionRow = (
        await pool.query('SELECT * FROM decisions WHERE id = $1', [checkpoint.decisionId])
      ).rows[0];
      const workflowRow = (
        await pool.query('SELECT * FROM workflow_instances WHERE id = $1', [checkpoint.workflowId])
      ).rows[0];
      const executionRow = (
        await pool.query('SELECT * FROM executions WHERE id = $1', [checkpoint.executionId])
      ).rows[0];
      const leaseRow = (
        await pool.query('SELECT * FROM leases WHERE execution_id = $1', [checkpoint.executionId])
      ).rows[0];
      checks.decisionPendingAfterKill = decisionRow?.status === 'PENDING';
      checks.workflowWaitingAfterKill = workflowRow?.status === 'WAITING_DECISION';
      checks.executionWaitingAfterKill = executionRow?.status === 'WAITING';
      checks.leaseReleasedAfterKill = leaseRow?.status === 'RELEASED';
      checks.decisionCountAfterKill =
        Number(
          (
            await pool.query('SELECT count(*)::int AS n FROM decisions WHERE work_item_id = $1', [
              workItemId,
            ])
          ).rows[0].n,
        ) === 1;
      checks.workflowCountAfterKill =
        Number(
          (
            await pool.query(
              'SELECT count(*)::int AS n FROM workflow_instances WHERE work_item_id = $1',
              [workItemId],
            )
          ).rows[0].n,
        ) === 1;

      // 3. Expired / released lease cannot be renewed by the crashed agent's token.
      const staleRenew = await request(
        'POST',
        `${path}/executions/${checkpoint.executionId}/lease/renew`,
        {
          token: agentToken,
          body: { fencingToken: checkpoint.fencingToken, leaseTtlSeconds: 60 },
          expect: [409],
        },
      );
      checks.staleLeaseRenewRejected = staleRenew.status === 409;
      const selfApproval = await request(
        'POST',
        `${path}/decisions/${checkpoint.decisionId}/approve`,
        { token: agentToken, body: { note: 'agent self approval' }, expect: [403] },
      );
      checks.agentCannotSelfApprove = selfApproval.status === 403;

      // 4. Restart a fresh Agent process: read-only recovery, new session.
      const recoveredProcess = startAgent(
        'recover',
        agentOptions,
        join(logDir, `agent-${outcome}-recover.log`),
      );
      const recovered = await waitForLine(recoveredProcess, 'RECOVERED');
      await stopProcess(recoveredProcess);
      checks.restartedWithNewPid = recovered.pid !== checkpoint.pid;
      checks.restartedOnline = recovered.online === true;
      checks.noDuplicateDecisionAfterRestart =
        Number(
          (
            await pool.query('SELECT count(*)::int AS n FROM decisions WHERE work_item_id = $1', [
              workItemId,
            ])
          ).rows[0].n,
        ) === 1;

      // 5. Human resolves the decision (or worker expires it) — no bypass.
      let resolutionStatus = null;
      if (outcome === 'APPROVED') {
        const approved = await request(
          'POST',
          `${path}/decisions/${checkpoint.decisionId}/approve`,
          {
            token: adminToken,
            body: { note: 'approved after crash recovery' },
          },
        );
        resolutionStatus = approved.body.status;
      } else if (outcome === 'REJECTED') {
        const rejected = await request(
          'POST',
          `${path}/decisions/${checkpoint.decisionId}/reject`,
          {
            token: adminToken,
            body: { note: 'rejected after crash recovery' },
          },
        );
        resolutionStatus = rejected.body.status;
      } else {
        await pool.query(
          "UPDATE decisions SET expires_at = NOW() - interval '1 second' WHERE id = $1",
          [checkpoint.decisionId],
        );
        const deadline = Date.now() + 15_000;
        while (Date.now() < deadline) {
          const current = (
            await pool.query('SELECT status FROM decisions WHERE id = $1', [checkpoint.decisionId])
          ).rows[0];
          if (current?.status === 'EXPIRED') break;
          await sleep(250);
        }
        resolutionStatus = (
          await pool.query('SELECT status FROM decisions WHERE id = $1', [checkpoint.decisionId])
        ).rows[0].status;
      }
      checks.decisionResolvedAsExpected = resolutionStatus === outcome;
      const finalWorkflow = (
        await pool.query('SELECT status FROM workflow_instances WHERE id = $1', [
          checkpoint.workflowId,
        ])
      ).rows[0];
      checks.workflowReachedTerminal =
        outcome === 'APPROVED'
          ? finalWorkflow.status === 'COMPLETED'
          : finalWorkflow.status === 'FAILED';
      checks.noDuplicateDecisionAfterResolve =
        Number(
          (
            await pool.query('SELECT count(*)::int AS n FROM decisions WHERE work_item_id = $1', [
              workItemId,
            ])
          ).rows[0].n,
        ) === 1;
      checks.noDuplicateWorkflowAfterResolve =
        Number(
          (
            await pool.query(
              'SELECT count(*)::int AS n FROM workflow_instances WHERE work_item_id = $1',
              [workItemId],
            )
          ).rows[0].n,
        ) === 1;
      checks.auditHasDecisionResolution =
        Number(
          (
            await pool.query(
              `SELECT count(*)::int AS n FROM audit_events
              WHERE project_id = $1 AND resource_id = $2 AND action LIKE 'decision.%'`,
              [projectId, checkpoint.decisionId],
            )
          ).rows[0].n,
        ) >= 1;

      const ok = Object.values(checks).every(Boolean);
      const result = {
        outcome,
        projectId,
        workItemId,
        killedPid: checkpoint.pid,
        restartedPid: recovered.pid,
        executionId: checkpoint.executionId,
        workflowId: checkpoint.workflowId,
        decisionId: checkpoint.decisionId,
        resolutionStatus,
        workflowFinalStatus: finalWorkflow.status,
        recoveryMs: round2(performance.now() - killAt),
        wallMs: round2(performance.now() - started),
        checks,
        ok,
      };
      report.paths.push(result);
      console.log(
        `  ${outcome}: killedPid=${checkpoint.pid} restartedPid=${recovered.pid} workflow=${finalWorkflow.status} checks=${Object.values(checks).filter(Boolean).length}/${Object.keys(checks).length} ok=${ok}`,
      );
      if (!ok) {
        console.error(
          `    failed checks: ${Object.entries(checks)
            .filter(([, value]) => !value)
            .map(([key]) => key)
            .join(', ')}`,
        );
      }
    }
  } finally {
    await stopProcess(workerProcess);
    await stopProcess(apiProcess);
    await pool.end().catch(() => undefined);
  }

  report.ok = report.paths.length === 3 && report.paths.every((item) => item.ok);
  const baseName = `agent-approval-crash-${runId}`;
  const jsonPath = join(outDir, `${baseName}.json`);
  const mdPath = join(outDir, `${baseName}.md`);
  writeFileSync(jsonPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  writeFileSync(mdPath, formatMarkdown(report), 'utf8');
  console.log(`\nJSON: ${jsonPath}`);
  console.log(`MD:   ${mdPath}`);
  if (!report.ok) {
    console.error('Crash recovery drill found failed checks.');
    process.exitCode = 1;
  }
}

function formatMarkdown(report) {
  const lines = [];
  lines.push('# RelayForge Agent 等待审批崩溃恢复报告（P0-03）');
  lines.push('');
  lines.push(`- Run ID：\`${report.runId}\``);
  lines.push(`- 生成时间：${report.generatedAt}`);
  lines.push(`- 审批定义：\`${report.environment.approvalDefinition}\``);
  lines.push(`- Agent 进程日志：\`${report.environment.logDir}\``);
  lines.push('');
  lines.push(
    '| 路径 | 被杀 PID | 重启 PID | 决策终态 | 工作流终态 | 检查项 | 恢复耗时 (ms) | 结论 |',
  );
  lines.push('|---|---:|---:|---|---|---:|---:|---|');
  for (const item of report.paths) {
    const passed = Object.values(item.checks).filter(Boolean).length;
    const total = Object.keys(item.checks).length;
    lines.push(
      `| ${item.outcome} | ${item.killedPid} | ${item.restartedPid} | ${item.resolutionStatus} | ${item.workflowFinalStatus} | ${passed}/${total} | ${item.recoveryMs} | ${item.ok ? 'PASS' : 'FAIL'} |`,
    );
  }
  lines.push('');
  lines.push('## 检查项明细');
  lines.push('');
  for (const item of report.paths) {
    lines.push(`### ${item.outcome}`);
    lines.push('');
    for (const [key, value] of Object.entries(item.checks)) {
      lines.push(`- ${value ? '✅' : '❌'} \`${key}\``);
    }
    lines.push('');
  }
  lines.push(
    '> 边界说明：本 E2E 使用 `ack.workflow.approval-gate` 决策门模拟「开发 Agent 提交补丁后等待人工审批」，验证进程崩溃恢复、决策不重复/不绕过、过期租约不可续用；补丁与合并授权本身的双权限/快照校验由 `tests/integration/patches.integration.test.ts` 覆盖。',
  );
  lines.push('');
  lines.push(`**总体结论**：${report.ok ? 'PASS' : 'FAIL'}`);
  lines.push('');
  return lines.join('\n');
}

main().catch((error) => {
  console.error(
    `[agent-approval-crash-recovery] failed: ${error instanceof Error ? error.stack : String(error)}`,
  );
  process.exit(1);
});
