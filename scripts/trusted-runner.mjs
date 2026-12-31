#!/usr/bin/env node
/**
 * RelayForge trusted verification runner (RF-013 / P0-2).
 *
 * A runnable reference for the "trusted runner" side of independent
 * verification: it executes a test command, emits a server-validated Schema
 * 1.1 test report bound to a verification run + patch head SHA, uploads the
 * report as an immutable artifact, signs a closed-schema attestation statement
 * with an Ed25519 key, and submits the verification result.
 *
 * Subcommands:
 *   keygen  Generate an Ed25519 runner key pair and print the trusted-runner
 *           configuration for the API (`VERIFICATION_TRUSTED_RUNNERS`).
 *   sign    Sign a review/CI-produced report file without talking to the API.
 *   run     Run the test command, build the report, upload, sign and submit.
 *
 * Usage:
 *   node scripts/trusted-runner.mjs keygen --out .demo/runner --issuer ci-runner
 *   node scripts/trusted-runner.mjs run \
 *     --api http://localhost:3000/api/v1 --email demo@relayforge.local --password ... \
 *     --project <projectId> --patch <patchId> --run <verificationRunId> \
 *     --repository owner/name --workflow relayforge-tests --run-id <ciRunId> \
 *     --key .demo/runner/runner-private.pem --issuer ci-runner \
 *     --suite unit --cmd "pnpm vitest run tests/unit"
 *
 * The private key is a secret: keep it on the runner host / CI secret store,
 * never commit it. Only the base64 SPKI public key goes to the API.
 */
import { createHash, createPrivateKey, generateKeyPairSync, sign as signBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { release } from 'node:os';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const RUNNER_ATTESTATION_SCHEMA = 'relayforge.engineering.runner-attestation';
const RUNNER_ATTESTATION_VERSION = '1.0';
const TEST_REPORT_SCHEMA = 'relayforge.engineering.test-report';
const TEST_REPORT_SCHEMA_VERSION = '1.1';
const TEST_REPORT_ARTIFACT_TYPE = 'relayforge.engineering.test-report';

/** Mirror of `stableCanonicalJson` in @relayforge/engineering-domain. */
function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const record = value;
  return `{${Object.keys(record)
    .filter((key) => record[key] !== undefined)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`)
    .join(',')}}`;
}

const sha256Hex = (bytes) => createHash('sha256').update(bytes).digest('hex');

function parseArgs(argv) {
  const args = {};
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (!token.startsWith('--')) continue;
    const key = token.slice(2);
    const next = argv[index + 1];
    if (next === undefined || next.startsWith('--')) {
      args[key] = true;
    } else {
      args[key] = next;
      index += 1;
    }
  }
  return args;
}

function requireArg(args, name) {
  const value = args[name];
  if (typeof value !== 'string' || value.length === 0) {
    throw new Error(`missing required argument --${name}`);
  }
  return value;
}

function buildStatement(args, reportSha256) {
  return {
    schema: RUNNER_ATTESTATION_SCHEMA,
    version: RUNNER_ATTESTATION_VERSION,
    issuer: requireArg(args, 'issuer'),
    repository: requireArg(args, 'repository'),
    workflow: typeof args.workflow === 'string' ? args.workflow : 'relayforge-tests',
    runId: typeof args['run-id'] === 'string' ? args['run-id'] : `local-${Date.now()}`,
    headSha: requireArg(args, 'head-sha'),
    verificationRunId: requireArg(args, 'run'),
    reportSha256,
    issuedAt: new Date().toISOString(),
  };
}

function signStatement(statement, privateKeyPem) {
  const privateKey = createPrivateKey(privateKeyPem);
  if (privateKey.asymmetricKeyType !== 'ed25519') {
    throw new Error('runner key must be an Ed25519 private key');
  }
  const signature = signBytes(
    null,
    Buffer.from(canonicalJson(statement), 'utf8'),
    privateKey,
  ).toString('base64');
  return { ...statement, signature };
}

function keygen(args) {
  const outDir = resolve(root, typeof args.out === 'string' ? args.out : '.demo/runner');
  const issuer = typeof args.issuer === 'string' ? args.issuer : 'ci-runner';
  mkdirSync(outDir, { recursive: true });
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const privatePem = privateKey.export({ format: 'pem', type: 'pkcs8' });
  const publicSpkiBase64 = publicKey.export({ format: 'der', type: 'spki' }).toString('base64');
  const privatePath = resolve(outDir, 'runner-private.pem');
  const publicPath = resolve(outDir, 'runner-public.json');
  writeFileSync(privatePath, privatePem, { mode: 0o600 });
  chmodSync(privatePath, 0o600);
  const trustedRunners = JSON.stringify({ [issuer]: publicSpkiBase64 });
  writeFileSync(
    publicPath,
    `${JSON.stringify({ issuer, publicKeySpkiBase64: publicSpkiBase64, env: { VERIFICATION_TRUSTED_RUNNERS: trustedRunners } }, null, 2)}\n`,
  );
  console.log(`[trusted-runner] key pair written:`);
  console.log(`  private key : ${privatePath}  (mode 0600 — keep secret, never commit)`);
  console.log(`  public info : ${publicPath}`);
  console.log(`[trusted-runner] configure the API with:`);
  console.log(`  VERIFICATION_REQUIRE_ATTESTATION=true`);
  console.log(`  VERIFICATION_TRUSTED_RUNNERS=${trustedRunners}`);
}

function signCommand(args) {
  const keyPath = resolve(root, requireArg(args, 'key'));
  const reportPath = resolve(root, requireArg(args, 'report'));
  if (!existsSync(keyPath)) throw new Error(`runner key not found: ${keyPath}`);
  if (!existsSync(reportPath)) throw new Error(`report file not found: ${reportPath}`);
  const reportBytes = readFileSync(reportPath);
  const statement = buildStatement(args, sha256Hex(reportBytes));
  const attestation = signStatement(statement, readFileSync(keyPath, 'utf8'));
  const outPath =
    typeof args.out === 'string'
      ? resolve(root, args.out)
      : resolve(root, '.demo/attestation.json');
  writeFileSync(outPath, `${JSON.stringify(attestation, null, 2)}\n`);
  console.log(JSON.stringify({ attestationPath: outPath, statement: attestation }, null, 2));
}

function readVitestCounts(jsonPath) {
  const parsed = JSON.parse(readFileSync(jsonPath, 'utf8'));
  const total = Number(parsed.numTotalTests ?? 0);
  const failed = Number(parsed.numFailedTests ?? 0);
  const skipped = Number(parsed.numPendingTests ?? 0) + Number(parsed.numTodoTests ?? 0);
  if (!Number.isInteger(total) || total < 1) return null;
  const passed = total - failed - skipped;
  if (passed < 0) return null;
  return { total, passed, failed, skipped };
}

function executeCommand(command, cwd) {
  console.log(`[trusted-runner] $ ${command}`);
  const result = spawnSync(command, {
    cwd,
    shell: true,
    stdio: 'inherit',
    env: process.env,
  });
  const exitCode = result.status ?? 1;
  console.log(`[trusted-runner] command exited with code ${exitCode}`);
  return exitCode;
}

async function apiRequest(baseUrl, path, options = {}) {
  const headers = { accept: 'application/json', ...(options.headers ?? {}) };
  if (options.token) headers.authorization = `Bearer ${options.token}`;
  if (options.body !== undefined) headers['content-type'] = 'application/json';
  const response = await fetch(`${baseUrl}${path}`, {
    method: options.method ?? 'GET',
    headers,
    ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
  });
  const text = await response.text();
  let payload = null;
  try {
    payload = text ? JSON.parse(text) : null;
  } catch {
    payload = text;
  }
  if (!response.ok) {
    throw new Error(
      `${options.method ?? 'GET'} ${path} failed with HTTP ${response.status}: ${
        typeof payload === 'string' ? payload : JSON.stringify(payload)
      }`,
    );
  }
  return payload;
}

async function runCommand(args) {
  const baseUrl = (
    typeof args.api === 'string' ? args.api : 'http://localhost:3000/api/v1'
  ).replace(/\/+$/, '');
  const projectId = requireArg(args, 'project');
  const patchId = requireArg(args, 'patch');
  const verificationRunId = requireArg(args, 'run');
  const headSha = requireArg(args, 'head-sha');
  const keyPath = resolve(root, requireArg(args, 'key'));
  if (!existsSync(keyPath)) throw new Error(`runner key not found: ${keyPath}`);

  let token = typeof args.token === 'string' ? args.token : null;
  if (!token) {
    const login = await apiRequest(baseUrl, '/auth/login', {
      method: 'POST',
      body: {
        email: requireArg(args, 'email'),
        password: requireArg(args, 'password'),
      },
    });
    token = login.accessToken;
  }

  const suite = typeof args.suite === 'string' ? args.suite : 'trusted-runner-suite';
  let reportBytes;
  let testStatus;
  if (typeof args.cmd === 'string') {
    const exitCode = executeCommand(
      args.cmd,
      resolve(root, typeof args.cwd === 'string' ? args.cwd : '.'),
    );
    testStatus = exitCode === 0 ? 'passed' : 'failed';
    let counts = null;
    if (typeof args['vitest-json'] === 'string' && existsSync(resolve(root, args['vitest-json']))) {
      counts = readVitestCounts(resolve(root, args['vitest-json']));
    }
    counts ??=
      testStatus === 'passed'
        ? { total: 1, passed: 1, failed: 0, skipped: 0 }
        : { total: 1, passed: 0, failed: 1, skipped: 0 };
    if (testStatus === 'passed' && counts.failed > 0) {
      testStatus = 'failed';
    }
    if (testStatus === 'failed' && counts.failed < 1) {
      counts = { ...counts, failed: 1, passed: Math.max(0, counts.total - counts.skipped - 1) };
    }
    const report = {
      schema: TEST_REPORT_SCHEMA,
      schemaVersion: TEST_REPORT_SCHEMA_VERSION,
      patchHeadSha: headSha,
      verificationRunId,
      suite,
      status: testStatus,
      tests: counts,
      environment: {
        os: `${process.platform} ${release()}`,
        runtime: `node ${process.version}`,
      },
    };
    reportBytes = Buffer.from(`${JSON.stringify(report, null, 2)}\n`, 'utf8');
  } else if (typeof args.report === 'string') {
    reportBytes = readFileSync(resolve(root, args.report));
    const parsed = JSON.parse(reportBytes.toString('utf8'));
    testStatus = parsed.status === 'passed' ? 'passed' : 'failed';
  } else {
    throw new Error('run requires either --cmd "<command>" or --report <schema-1.1-report.json>');
  }

  const reportSha256 = sha256Hex(reportBytes);
  const ticket = await apiRequest(baseUrl, `/projects/${projectId}/artifacts`, {
    method: 'POST',
    token,
    headers: { 'idempotency-key': crypto.randomUUID() },
    body: {
      name: `runner-test-report-${verificationRunId.slice(0, 8)}.json`,
      artifactType: TEST_REPORT_ARTIFACT_TYPE,
      contentType: 'application/json',
      sizeBytes: reportBytes.length,
      sha256: reportSha256,
    },
  });
  const upload = await fetch(ticket.upload.url, {
    method: ticket.upload.method,
    headers: ticket.upload.headers,
    body: reportBytes,
  });
  if (!upload.ok) {
    throw new Error(`report upload failed with HTTP ${upload.status}`);
  }
  const artifact = await apiRequest(
    baseUrl,
    `/projects/${projectId}/artifacts/${ticket.artifact.id}/finalize`,
    { method: 'POST', token },
  );
  if (artifact.sha256 !== reportSha256) {
    throw new Error('server-side report digest does not match the signed report');
  }

  const statement = buildStatement(args, artifact.sha256);
  const attestation = signStatement(statement, readFileSync(keyPath, 'utf8'));
  const tests = JSON.parse(reportBytes.toString('utf8')).tests ?? null;
  const completion = await apiRequest(
    baseUrl,
    `/projects/${projectId}/patch-proposals/${patchId}/verifications/${verificationRunId}/complete`,
    {
      method: 'POST',
      token,
      body: {
        status: testStatus === 'passed' ? 'PASSED' : 'FAILED',
        reportArtifactId: artifact.id,
        summary:
          typeof args.summary === 'string'
            ? args.summary
            : `Trusted runner ${args.issuer ?? 'runner'} result: ${testStatus}${
                tests ? ` (${tests.passed}/${tests.total} passed)` : ''
              }`,
        attestation,
      },
    },
  );

  if (typeof args['out-dir'] === 'string') {
    const outDir = resolve(root, args['out-dir']);
    mkdirSync(outDir, { recursive: true });
    writeFileSync(resolve(outDir, 'test-report.json'), reportBytes);
    writeFileSync(resolve(outDir, 'attestation.json'), `${JSON.stringify(attestation, null, 2)}\n`);
  }
  console.log(
    JSON.stringify(
      {
        verificationRunId,
        status: completion.status,
        reportArtifactId: artifact.id,
        reportSha256,
        issuer: statement.issuer,
        attestationVerifiedAt: completion.attestation?.verifiedAt ?? null,
      },
      null,
      2,
    ),
  );
}

async function main() {
  const [command, ...rest] = process.argv.slice(2);
  const args = parseArgs(rest);
  if (command === 'keygen') return keygen(args);
  if (command === 'sign') return signCommand(args);
  if (command === 'run') return runCommand(args);
  console.error(
    'usage: trusted-runner.mjs <keygen|sign|run> [--flags]\nSee the header of this script for examples.',
  );
  process.exitCode = 2;
}

main().catch((error) => {
  console.error(`[trusted-runner] ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
