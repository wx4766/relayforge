#!/usr/bin/env node
/**
 * Pilot-D Development Agent — TypeScript/Node runtime built on @relayforge/ack-sdk.
 *
 * Runtime identity: `typescript-sdk` (heterogeneous Agent #2 of 3).
 * Outbound-only: polls its durable inbox through AckConnector, accepts HANDOFF
 * from the triage Agent, holds a fenced execution lease on the WorkItem, asks
 * for supplementary evidence when the directive requires it, uploads a real
 * unified-diff PatchProposal built from the synthetic fixture repository,
 * reacts to independent verification results (rework on FAILED), requests a
 * human merge authorization and closes the WorkItem after the governed outcome.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { AckConnector } from '../../../packages/ack-sdk/dist/index.js';
import { Api, sleep } from '../lib/client.mjs';
import { BASE_URL, GITHUB_STUB_URL, PILOT_REPO, STATE_DIR } from '../lib/config.mjs';

const credentialId = process.env.PILOT_CREDENTIAL_ID;
const secret = process.env.PILOT_AGENT_SECRET;
const pollIntervalMs = Number(process.env.PILOT_POLL_INTERVAL_MS ?? 250);
const PROJECT_ID = process.env.PILOT_PROJECT_ID;

const api = new Api(BASE_URL);
let token = null;
let tokenExpiresAt = 0;

function log(message, fields = {}) {
  console.log(
    JSON.stringify({ at: new Date().toISOString(), agent: 'pilot-dev-agent', message, ...fields }),
  );
}

function readWorkspace() {
  try {
    return JSON.parse(readFileSync(join(STATE_DIR, 'workspace.json'), 'utf8'));
  } catch {
    return { cases: {} };
  }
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

async function domain(method, path, body, idempotencyKey, expect) {
  await ensureToken();
  try {
    const result = await api.request(method, path, {
      body,
      idempotencyKey,
      expect,
    });
    return result.body;
  } catch (error) {
    if (error.status === 401) {
      await ensureToken(true);
      const result = await api.request(method, path, { body, idempotencyKey, expect });
      return result.body;
    }
    throw error;
  }
}

function git(dir, args) {
  return execFileSync('git', ['-C', dir, ...args], {
    encoding: 'utf8',
    maxBuffer: 10 * 1024 * 1024,
  });
}

function parseHandoff(text) {
  if (typeof text !== 'string' || !text.startsWith('HANDOFF ')) return null;
  const fields = {};
  for (const tokenPart of text.slice('HANDOFF '.length).trim().split(/\s+/)) {
    const index = tokenPart.indexOf('=');
    if (index > 0) fields[tokenPart.slice(0, index)] = tokenPart.slice(index + 1);
  }
  return fields.case ? fields : null;
}

class DevAgent {
  constructor() {
    this.connector = new AckConnector({
      baseUrl: BASE_URL,
      credentialId,
      secret,
      requestTimeoutMs: 15_000,
    });
    this.tasks = new Map();
  }

  async setup() {
    await this.connector.connect();
    await ensureToken();
    try {
      await domain('PATCH', '/agents/me/registration', {
        heartbeatIntervalSeconds: 5,
        capabilities: [
          { key: 'patch-authoring', description: 'Produces PatchProposals with unified diffs' },
          { key: 'work-execution', description: 'Holds fenced WorkItem execution leases' },
        ],
      });
    } catch (error) {
      log('registration update skipped', { error: String(error).slice(0, 200) });
    }
    log('started', { baseUrl: BASE_URL, projectId: PROJECT_ID });
  }

  taskForCase(caseKey) {
    return [...this.tasks.values()].find((task) => task.caseKey === caseKey);
  }

  async notify(task, text) {
    await this.connector.sendMessage(
      { projectId: task.projectId, conversationId: task.conversationId },
      { intent: 'NOTIFY', payload: { text }, correlationId: task.defectCaseId },
      {
        idempotencyKey: `dev-note-${task.caseKey}-${createHash('sha1').update(text).digest('hex').slice(0, 10)}`,
      },
    );
  }

  async handleHandoff(message) {
    const fields = parseHandoff(message.payload?.text);
    if (!fields) return;
    const { case: caseKey, defect: defectCaseId, work_item: workItemId, bug, mode } = fields;
    if (!caseKey || !defectCaseId) return;
    if (this.taskForCase(caseKey)) return;
    const task = {
      caseKey,
      defectCaseId,
      workItemId,
      bug,
      mode,
      needEvidence: fields['need-evidence'] === '1',
      projectId: message.projectId,
      conversationId: message.conversationId,
      handoffMessageId: message.id,
      phase: 'init',
      attempt: 0,
      busy: false,
      done: false,
      executionId: null,
      fencingToken: null,
      lastRenewAt: 0,
      patchId: null,
      patchHeadSha: null,
      decisionId: null,
      snapshotHash: null,
      supplementaryEvidence: false,
      nextPollAt: 0,
    };
    this.tasks.set(caseKey, task);
    try {
      await api.request('POST', `/projects/${message.projectId}/messages/${message.id}/replies`, {
        token,
        body: {
          intent: 'RESPONSE',
          payload: {
            text: `Handoff accepted by pilot-dev-agent for ${caseKey} (work item ${workItemId}).`,
          },
          correlationId: defectCaseId,
        },
        idempotencyKey: `dev-handoff-accept-${caseKey}`,
        expect: [200, 201],
      });
    } catch (error) {
      log('handoff reply failed', { caseKey, error: String(error).slice(0, 300) });
    }
    log('handoff accepted', { caseKey, defectCaseId, workItemId, mode, bug });
  }

  async handleMessage(entry) {
    const message = entry.message ?? {};
    if (message.senderPrincipalId === process.env.PILOT_AGENT_PRINCIPAL_ID) return;
    if (message.intent === 'HANDOFF') {
      await this.handleHandoff(message);
      return;
    }
    if (
      message.schema === 'relayforge.engineering.defect.evidence.submitted' &&
      typeof message.payload?.defectCaseId === 'string'
    ) {
      const task = [...this.tasks.values()].find(
        (item) => item.defectCaseId === message.payload.defectCaseId,
      );
      if (task && task.phase === 'awaiting-evidence') {
        const summary = String(message.payload.summary ?? '');
        if (/requested evidence/i.test(summary)) {
          task.supplementaryEvidence = true;
          log('supplementary evidence received', { caseKey: task.caseKey });
        }
      }
    }
  }

  async startExecution(task) {
    if (task.executionId) return;
    const execution = await domain(
      'POST',
      `/projects/${task.projectId}/work-items/${task.workItemId}/executions`,
      { leaseTtlSeconds: 300 },
      `dev-exec-${task.caseKey}`,
    );
    task.executionId = execution.id;
    task.fencingToken = execution.lease?.fencingToken ?? execution.fencingToken;
    task.lastRenewAt = Date.now();
    log('execution lease acquired', {
      caseKey: task.caseKey,
      executionId: task.executionId,
      fencingToken: task.fencingToken,
    });
  }

  async fetchDefect(task) {
    return domain('GET', `/projects/${task.projectId}/defect-cases/${task.defectCaseId}`);
  }

  async requestEvidence(task) {
    await domain('POST', `/projects/${task.projectId}/defect-cases/${task.defectCaseId}/status`, {
      status: 'NEED_MORE_EVIDENCE',
      note: 'development needs request trace before patch authoring',
    });
    await this.connector.sendMessage(
      { projectId: task.projectId, conversationId: task.conversationId },
      {
        intent: 'REQUEST',
        schema: 'relayforge.engineering.defect.evidence.request',
        schemaVersion: '1.0',
        payload: {
          defectCaseId: task.defectCaseId,
          requestedEvidence: ['request-trace', 'session-context'],
          reason: 'Initial evidence lacks the failing request trace needed to author a safe patch',
        },
        correlationId: task.defectCaseId,
      },
      { idempotencyKey: `dev-evidence-request-${task.caseKey}` },
    );
    task.evidenceRequestedAt = Date.now();
    task.phase = 'awaiting-evidence';
    log('evidence requested', { caseKey: task.caseKey });
  }

  async begin(task) {
    const defect = await this.fetchDefect(task);
    if (task.mode === 'NOT_A_DEFECT' || task.mode === 'DUPLICATE') {
      // Wait until a human has recorded the definitive verdict so the analysis
      // notification is anchored on a real classification.
      if (!defect.classification) return;
      const text =
        task.mode === 'NOT_A_DEFECT'
          ? `Analysis complete for ${task.caseKey}: expected validation response, not a product defect. No patch proposed.`
          : `Analysis complete for ${task.caseKey}: duplicate of P-001 (same checkout null-order defect). No new patch proposed.`;
      await domain(
        'PATCH',
        `/projects/${task.projectId}/work-items/${task.workItemId}`,
        { status: 'CANCELLED' },
        `dev-work-cancel-${task.caseKey}`,
      );
      await this.notify(task, text);
      task.phase = 'done';
      task.done = true;
      log('no-fix analysis complete', { caseKey: task.caseKey, mode: task.mode });
      return;
    }
    if (task.needEvidence && !task.evidenceRequestedAt) {
      // Evidence must be requested while the case is still INVESTIGATING:
      // CONFIRMED is terminal and cannot transition to NEED_MORE_EVIDENCE.
      if (defect.status === 'INVESTIGATING' && !defect.classification) {
        await this.requestEvidence(task);
        return;
      }
      if (defect.status === 'NEED_MORE_EVIDENCE') {
        await this.requestEvidence(task);
        return;
      }
    }
    if (defect.status !== 'CONFIRMED') return;
    await this.startExecution(task);
    await this.createPatch(task, 1);
  }

  async createPatch(task, attempt) {
    const fixtureDir = join(STATE_DIR, 'fixture/cases', task.caseKey);
    if (!existsSync(fixtureDir)) throw new Error(`fixture repo missing: ${fixtureDir}`);
    const ref = task.mode === 'CONFIRMED-REWORK' && attempt === 1 ? 'fix-bad' : 'fix';
    const baseCommit = git(fixtureDir, ['rev-parse', 'main']).trim();
    const headSha = git(fixtureDir, ['rev-parse', ref]).trim();
    const diff = git(fixtureDir, ['diff', 'main', ref]);
    const workspace = readWorkspace();
    const prNumber =
      workspace.cases?.[task.caseKey]?.prNumber ??
      100 + Number(task.caseKey.replace(/\D/g, '') || 1);
    const patchArtifact = await api.uploadArtifact(token, task.projectId, {
      name: `pilot-${task.caseKey}-v${attempt}.patch`,
      artifactType: 'relayforge.engineering.patch',
      contentType: 'text/plain',
      bytes: Buffer.from(diff, 'utf8'),
      workItemId: task.workItemId,
    });
    const proposal = await domain(
      'POST',
      `/projects/${task.projectId}/patch-proposals`,
      {
        defectCaseId: task.defectCaseId,
        patchArtifactId: patchArtifact.id,
        repository: PILOT_REPO,
        pullRequestNumber: prNumber,
        targetBranch: 'main',
        baseCommit,
        headSha,
        summary:
          attempt === 1
            ? `Fix ${task.bug}: minimal change with regression tests for ${task.caseKey}`
            : `Rework ${task.bug} (v${attempt}): correct the failed independent verification for ${task.caseKey}`,
        riskNotes:
          attempt === 1
            ? 'Synthetic pilot fixture change scoped to a single module.'
            : 'Supersedes the rejected v1 patch after independent verification failed.',
        ...(attempt > 1 && task.patchId ? { supersedesPatchId: task.patchId } : {}),
      },
      `dev-patch-${task.caseKey}-v${attempt}`,
    );
    task.patchId = proposal.id;
    task.patchHeadSha = headSha;
    task.attempt = attempt;
    task.phase = 'wait-verification';
    task.nextPollAt = 0;
    if (attempt > 1) {
      // Simulate the developer pushing the rework commit to the same PR: the
      // GitHub stub updates the PR head and sends a signed `synchronize` webhook.
      const syncResponse = await fetch(`${GITHUB_STUB_URL}/__admin/pulls/${prNumber}/synchronize`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ repository: PILOT_REPO, headSha }),
      });
      log('pr head synchronized', {
        caseKey: task.caseKey,
        prNumber,
        headSha,
        stubStatus: syncResponse.status,
      });
    }
    await this.connector.sendMessage(
      { projectId: task.projectId, conversationId: task.conversationId },
      {
        intent: 'NOTIFY',
        schema: 'relayforge.engineering.patch.proposed',
        schemaVersion: '1.0',
        payload: {
          patchProposalId: proposal.id,
          defectCaseId: task.defectCaseId,
          repository: PILOT_REPO,
          pullRequestNumber: prNumber,
          summary: proposal.summary,
        },
        correlationId: task.defectCaseId,
      },
      { idempotencyKey: `dev-patch-proposed-${task.caseKey}-v${attempt}` },
    );
    log('patch proposed', {
      caseKey: task.caseKey,
      attempt,
      patchId: proposal.id,
      headSha,
      prNumber,
    });
  }

  async checkVerification(task) {
    if (Date.now() < task.nextPollAt) return;
    task.nextPollAt = Date.now() + 250;
    const detail = await domain(
      'GET',
      `/projects/${task.projectId}/patch-proposals/${task.patchId}`,
    );
    const latest = detail.verifications?.[0];
    if (!latest || latest.status === 'PENDING') return;
    if (latest.status === 'PASSED') {
      log('verification passed', {
        caseKey: task.caseKey,
        patchId: task.patchId,
        attempt: task.attempt,
      });
      task.phase = 'request-merge';
      return;
    }
    if (latest.status === 'FAILED' || latest.status === 'ERROR') {
      log('verification failed', {
        caseKey: task.caseKey,
        patchId: task.patchId,
        attempt: task.attempt,
        status: latest.status,
      });
      if (task.mode === 'CONFIRMED-REWORK' && task.attempt === 1) {
        await this.notify(
          task,
          `Independent verification failed for ${task.caseKey} v1 (${latest.summary ?? latest.status}); preparing a rework patch.`,
        );
        await this.createPatch(task, 2);
        return;
      }
      await this.failTask(task, `verification ${latest.status}`);
    }
  }

  async requestMerge(task) {
    const response = await domain(
      'POST',
      `/projects/${task.projectId}/patch-proposals/${task.patchId}/merge-authorizations`,
      {
        reason: `PILOT ${task.caseKey}: verified patch ready for human merge authorization`,
        expiresInSeconds: 3600,
      },
      `dev-merge-request-${task.caseKey}-v${task.attempt}`,
    );
    task.decisionId = response.decision?.id ?? response.id;
    task.snapshotHash = response.snapshotHash ?? null;
    task.phase = 'awaiting-human';
    task.nextPollAt = 0;
    await this.notify(
      task,
      `Merge authorization ${task.decisionId} requested for ${task.caseKey}; waiting for a human reviewer.`,
    );
    log('merge authorization requested', {
      caseKey: task.caseKey,
      decisionId: task.decisionId,
      snapshotHash: task.snapshotHash,
    });
  }

  async checkDecision(task) {
    if (Date.now() < task.nextPollAt) return;
    task.nextPollAt = Date.now() + 250;
    const detail = await domain(
      'GET',
      `/projects/${task.projectId}/patch-proposals/${task.patchId}`,
    );
    const authorization =
      detail.mergeAuthorizations?.find((item) => item.id === task.decisionId) ??
      detail.mergeAuthorizations?.[0];
    if (!authorization) return;
    if (authorization.status === 'APPROVED') {
      await this.connector.sendMessage(
        { projectId: task.projectId, conversationId: task.conversationId },
        {
          intent: 'NOTIFY',
          schema: 'relayforge.engineering.patch.merge.authorized',
          schemaVersion: '1.0',
          payload: {
            patchProposalId: task.patchId,
            decisionId: task.decisionId,
            snapshotHash: task.snapshotHash ?? '0'.repeat(64),
            headSha: task.patchHeadSha,
          },
          correlationId: task.defectCaseId,
        },
        { idempotencyKey: `dev-merge-authorized-${task.caseKey}` },
      );
      task.phase = 'awaiting-merge';
      task.nextPollAt = 0;
      log('merge authorization approved', { caseKey: task.caseKey, decisionId: task.decisionId });
      return;
    }
    if (authorization.status === 'REJECTED' || authorization.status === 'EXPIRED') {
      log('merge authorization not granted', {
        caseKey: task.caseKey,
        decisionId: task.decisionId,
        status: authorization.status,
      });
      await this.failTask(task, `merge authorization ${authorization.status}`);
    }
  }

  async checkMerged(task) {
    if (Date.now() < task.nextPollAt) return;
    task.nextPollAt = Date.now() + 250;
    const detail = await domain(
      'GET',
      `/projects/${task.projectId}/patch-proposals/${task.patchId}`,
    );
    if (detail.status === 'MERGED') {
      if (task.executionId) {
        await domain(
          'POST',
          `/projects/${task.projectId}/executions/${task.executionId}/complete`,
          {
            fencingToken: task.fencingToken,
            result: { patchProposalId: task.patchId, headSha: task.patchHeadSha, merged: true },
          },
          `dev-exec-complete-${task.caseKey}`,
        );
      }
      await domain(
        'PATCH',
        `/projects/${task.projectId}/work-items/${task.workItemId}`,
        { status: 'DONE' },
        `dev-work-done-${task.caseKey}`,
      );
      await this.notify(
        task,
        `${task.caseKey} merged after human authorization; execution completed and work item marked DONE.`,
      );
      task.done = true;
      task.phase = 'done';
      log('task merged and closed', { caseKey: task.caseKey, patchId: task.patchId });
      return;
    }
    if (
      detail.status === 'MERGED_UNAUTHORIZED' ||
      detail.status === 'WITHDRAWN' ||
      detail.status === 'SUPERSEDED'
    ) {
      await this.failTask(task, `unexpected patch status ${detail.status}`);
    }
  }

  async failTask(task, reason) {
    try {
      if (task.executionId) {
        await domain(
          'POST',
          `/projects/${task.projectId}/executions/${task.executionId}/fail`,
          { fencingToken: task.fencingToken, error: reason },
          `dev-exec-fail-${task.caseKey}`,
        );
      }
      await domain(
        'PATCH',
        `/projects/${task.projectId}/work-items/${task.workItemId}`,
        { status: 'CANCELLED' },
        `dev-work-cancel-${task.caseKey}`,
      );
      await this.notify(
        task,
        `${task.caseKey} closed without merge (${reason}); work item cancelled.`,
      );
    } catch (error) {
      log('failTask failed', { caseKey: task.caseKey, error: String(error).slice(0, 300) });
    }
    task.done = true;
    task.phase = 'done';
    log('task closed without merge', { caseKey: task.caseKey, reason });
  }

  async maybeRenew(task) {
    if (!task.executionId || Date.now() - task.lastRenewAt < 30_000) return;
    try {
      await domain(
        'POST',
        `/projects/${task.projectId}/executions/${task.executionId}/lease/renew`,
        { fencingToken: task.fencingToken, leaseTtlSeconds: 300 },
        `dev-renew-${task.caseKey}-${Math.floor(Date.now() / 30000)}`,
      );
      task.lastRenewAt = Date.now();
    } catch (error) {
      log('lease renew failed', { caseKey: task.caseKey, error: String(error).slice(0, 200) });
    }
  }

  async advance(task) {
    if (task.busy || task.done) return;
    task.busy = true;
    try {
      if (task.phase === 'init') await this.begin(task);
      else if (task.phase === 'awaiting-evidence') {
        // Proceed only once the human has confirmed the case after the
        // supplementary evidence was attached (NEED_MORE_EVIDENCE is not a
        // valid status for patch proposals).
        const defect = await this.fetchDefect(task);
        if (defect.status === 'CONFIRMED') {
          await this.startExecution(task);
          await this.createPatch(task, 1);
        }
      } else if (task.phase === 'wait-verification') await this.checkVerification(task);
      else if (task.phase === 'request-merge') await this.requestMerge(task);
      else if (task.phase === 'awaiting-human') await this.checkDecision(task);
      else if (task.phase === 'awaiting-merge') await this.checkMerged(task);
      if (!task.done) await this.maybeRenew(task);
    } catch (error) {
      log('advance failed', {
        caseKey: task.caseKey,
        phase: task.phase,
        error: error instanceof Error ? error.message : String(error),
      });
    } finally {
      task.busy = false;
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
        for (const task of this.tasks.values()) {
          await this.advance(task);
        }
      } catch (error) {
        log('poll loop error', { error: error instanceof Error ? error.message : String(error) });
      }
      await sleep(pollIntervalMs);
    }
  }
}

new DevAgent().run().catch((error) => {
  console.error(error);
  process.exit(1);
});
