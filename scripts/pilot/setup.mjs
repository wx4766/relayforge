#!/usr/bin/env node
/**
 * Pilot-D setup: idempotently provisions the local pilot workspace.
 *
 * - 3 humans (lead / reviewer / auditor) with separated roles
 * - 3 Agents with different runtimes (python-stdlib / typescript-sdk / node-cli)
 * - one GROUP coordination conversation with every participant
 * - one ANNOUNCEMENT channel
 * - synthetic fixture repositories for the case matrix + registered GitHub stub PRs
 * - baseline and probe projects (kept out of the pilot project KPI scope)
 *
 * All identifiers and the one-time Agent secrets are persisted to
 * `.demo/pilot/workspace.json` (inside the gitignored `.demo/` tree).
 */
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Api } from './lib/client.mjs';
import {
  BASE_URL,
  GITHUB_STUB_URL,
  PILOT_REPO,
  PILOT_USERS,
  STATE_DIR,
  readJson,
} from './lib/config.mjs';
import { createCaseFixture } from './lib/fixture.mjs';

const WORKSPACE_PATH = join(STATE_DIR, 'workspace.json');

export const CASES = [
  {
    key: 'P-01',
    bug: 'checkout-null-order',
    mode: 'CONFIRMED',
    title: 'Checkout crashes with 500 when the cart has no order object',
    severity: 'HIGH',
    needEvidence: false,
    prNumber: 101,
  },
  {
    key: 'P-02',
    bug: 'timezone-format',
    mode: 'CONFIRMED',
    title: 'Settlement timestamp loses zero padding in UTC display',
    severity: 'MEDIUM',
    needEvidence: false,
    prNumber: 102,
  },
  {
    key: 'P-03',
    bug: 'discount-rounding',
    mode: 'CONFIRMED-REWORK',
    title: 'Discount rounding is one cent low on half-up boundaries',
    severity: 'HIGH',
    needEvidence: false,
    prNumber: 103,
    useBadFixHead: true,
  },
  {
    key: 'P-04',
    bug: 'stock-overflow',
    mode: 'CONFIRMED',
    title: 'Inventory reservation can drive stock negative',
    severity: 'CRITICAL',
    needEvidence: true,
    prNumber: 104,
  },
  {
    key: 'P-05',
    bug: 'currency-symbol',
    mode: 'CONFIRMED',
    title: 'CNY receipt uses dollar sign and misplaces the minus sign',
    severity: 'MEDIUM',
    needEvidence: false,
    prNumber: 105,
  },
  {
    key: 'P-06',
    bug: 'pagination-offbyone',
    mode: 'NOT_A_DEFECT',
    title: 'Last item of each result page appears missing',
    severity: 'LOW',
    needEvidence: false,
    prNumber: 106,
  },
  {
    key: 'P-07',
    bug: 'checkout-null-order',
    mode: 'DUPLICATE',
    title: 'Duplicate report: checkout crash without order object',
    severity: 'HIGH',
    needEvidence: false,
    prNumber: 107,
  },
];

export function saveWorkspace(workspace) {
  mkdirSync(STATE_DIR, { recursive: true });
  writeFileSync(WORKSPACE_PATH, `${JSON.stringify(workspace, null, 2)}\n`);
}

async function stubPost(path, body) {
  const response = await fetch(`${GITHUB_STUB_URL}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body ?? {}),
  });
  if (!response.ok) throw new Error(`stub ${path} failed (${response.status})`);
  return response.json();
}

async function ensureHuman(api, leadToken, orgId, user, workspaceUser, projectId, projectRole) {
  if (workspaceUser?.principalId) return workspaceUser;
  const principals = await api.get(`/organizations/${orgId}/principals`, { token: leadToken });
  let principal = principals.find((item) => item.email === user.email);
  if (!principal) {
    const created = await api.post(
      `/organizations/${orgId}/principals`,
      { kind: 'HUMAN', displayName: user.name, email: user.email, password: user.password },
      { token: leadToken },
    );
    principal = created.principal;
  }
  await ensureOrgRole(api, leadToken, orgId, principal.id, 'ORG_ADMIN');
  await ensureProjectMember(api, leadToken, projectId, principal.id, projectRole);
  return { principalId: principal.id, email: user.email, displayName: user.name };
}

async function ensureOrgRole(api, token, orgId, principalId, roleKey) {
  const members = await api.get(`/organizations/${orgId}/members`, { token });
  const member = members.find(
    (item) => item.principalId === principalId && item.status === 'ACTIVE',
  );
  if (!member) {
    await api.post(`/organizations/${orgId}/members`, { principalId, roleKey }, { token });
  } else if (member.roleKey !== roleKey) {
    await api.patch(`/organizations/${orgId}/members/${principalId}`, { roleKey }, { token });
  }
}

async function ensureProjectMember(api, token, projectId, principalId, roleKey) {
  const members = await api.get(`/projects/${projectId}/members`, { token });
  const member = members.find(
    (item) => item.principalId === principalId && item.status === 'ACTIVE',
  );
  if (!member) {
    await api.post(`/projects/${projectId}/members`, { principalId, roleKey }, { token });
  } else if (member.roleKey !== roleKey) {
    await api.patch(`/projects/${projectId}/members/${principalId}`, { roleKey }, { token });
  }
}

async function ensureAgent(api, leadToken, orgId, projectId, name, runtimeType, existing) {
  if (existing?.principalId && existing?.credentialId && existing?.secret) return existing;
  const created = await api.post(
    `/organizations/${orgId}/principals`,
    {
      kind: 'AGENT',
      displayName: name,
      agentName: name,
      runtimeType,
      version: '1.0.0',
    },
    { token: leadToken },
  );
  await ensureProjectMember(api, leadToken, projectId, created.principal.id, 'PROJECT_MEMBER');
  return {
    principalId: created.principal.id,
    credentialId: created.credential.credentialId,
    secret: created.credential.secret,
    runtimeType,
    agentName: name,
  };
}

async function ensureConversation(api, leadToken, projectId, memberPrincipalIds, existing) {
  if (existing) return existing;
  const created = await api.post(
    `/projects/${projectId}/conversations`,
    {
      type: 'GROUP',
      title: 'Pilot coordination · checkout sandbox',
      memberPrincipalIds,
    },
    { token: leadToken },
  );
  return created.id;
}

async function ensureChannel(api, leadToken, projectId, existing) {
  if (existing) return existing;
  const created = await api.post(
    `/projects/${projectId}/channels`,
    {
      type: 'ANNOUNCEMENT',
      slug: 'pilot-announcements',
      name: 'Pilot Announcements',
      description: 'Local Phase 7 pilot announcements (synthetic data)',
    },
    { token: leadToken },
  );
  return created.id;
}

async function ensureProject(api, leadToken, orgId, slug, name, existingId) {
  if (existingId) return existingId;
  const projects = await api.get(`/organizations/${orgId}/projects`, { token: leadToken });
  const found = projects.find((item) => item.slug === slug);
  if (found) return found.id;
  const created = await api.post(
    `/organizations/${orgId}/projects`,
    { slug, name, description: 'Local Phase 7 pilot (synthetic data only)' },
    { token: leadToken },
  );
  return created.id;
}

export async function setupPilot({ log = console.log } = {}) {
  mkdirSync(join(STATE_DIR, 'logs'), { recursive: true });
  mkdirSync(join(STATE_DIR, 'fixture/cases'), { recursive: true });
  const workspace = readJson(WORKSPACE_PATH, {}) ?? {};
  const api = new Api(BASE_URL);
  const login = await api.login(PILOT_USERS.lead.email, PILOT_USERS.lead.password);
  const leadToken = login.accessToken;
  api.setToken(leadToken);
  workspace.users = workspace.users ?? {};
  workspace.users.lead = {
    principalId: login.principal.id,
    email: PILOT_USERS.lead.email,
    displayName: PILOT_USERS.lead.name,
  };

  // Organization + main pilot project.
  const orgs = await api.get('/organizations', { token: leadToken });
  const org = orgs.find((item) => item.slug === 'pilot-sandbox') ?? orgs[0];
  if (!org)
    throw new Error('pilot-sandbox organization not found; bootstrap the environment first');
  workspace.org = { id: org.id, slug: org.slug };
  workspace.project = {
    id: await ensureProject(
      api,
      leadToken,
      org.id,
      'pilot-checkout',
      'Pilot · Checkout Sandbox',
      workspace.project?.id,
    ),
    slug: 'pilot-checkout',
  };
  const projectId = workspace.project.id;

  // Baseline / probe projects isolate non-pilot KPI denominators.
  workspace.baselineProject = {
    id: await ensureProject(
      api,
      leadToken,
      org.id,
      'pilot-baseline',
      'Pilot · Manual Baseline',
      workspace.baselineProject?.id,
    ),
    slug: 'pilot-baseline',
  };
  workspace.probeProject = {
    id: await ensureProject(
      api,
      leadToken,
      org.id,
      'pilot-probes',
      'Pilot · Security Probes',
      workspace.probeProject?.id,
    ),
    slug: 'pilot-probes',
  };

  // Humans: reviewer (PROJECT_ADMIN, approver) and auditor (ORG_ADMIN + PROJECT_VIEWER).
  workspace.users.reviewer = await ensureHuman(
    api,
    leadToken,
    org.id,
    PILOT_USERS.reviewer,
    workspace.users.reviewer,
    projectId,
    'PROJECT_ADMIN',
  );
  workspace.users.auditor = await ensureHuman(
    api,
    leadToken,
    org.id,
    PILOT_USERS.auditor,
    workspace.users.auditor,
    projectId,
    'PROJECT_VIEWER',
  );

  // Agents: three different runtimes.
  workspace.agents = workspace.agents ?? {};
  workspace.agents.test = await ensureAgent(
    api,
    leadToken,
    org.id,
    projectId,
    'pilot-test-agent',
    'python-stdlib',
    workspace.agents.test,
  );
  workspace.agents.dev = await ensureAgent(
    api,
    leadToken,
    org.id,
    projectId,
    'pilot-dev-agent',
    'typescript-sdk',
    workspace.agents.dev,
  );
  workspace.agents.verify = await ensureAgent(
    api,
    leadToken,
    org.id,
    projectId,
    'pilot-verify-agent',
    'node-cli',
    workspace.agents.verify,
  );

  // Coordination conversation with all three humans and all three Agents.
  workspace.conversationId = await ensureConversation(
    api,
    leadToken,
    projectId,
    [
      workspace.users.reviewer.principalId,
      workspace.users.auditor.principalId,
      workspace.agents.test.principalId,
      workspace.agents.dev.principalId,
      workspace.agents.verify.principalId,
    ],
    workspace.conversationId,
  );
  workspace.channelId = await ensureChannel(api, leadToken, projectId, workspace.channelId);

  // Synthetic fixtures and registered PRs.
  workspace.cases = workspace.cases ?? {};
  for (const spec of CASES) {
    const existing = workspace.cases[spec.key] ?? {};
    let fixture = existing.fixture;
    if (!fixture || !existsSync(join(fixture.dir, '.git'))) {
      const created = createCaseFixture(spec.key, spec.bug);
      fixture = {
        dir: created.dir,
        baseSha: created.baseSha,
        headSha: created.headSha,
        badHeadSha: created.badHeadSha,
        trigger: created.trigger,
      };
    }
    const registeredHead = spec.useBadFixHead ? fixture.badHeadSha : fixture.headSha;
    await stubPost('/__admin/pulls', {
      repository: PILOT_REPO,
      number: spec.prNumber,
      headSha: registeredHead,
      baseRef: 'main',
      baseSha: fixture.baseSha,
    });
    workspace.cases[spec.key] = {
      ...spec,
      ...existing,
      fixture,
      prNumber: spec.prNumber,
    };
  }
  workspace.setupAt = workspace.setupAt ?? new Date().toISOString();
  saveWorkspace(workspace);
  log(
    JSON.stringify(
      {
        ok: true,
        orgId: workspace.org.id,
        projectId,
        conversationId: workspace.conversationId,
        channelId: workspace.channelId,
        users: Object.fromEntries(
          Object.entries(workspace.users).map(([key, value]) => [key, value.principalId]),
        ),
        agents: Object.fromEntries(
          Object.entries(workspace.agents).map(([key, value]) => [
            key,
            { principalId: value.principalId, runtimeType: value.runtimeType },
          ]),
        ),
        cases: Object.keys(workspace.cases),
        workspacePath: WORKSPACE_PATH,
      },
      null,
      2,
    ),
  );
  return workspace;
}

if (process.argv[1] && process.argv[1].endsWith('setup.mjs')) {
  setupPilot().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}

export { WORKSPACE_PATH, ensureOrgRole, ensureProjectMember, stubPost };
