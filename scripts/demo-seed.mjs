#!/usr/bin/env node
/**
 * Phase 2 demo seed (D-03).
 *
 * Idempotent-ish seeding over the real HTTP API so the demo exercises exactly
 * the same ownership / permission / audit paths as a human user:
 *   admin bootstrap -> project -> AGENT principal + membership -> GROUP
 *   conversation -> sample artifact (presigned upload + finalize) -> sample
 *   DefectCase with evidence -> pending merge-authorization Decision.
 *
 * Writes agent credentials to `.demo/credentials.json` (gitignored) for
 * `pnpm demo:agent`.
 */
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const port = process.env.PORT ?? '3000';
const baseUrl = (process.env.DEMO_BASE_URL ?? `http://localhost:${port}/api/v1`).replace(
  /\/+$/,
  '',
);
const adminEmail = process.env.DEMO_ADMIN_EMAIL ?? 'demo@relayforge.local';
const adminPassword = process.env.DEMO_ADMIN_PASSWORD ?? 'RelayForge-demo-2026';
const orgName = process.env.DEMO_ORG_NAME ?? 'RelayForge Demo';
const orgSlug = process.env.DEMO_ORG_SLUG ?? 'relayforge-demo';
const projectSlug = process.env.DEMO_PROJECT_SLUG ?? 'demo-checkout';
const projectName = process.env.DEMO_PROJECT_NAME ?? 'Demo · Checkout';
const conversationTitle = 'Defect triage room';
const sampleTitle = 'Checkout fails after upgrade';
const sampleDecisionTitle = '人工审批：修复 checkout 空指针';
const credentialsPath = resolve(root, '.demo/credentials.json');

function log(step, message) {
  console.log(`[demo:seed] ${step} ${message}`);
}

async function call(method, path, { token, body, idempotencyKey, allow = [] } = {}) {
  const headers = { accept: 'application/json' };
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (token) headers.authorization = `Bearer ${token}`;
  if (idempotencyKey) headers['idempotency-key'] = idempotencyKey;
  const response = await fetch(`${baseUrl}${path}`, {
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
  if (allow.includes(response.status)) return { status: response.status, body: payload };
  if (!response.ok) {
    throw new Error(
      `${method} ${path} failed with HTTP ${response.status}: ${
        typeof payload === 'string' ? payload : JSON.stringify(payload)
      }`,
    );
  }
  return { status: response.status, body: payload };
}

function runBootstrap() {
  const backendDir = join(root, 'applications/relayforge-engineering/backend');
  const tsxBinary = join(backendDir, 'node_modules/.bin/tsx');
  const result = spawnSync(
    tsxBinary,
    [
      'src/cli/bootstrap.ts',
      '--email',
      adminEmail,
      '--password',
      adminPassword,
      '--org-name',
      orgName,
      '--org-slug',
      orgSlug,
      '--name',
      'Demo Admin',
    ],
    { cwd: backendDir, env: process.env, encoding: 'utf8' },
  );
  if (result.status !== 0) {
    log('bootstrap', (result.stderr || result.stdout || 'bootstrap failed').trim());
  }
}

async function loginAdmin() {
  try {
    const { body } = await call('POST', '/auth/login', {
      body: { email: adminEmail, password: adminPassword },
    });
    return body;
  } catch {
    log('bootstrap', `bootstrapping demo admin ${adminEmail}`);
    runBootstrap();
    try {
      const { body } = await call('POST', '/auth/login', {
        body: { email: adminEmail, password: adminPassword },
      });
      return body;
    } catch (error) {
      throw new Error(
        `无法以演示账号登录（${adminEmail}）：若账号已存在但密码不同，请清理演示数据库或设置 DEMO_ADMIN_PASSWORD。原始错误：${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }
}

function loadSavedCredentials() {
  if (!existsSync(credentialsPath)) return null;
  try {
    const parsed = JSON.parse(readFileSync(credentialsPath, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

async function ensureAgent(adminToken, organizationId) {
  const saved = loadSavedCredentials();
  const candidates = [];
  if (saved?.baseUrl === baseUrl && saved?.agent?.credentialId && saved?.agent?.secret) {
    candidates.push({ credentialId: saved.agent.credentialId, secret: saved.agent.secret });
  }
  if (process.env.RELAYFORGE_CREDENTIAL_ID && process.env.RELAYFORGE_AGENT_SECRET) {
    candidates.push({
      credentialId: process.env.RELAYFORGE_CREDENTIAL_ID,
      secret: process.env.RELAYFORGE_AGENT_SECRET,
    });
  }
  for (const candidate of candidates) {
    try {
      const { body } = await call('POST', '/agent/auth', { body: candidate });
      if (body?.principal?.id) {
        log('agent', `reusing Demo Triage Agent (${body.principal.id})`);
        return {
          principalId: body.principal.id,
          credentialId: candidate.credentialId,
          secret: candidate.secret,
          token: body.accessToken,
        };
      }
    } catch {
      // Saved credential is stale; fall through and create a fresh agent.
    }
  }
  const created = await call('POST', `/organizations/${organizationId}/principals`, {
    token: adminToken,
    body: {
      kind: 'AGENT',
      displayName: 'Demo Triage Agent',
      agentName: 'demo-triage-agent',
      runtimeType: 'node',
      version: '0.1.0',
    },
  });
  const principalId = created.body.principal.id;
  const credentialId = created.body.credential.credentialId;
  const secret = created.body.credential.secret;
  const auth = await call('POST', '/agent/auth', { body: { credentialId, secret } });
  log('agent', `created Demo Triage Agent (${principalId})`);
  return { principalId, credentialId, secret, token: auth.body.accessToken };
}

async function main() {
  log('base', baseUrl);
  const adminLogin = await loginAdmin();
  const adminToken = adminLogin.accessToken;
  log('admin', `signed in as ${adminLogin.principal.email ?? adminEmail}`);

  const orgs = (await call('GET', '/organizations', { token: adminToken })).body;
  const organization = orgs.find((org) => org.slug === orgSlug) ?? orgs[0];
  if (!organization) throw new Error('没有可用组织，请先完成管理员引导');

  const projects = (
    await call('GET', `/organizations/${organization.id}/projects`, {
      token: adminToken,
    })
  ).body;
  let project = projects.find((item) => item.slug === projectSlug);
  if (!project) {
    project = (
      await call('POST', `/organizations/${organization.id}/projects`, {
        token: adminToken,
        body: { slug: projectSlug, name: projectName },
      })
    ).body;
    log('project', `created ${project.name} (${project.id})`);
  } else {
    log('project', `reusing ${project.name} (${project.id})`);
  }

  const agent = await ensureAgent(adminToken, organization.id);
  await call('POST', `/projects/${project.id}/members`, {
    token: adminToken,
    allow: [201, 409],
    body: { principalId: agent.principalId, roleKey: 'PROJECT_MEMBER' },
  });

  const conversations = (
    await call('GET', `/projects/${project.id}/conversations`, {
      token: adminToken,
    })
  ).body;
  let conversation = conversations.find(
    (item) => item.type === 'GROUP' && item.title === conversationTitle,
  );
  if (!conversation) {
    conversation = (
      await call('POST', `/projects/${project.id}/conversations`, {
        token: adminToken,
        body: { type: 'GROUP', title: conversationTitle, memberPrincipalIds: [agent.principalId] },
      })
    ).body;
    log('conversation', `created "${conversationTitle}" (${conversation.id})`);
  } else {
    log('conversation', `reusing "${conversationTitle}" (${conversation.id})`);
  }

  const existingCases = (
    await call('GET', `/projects/${project.id}/defect-cases`, {
      token: adminToken,
    })
  ).body;
  let sampleCase = existingCases.find((item) => item.title === sampleTitle);
  if (!sampleCase) {
    const logText = [
      'RelayForge demo evidence — checkout error log',
      'ERROR 500 POST /checkout/submit',
      'TypeError: cannot read properties of undefined (reading "order")',
      '    at submitCheckout (checkout/order.ts:42:17)',
      `capturedAt: ${new Date().toISOString()}`,
    ].join('\n');
    const bytes = Buffer.from(logText, 'utf8');
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const ticket = (
      await call('POST', `/projects/${project.id}/artifacts`, {
        token: adminToken,
        idempotencyKey: `demo-artifact-${project.id}`,
        body: {
          name: 'demo-checkout-error.log',
          artifactType: 'relayforge.engineering.log',
          contentType: 'text/plain',
          sizeBytes: bytes.length,
          sha256,
        },
      })
    ).body;
    const putResponse = await fetch(ticket.upload.url, {
      method: ticket.upload.method,
      headers: ticket.upload.headers,
      body: bytes,
    });
    if (!putResponse.ok) {
      throw new Error(
        `示例 Artifact 上传失败（HTTP ${putResponse.status}）：请确认 S3_ENDPOINT 可达（${ticket.upload.url}）`,
      );
    }
    const artifact = (
      await call('POST', `/projects/${project.id}/artifacts/${ticket.artifact.id}/finalize`, {
        token: adminToken,
      })
    ).body;
    sampleCase = (
      await call('POST', `/projects/${project.id}/defect-cases`, {
        token: adminToken,
        idempotencyKey: `demo-case-${project.id}`,
        body: {
          title: sampleTitle,
          description: '升级后提交订单返回 500，需要确认是否为回归；请结合应用日志定性。',
          severity: 'HIGH',
        },
      })
    ).body;
    await call('POST', `/projects/${project.id}/defect-cases/${sampleCase.id}/status`, {
      token: adminToken,
      body: { status: 'EVIDENCE_COLLECTION', note: '开始收集证据' },
    });
    await call('POST', `/projects/${project.id}/defect-cases/${sampleCase.id}/evidence`, {
      token: adminToken,
      body: { artifactIds: [artifact.id], note: '演示证据：应用日志' },
    });
    log('defect', `created sample case "${sampleTitle}" (${sampleCase.id}) with evidence`);
  } else {
    log('defect', `reusing sample case "${sampleTitle}" (${sampleCase.id})`);
  }

  const channels = (
    await call('GET', `/projects/${project.id}/channels`, {
      token: adminToken,
    })
  ).body;
  if (!channels.some((item) => item.type === 'ANNOUNCEMENT')) {
    await call('POST', `/projects/${project.id}/channels`, {
      token: adminToken,
      body: {
        type: 'ANNOUNCEMENT',
        slug: 'demo-announcements',
        name: '项目公告',
        description: '发布带受众快照的项目公告与更正',
      },
    });
    log('channel', 'created default announcement channel');
  }

  const decisions = (
    await call('GET', `/projects/${project.id}/decisions`, {
      token: adminToken,
    })
  ).body;
  const pendingSampleDecision = decisions.find(
    (item) => item.title === sampleDecisionTitle && item.status === 'PENDING',
  );
  if (!pendingSampleDecision) {
    // Requested by the Agent so the human admin can exercise the approval
    // (self-approval is forbidden by design: SELF_APPROVAL_FORBIDDEN).
    await call('POST', `/projects/${project.id}/decisions`, {
      token: agent.token,
      idempotencyKey: `demo-decision-${project.id}-${Date.now()}`,
      body: {
        decisionType: 'relayforge.engineering.review.approval',
        title: sampleDecisionTitle,
        resourceType: 'defect_case',
        resourceId: sampleCase.id,
        action: 'relayforge.engineering.review.approve',
        reason: '回归已在发布环境复现，补丁准备就绪，请人类审批是否允许合并。',
        payload: { defectCaseId: sampleCase.id, target: 'main' },
        expiresInSeconds: 86400,
      },
    });
    log('decision', 'created pending merge-authorization decision (requested by Agent)');
  } else {
    log('decision', `reusing pending decision ${pendingSampleDecision.id}`);
  }

  mkdirSync(dirname(credentialsPath), { recursive: true });
  const credentials = {
    baseUrl,
    organizationId: organization.id,
    projectId: project.id,
    projectName: project.name,
    conversationId: conversation.id,
    admin: { email: adminEmail, password: adminPassword },
    agent: {
      principalId: agent.principalId,
      credentialId: agent.credentialId,
      secret: agent.secret,
    },
    sampleDefectCaseId: sampleCase.id,
  };
  writeFileSync(credentialsPath, `${JSON.stringify(credentials, null, 2)}\n`, { mode: 0o600 });

  console.log('');
  console.log('Demo workspace ready');
  console.log(`  Console : http://localhost:${port}/`);
  console.log(`  Login   : ${adminEmail} / ${adminPassword}`);
  console.log(`  Project : ${project.name} (${project.id})`);
  console.log(`  Agent   : Demo Triage Agent (${agent.principalId})`);
  console.log(`  Case    : ${sampleCase.id}`);
  console.log(`  Creds   : ${credentialsPath}`);
  console.log('  Next    : pnpm demo:agent   (starts the demo agent loop)');
}

main().catch((error) => {
  console.error(`[demo:seed] failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
