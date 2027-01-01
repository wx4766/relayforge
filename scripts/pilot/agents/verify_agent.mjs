#!/usr/bin/env node
/**
 * Pilot-D Independent Verification Agent — node-cli runtime.
 *
 * Runtime identity: `node-cli` (heterogeneous Agent #3 of 3). Verification
 * lifecycle calls go through the reference outbound Connector CLI
 * (`examples/connector-cli/relayforge-agent.mjs`), and results are submitted
 * with the trusted runner (`scripts/trusted-runner.mjs`) so every PASSED /
 * FAILED verification carries an Ed25519 attestation bound to the exact run,
 * patch head SHA and report digest.
 *
 * On a `patch.proposed` message it clones the case fixture at the patch's base
 * commit, applies the real unified diff, runs `node --test`, writes a Schema
 * 1.1 test report with actual counts and submits it. A failed test run produces
 * a FAILED verification that blocks merge and triggers developer rework.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { AckConnector } from '../../../packages/ack-sdk/dist/index.js';
import { Api, sleep } from '../lib/client.mjs';
import { BASE_URL, ROOT, STATE_DIR } from '../lib/config.mjs';

const credentialId = process.env.PILOT_CREDENTIAL_ID;
const secret = process.env.PILOT_AGENT_SECRET;
const pollIntervalMs = Number(process.env.PILOT_POLL_INTERVAL_MS ?? 250);
const PROJECT_ID = process.env.PILOT_PROJECT_ID;
const CLI_PATH = join(ROOT, 'examples/connector-cli/relayforge-agent.mjs');
const TRUSTED_RUNNER = join(ROOT, 'scripts/trusted-runner.mjs');
const RUNNER_KEY = join(STATE_DIR, 'runner/runner-private.pem');

const api = new Api(BASE_URL);
let token = null;
let tokenExpiresAt = 0;

function log(message, fields = {}) {
  console.log(
    JSON.stringify({
      at: new Date().toISOString(),
      agent: 'pilot-verify-agent',
      message,
      ...fields,
    }),
  );
}

async function ensureToken(force = false) {
  if (force || !token || Date.now() >= tokenExpiresAt - 30_000) {
    const login = await api.agentAuth(credentialId, secret);
    token = login.accessToken;
    tokenExpiresAt = Date.now() + (login.expiresIn ?? 900) * 1000;
    api.setToken(token);
  }
  return token;
}

function cliEnv() {
  return {
    ...process.env,
    RELAYFORGE_BASE_URL: BASE_URL,
    RELAYFORGE_CREDENTIAL_ID: credentialId,
    RELAYFORGE_AGENT_SECRET: secret,
    NODE_EXTRA_CA_CERTS: join(ROOT, 'deploy/certs/fullchain.pem'),
  };
}

function runConnectorCli(args) {
  const result = spawnSync(process.execPath, [CLI_PATH, ...args], {
    cwd: ROOT,
    env: cliEnv(),
    encoding: 'utf8',
  });
  if (result.status !== 0) {
    throw new Error(
      `connector-cli ${args.join(' ')} failed (${result.status}): ${(result.stderr || result.stdout || '').slice(-1500)}`,
    );
  }
  const text = (result.stdout ?? '').trim();
  const firstBrace = text.indexOf('{');
  return JSON.parse(firstBrace >= 0 ? text.slice(firstBrace) : text);
}

function git(dir, args) {
  return execFileSync('git', ['-C', dir, ...args], {
    encoding: 'utf8',
    maxBuffer: 10 * 1024 * 1024,
  });
}

function findFixtureDir(baseCommit) {
  const casesDir = join(STATE_DIR, 'fixture/cases');
  for (const entry of readdirSync(casesDir)) {
    const dir = join(casesDir, entry);
    try {
      if (git(dir, ['rev-parse', 'main']).trim() === baseCommit) return dir;
    } catch {
      // not a git repo / unreadable
    }
  }
  return null;
}

function parseTapSummary(output) {
  const grab = (name) => {
    const match = new RegExp(`^# ${name} (\\d+)$`, 'm').exec(output);
    return match ? Number(match[1]) : null;
  };
  const total = grab('tests');
  const pass = grab('pass');
  const fail = grab('fail');
  const skipped = grab('skipped') ?? 0;
  if (total === null || pass === null || fail === null) return null;
  return { total, passed: pass, failed: fail, skipped };
}

function runTests(workdir) {
  const result = spawnSync(process.execPath, ['--test', '--test-reporter=tap'], {
    cwd: workdir,
    encoding: 'utf8',
    timeout: 60_000,
    env: { ...process.env, NODE_ENV: 'test' },
  });
  const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
  const counts = parseTapSummary(output) ?? {
    total: 1,
    passed: result.status === 0 ? 1 : 0,
    failed: result.status === 0 ? 0 : 1,
    skipped: 0,
  };
  return {
    exitCode: result.status ?? 1,
    counts,
    outputTail: output.slice(-1200),
  };
}

class VerifyAgent {
  constructor() {
    this.connector = new AckConnector({
      baseUrl: BASE_URL,
      credentialId,
      secret,
      requestTimeoutMs: 15_000,
    });
    this.verified = new Set();
    this.running = new Set();
  }

  async setup() {
    await this.connector.connect();
    await ensureToken();
    try {
      await api.request('PATCH', '/agents/me/registration', {
        token,
        body: {
          heartbeatIntervalSeconds: 5,
          capabilities: [
            { key: 'independent-verification', description: 'Runs tests and signs attestations' },
            { key: 'trusted-runner', description: 'Submits Schema 1.1 test reports' },
          ],
        },
        expect: [200],
      });
    } catch (error) {
      log('registration update skipped', { error: String(error).slice(0, 200) });
    }
    // Recover patches announced while this agent was offline: any open patch
    // without a verification yet is picked up once.
    try {
      const open = await api.get(`/projects/${PROJECT_ID}/patch-proposals?status=PROPOSED`, {
        token,
      });
      const patches = Array.isArray(open) ? open : (open.items ?? []);
      for (const patch of patches) {
        if (this.verified.has(patch.id)) continue;
        const detail = await api.get(`/projects/${PROJECT_ID}/patch-proposals/${patch.id}`, {
          token,
        });
        if ((detail.verifications ?? []).length === 0) {
          log('recovering unverified patch from startup scan', { patchId: patch.id });
          await this.handlePatchProposed({
            projectId: PROJECT_ID,
            conversationId: null,
            payload: {
              patchProposalId: patch.id,
              defectCaseId: detail.defectCaseId ?? null,
            },
          });
        }
      }
    } catch (error) {
      log('startup scan skipped', { error: String(error).slice(0, 200) });
    }
    log('started', { baseUrl: BASE_URL, projectId: PROJECT_ID });
  }

  async handlePatchProposed(message) {
    const patchId = message.payload?.patchProposalId;
    if (!patchId || this.verified.has(patchId) || this.running.has(patchId)) return;
    const projectId = message.projectId ?? PROJECT_ID;
    const conversationId = message.conversationId;
    const defectCaseId = message.payload?.defectCaseId ?? message.correlationId ?? null;
    this.running.add(patchId);
    try {
      await this.verifyPatch({ projectId, patchId, conversationId, defectCaseId });
      this.verified.add(patchId);
    } catch (error) {
      log('verification pipeline failed', {
        patchId,
        error: error instanceof Error ? error.message : String(error),
      });
    } finally {
      this.running.delete(patchId);
    }
  }

  async verifyPatch({ projectId, patchId, conversationId, defectCaseId }) {
    await ensureToken();
    const detail = await api.get(`/projects/${projectId}/patch-proposals/${patchId}`, { token });
    if ((detail.verifications ?? []).length > 0) {
      log('patch already has verification; skipping', { patchId, status: detail.status });
      return;
    }
    if (detail.status !== 'PROPOSED') {
      log('patch not open; skipping', { patchId, status: detail.status });
      return;
    }
    log('starting independent verification', {
      patchId,
      headSha: detail.headSha,
      repository: detail.repository,
    });
    const verification = runConnectorCli([
      'verification',
      'start',
      '--project',
      projectId,
      '--patch',
      patchId,
      '--note',
      'pilot-verify-agent independent regression run',
    ]);
    const verificationId = verification.id;
    if (!verificationId) throw new Error('verification start returned no id');

    const patchBytes = await api.downloadArtifact(token, projectId, detail.patchArtifactId);
    const workRoot = join(STATE_DIR, 'work', patchId);
    rmSync(workRoot, { recursive: true, force: true });
    mkdirSync(workRoot, { recursive: true });
    const fixtureDir = findFixtureDir(detail.baseCommit);
    if (!fixtureDir)
      throw new Error(`no fixture repository found for base commit ${detail.baseCommit}`);
    const workdir = join(workRoot, 'repo');
    execFileSync('git', ['clone', '--quiet', fixtureDir, workdir], { encoding: 'utf8' });
    git(workdir, ['checkout', '--quiet', detail.baseCommit]);
    const patchFile = join(workRoot, 'change.patch');
    writeFileSync(patchFile, patchBytes);
    let applyOutput = '';
    let applyFailed = false;
    try {
      applyOutput = git(workdir, ['apply', '--whitespace=nowarn', patchFile]);
    } catch (error) {
      applyFailed = true;
      applyOutput = error instanceof Error ? error.message : String(error);
    }

    const testRun = applyFailed
      ? {
          exitCode: 1,
          counts: { total: 1, passed: 0, failed: 1, skipped: 0 },
          outputTail: `git apply failed: ${applyOutput}`.slice(-1200),
        }
      : runTests(workdir);
    const status =
      !applyFailed && testRun.exitCode === 0 && testRun.counts.failed === 0 ? 'passed' : 'failed';
    const report = {
      schema: 'relayforge.engineering.test-report',
      schemaVersion: '1.1',
      patchHeadSha: detail.headSha,
      verificationRunId: verificationId,
      suite: 'pilot-fixture-node-test',
      status,
      tests: testRun.counts,
      environment: {
        os: `${process.platform} ${process.arch}`,
        runtime: `node ${process.version}`,
      },
    };
    const reportPath = join(workRoot, 'report.json');
    writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`);
    const outDir = join(STATE_DIR, 'verifications', verificationId);
    mkdirSync(outDir, { recursive: true });
    const summary =
      status === 'passed'
        ? `Independent regression suite passed (${testRun.counts.passed}/${testRun.counts.total}) for ${detail.headSha.slice(0, 8)}`
        : `Independent regression suite failed (${testRun.counts.failed} failed of ${testRun.counts.total})${applyFailed ? ' [git apply failed]' : ''}`;

    const runnerResult = spawnSync(
      process.execPath,
      [
        TRUSTED_RUNNER,
        'run',
        '--api',
        BASE_URL,
        '--token',
        token,
        '--project',
        projectId,
        '--patch',
        patchId,
        '--run',
        verificationId,
        '--head-sha',
        detail.headSha,
        '--repository',
        detail.repository,
        '--workflow',
        'pilot-local-tests',
        '--run-id',
        `pilot-${patchId.slice(0, 8)}-${Date.now()}`,
        '--issuer',
        'pilot-runner',
        '--key',
        RUNNER_KEY,
        '--report',
        reportPath,
        '--summary',
        summary,
        '--out-dir',
        outDir,
      ],
      {
        cwd: ROOT,
        env: { ...process.env, NODE_EXTRA_CA_CERTS: join(ROOT, 'deploy/certs/fullchain.pem') },
        encoding: 'utf8',
      },
    );
    writeFileSync(join(outDir, 'test-run.log'), `${testRun.outputTail}\n`);
    if (runnerResult.status !== 0) {
      throw new Error(
        `trusted-runner failed (${runnerResult.status}): ${(runnerResult.stderr || runnerResult.stdout || '').slice(-1500)}`,
      );
    }
    const parsed = JSON.parse(runnerResult.stdout.slice(runnerResult.stdout.indexOf('{')));
    log('verification submitted', {
      patchId,
      verificationId,
      status: parsed.status,
      reportArtifactId: parsed.reportArtifactId,
      reportSha256: parsed.reportSha256,
      attestationVerifiedAt: parsed.attestationVerifiedAt,
      tests: testRun.counts,
    });
    if (conversationId) {
      await this.connector.sendMessage(
        { projectId, conversationId },
        {
          intent: 'NOTIFY',
          schema: 'relayforge.engineering.patch.verification.submitted',
          schemaVersion: '1.0',
          payload: {
            patchProposalId: patchId,
            verificationId,
            status: status === 'passed' ? 'PASSED' : 'FAILED',
            summary,
            reportArtifactId: parsed.reportArtifactId,
          },
          artifactRefs: [parsed.reportArtifactId],
          correlationId: defectCaseId ?? undefined,
        },
        { idempotencyKey: `verify-submitted-${patchId}` },
      );
    }
  }

  async handleMessage(entry) {
    const message = entry.message ?? {};
    if (message.senderPrincipalId === process.env.PILOT_AGENT_PRINCIPAL_ID) return;
    if (
      message.schema === 'relayforge.engineering.patch.proposed' &&
      message.payload?.patchProposalId
    ) {
      await this.handlePatchProposed(message);
    }
  }

  async run() {
    await this.setup();
    while (true) {
      try {
        await this.connector.heartbeat();
        const page = await this.connector.listInbox({ status: 'PENDING', limit: 50 });
        for (const entry of page.items ?? []) {
          try {
            await this.connector.acknowledge(entry.id);
            await this.handleMessage(entry);
          } catch (error) {
            log('message handling failed', {
              entryId: entry.id,
              error: error instanceof Error ? error.message : String(error),
            });
          }
          try {
            await this.connector.process(entry.id);
          } catch (error) {
            log('inbox process failed', {
              entryId: entry.id,
              error: error instanceof Error ? error.message : String(error),
            });
          }
        }
      } catch (error) {
        log('poll loop error', { error: error instanceof Error ? error.message : String(error) });
      }
      await sleep(pollIntervalMs);
    }
  }
}

new VerifyAgent().run().catch((error) => {
  console.error(error);
  process.exit(1);
});
