import { describe, expect, it } from 'vitest';
import {
  evaluateE1,
  evaluateE2,
  evaluateE3,
  evaluateE4,
  evaluateE5,
  evaluateE6,
  evaluateE7,
  normalizeList,
  summarize,
} from '../../scripts/pilot/preflight-core.mjs';

const human = (id: string, status = 'ACTIVE') => ({
  principalId: id,
  status: 'ACTIVE',
  principal: { id, kind: 'HUMAN', status },
});
const agent = (id: string, runtimeType: string, online = true, status = 'ACTIVE') => ({
  id,
  status,
  runtimeType,
  presence: { online },
});

describe('Phase 7 preflight core evaluation (E1-E7)', () => {
  it('E1 requires HTTPS 200 and HSTS and records the TLS policy', () => {
    const ok = evaluateE1({
      origin: 'https://pilot.example.com',
      status: 200,
      hsts: 'max-age=31536000',
      allowSelfSigned: false,
    });
    expect(ok.status).toBe('PASS');
    expect(ok.evidence).toMatchObject({ tlsPolicy: 'strict certificate verification' });

    const missingHsts = evaluateE1({
      origin: 'https://pilot.example.com',
      status: 200,
      hsts: null,
      allowSelfSigned: false,
    });
    expect(missingHsts.status).toBe('FAIL');

    const tlsError = evaluateE1({
      origin: 'https://pilot.example.com',
      error: 'self-signed certificate',
      allowSelfSigned: false,
    });
    expect(tlsError.status).toBe('FAIL');
    expect(tlsError.detail).toContain('self-signed');

    const intranetPolicy = evaluateE1({
      origin: 'https://pilot.intranet',
      status: 200,
      hsts: 'max-age=31536000',
      allowSelfSigned: true,
      tlsPolicy: 'self-signed accepted for intranet pilot (explicit --tls-self-signed-ack)',
    });
    expect(intranetPolicy.status).toBe('PASS');
    expect(intranetPolicy.evidence).toMatchObject({
      tlsPolicy: 'self-signed accepted for intranet pilot (explicit --tls-self-signed-ack)',
    });
  });

  it('E2 reads dependencies.objectStorage and requires versioning Enabled', () => {
    const ok = evaluateE2({
      status: 200,
      body: {
        dependencies: {
          objectStorage: { status: 'ok', versioning: 'Enabled' },
        },
      },
    });
    expect(ok.status).toBe('PASS');
    expect(ok.evidence).toMatchObject({ objectStorage: { versioning: 'Enabled' } });

    const notVersioned = evaluateE2({
      status: 200,
      body: { dependencies: { objectStorage: { status: 'ok' } } },
    });
    expect(notVersioned.status).toBe('FAIL');
    expect(notVersioned.detail).toContain('versioning=missing');

    const error = evaluateE2({ error: 'connect ECONNREFUSED' });
    expect(error.status).toBe('FAIL');
  });

  it('E3 keeps credential checks MANUAL when unset and fails when deployment reports GitHub unhealthy', () => {
    const manual = evaluateE3({ env: {}, repo: '', githubStatus: 'disabled' });
    expect(manual.status).toBe('MANUAL');
    expect(manual.evidence.missingKeys).toEqual(
      expect.arrayContaining(['GITHUB_TOKEN', 'PILOT_REPO', '--repo']),
    );

    const env = {
      GITHUB_TOKEN: 'test-token-value',
      GITHUB_WEBHOOK_SECRET: 'test-webhook-secret',
      PILOT_REPO: 'sandbox/repo',
      CONSOLE_BASE_URL: 'https://pilot.example.com',
    };
    const pass = evaluateE3({ env, repo: 'sandbox/repo', githubStatus: 'ok' });
    expect(pass.status).toBe('PASS');
    expect(pass.evidence.webhookEndpoint).toBe(
      'https://pilot.example.com/api/v1/integrations/github/webhook',
    );

    const fail = evaluateE3({ env, repo: 'sandbox/repo', githubStatus: 'disabled' });
    expect(fail.status).toBe('FAIL');
    expect(fail.detail).toContain('github=disabled');
  });

  it('E3 intranet profile accepts explicitly disabled GitHub only when deployment reports disabled', () => {
    const env = {};
    const disabledWithoutAck = evaluateE3({
      env,
      repo: 'org/sandbox-repo',
      githubStatus: 'disabled',
      profile: 'intranet',
    });
    expect(disabledWithoutAck.status).toBe('MANUAL');
    expect(disabledWithoutAck.detail).toContain('--github-disabled-ack');

    const disabledWithAck = evaluateE3({
      env,
      repo: 'org/sandbox-repo',
      githubStatus: 'disabled',
      profile: 'intranet',
      githubDisabledAck: true,
    });
    expect(disabledWithAck.status).toBe('PASS');
    expect(disabledWithAck.evidence).toMatchObject({
      mode: 'disabled',
      githubDisabledAck: true,
      manualMergeAcknowledged: true,
      repo: 'org/sandbox-repo',
    });

    const stillEnabled = evaluateE3({
      env,
      repo: 'org/sandbox-repo',
      githubStatus: 'ok',
      profile: 'intranet',
      githubDisabledAck: true,
    });
    expect(stillEnabled.status).toBe('FAIL');
    expect(stillEnabled.detail).toContain('github=ok');

    // The standard profile never accepts the intranet disabled shortcut.
    const standardWithAck = evaluateE3({
      env,
      repo: 'org/sandbox-repo',
      githubStatus: 'disabled',
      profile: 'standard',
      githubDisabledAck: true,
    });
    expect(standardWithAck.status).toBe('MANUAL');
  });

  it('E4 rejects the production repository and requires explicit sandbox acknowledgement', () => {
    expect(evaluateE4({ repo: 'wx4766/relayforge', sandboxAck: true }).status).toBe('FAIL');
    expect(evaluateE4({ repo: '', sandboxAck: true }).status).toBe('FAIL');
    expect(evaluateE4({ repo: 'org/sandbox-repo', sandboxAck: false }).status).toBe('MANUAL');
    expect(evaluateE4({ repo: 'org/sandbox-repo', sandboxAck: true }).status).toBe('PASS');
    const intranet = evaluateE4({
      repo: 'org/sandbox-repo',
      sandboxAck: true,
      profile: 'intranet',
    });
    expect(intranet.status).toBe('PASS');
    expect(intranet.name).toContain('与生产隔离');
    expect(intranet.detail).toContain('访问控制');
  });

  it('E5 counts active human members and active agents with at least two runtimes', () => {
    const pass = evaluateE5({
      members: [
        human('h1'),
        human('h2'),
        human('h3', 'DISABLED'),
        { ...human('a1'), principal: { kind: 'AGENT' } },
      ],
      agents: [agent('a1', 'typescript-sdk'), agent('a2', 'python-stdlib')],
    });
    expect(pass.status).toBe('PASS');
    expect(pass.evidence).toMatchObject({
      humans: 2,
      agents: 2,
      runtimes: ['python-stdlib', 'typescript-sdk'],
    });

    const tooFewHumans = evaluateE5({
      members: [human('h1')],
      agents: [agent('a1', 'typescript-sdk'), agent('a2', 'python-stdlib')],
    });
    expect(tooFewHumans.status).toBe('FAIL');

    const sameRuntime = evaluateE5({
      members: [human('h1'), human('h2')],
      agents: [agent('a1', 'typescript-sdk'), agent('a2', 'typescript-sdk')],
    });
    expect(sameRuntime.status).toBe('FAIL');

    const suspended = evaluateE5({
      members: [human('h1'), human('h2')],
      agents: [
        agent('a1', 'typescript-sdk'),
        agent('a2', 'python-stdlib', true, 'SUSPENDED'),
        agent('a3', 'node-cli'),
      ],
    });
    expect(suspended.status).toBe('PASS');
    expect(suspended.evidence.agents).toBe(2);

    expect(evaluateE5({ error: 'boom' }).status).toBe('FAIL');
  });

  it('E6 is never auto-certified without --compliance-ack', () => {
    expect(evaluateE6({ complianceAck: false }).status).toBe('MANUAL');
    expect(evaluateE6({ complianceAck: true }).status).toBe('PASS');
  });

  it('E7 requires at least two active agents and all of them online', () => {
    expect(evaluateE7({ agents: [agent('a1', 'x'), agent('a2', 'y')] }).status).toBe('PASS');
    const oneOffline = evaluateE7({ agents: [agent('a1', 'x'), agent('a2', 'y', false)] });
    expect(oneOffline.status).toBe('FAIL');
    expect(oneOffline.detail).toContain('在线 Agent=1/2');
    const ignoredSuspended = evaluateE7({
      agents: [agent('a1', 'x'), agent('a2', 'y', false, 'SUSPENDED'), agent('a3', 'z')],
    });
    expect(ignoredSuspended.status).toBe('PASS');
    expect(evaluateE7({ error: 'boom' }).status).toBe('FAIL');
  });

  it('normalizes list responses and summarizes readiness', () => {
    expect(normalizeList([{ id: 1 }])).toEqual([{ id: 1 }]);
    expect(normalizeList({ items: [{ id: 2 }] })).toEqual([{ id: 2 }]);
    expect(normalizeList(null)).toEqual([]);
    const summary = summarize([{ status: 'PASS' }, { status: 'MANUAL' }, { status: 'FAIL' }]);
    expect(summary).toEqual({ pass: 1, manual: 1, fail: 1, readyToStart: false });
  });
});
