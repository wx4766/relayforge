/**
 * Pure evaluation helpers for the Phase 7 real-pilot preflight (E1-E7).
 * Kept free of I/O so each gate can be unit-tested with fixture payloads.
 */

export const PRODUCTION_REPO = 'wx4766/relayforge';

export function normalizeList(body) {
  if (Array.isArray(body)) return body;
  if (body && Array.isArray(body.items)) return body.items;
  return [];
}

export function evaluateE1({ origin, status, hsts, error, allowSelfSigned, tlsPolicy = null }) {
  const policy =
    tlsPolicy ??
    (allowSelfSigned
      ? 'self-signed allowed for local dry run only'
      : 'strict certificate verification');
  if (error) {
    return {
      id: 'E1',
      name: '主机 / 域名 / TLS / HSTS',
      status: 'FAIL',
      detail: `HTTPS/TLS 探测失败：${error}`,
      evidence: { origin, tlsPolicy: policy },
    };
  }
  const ok = status === 200 && Boolean(hsts);
  return {
    id: 'E1',
    name: '主机 / 域名 / TLS / HSTS',
    status: ok ? 'PASS' : 'FAIL',
    detail: ok
      ? `HTTPS ${origin} 可达，状态码 ${status}，HSTS 已启用`
      : `HTTPS 探测异常：status=${status}，HSTS=${hsts ?? '缺失'}`,
    evidence: { origin, status, hsts: hsts ?? null, tlsPolicy: policy },
  };
}

export function evaluateE2({ status, body, error }) {
  if (error) {
    return {
      id: 'E2',
      name: '真实 S3 兼容对象存储（Versioning）',
      status: 'FAIL',
      detail: `健康检查失败：${error}`,
      evidence: null,
    };
  }
  const storage = body?.dependencies?.objectStorage ?? body?.objectStorage;
  const ok =
    status === 200 &&
    ['ok', 'healthy'].includes(storage?.status) &&
    storage?.versioning === 'Enabled';
  return {
    id: 'E2',
    name: '真实 S3 兼容对象存储（Versioning）',
    status: ok ? 'PASS' : 'FAIL',
    detail: ok
      ? '对象存储 health=ok 且 versioning=Enabled'
      : `对象存储不可用或未启用 Versioning（status=${status}，objectStorage=${storage?.status ?? 'missing'}，versioning=${storage?.versioning ?? 'missing'}）`,
    evidence: { status, objectStorage: storage ?? null },
  };
}

export function evaluateE3({
  env,
  repo,
  githubStatus,
  profile = 'standard',
  githubDisabledAck = false,
}) {
  const repoValue = repo || env?.PILOT_REPO || null;
  if (profile === 'intranet' && githubDisabledAck) {
    if (githubStatus === 'disabled') {
      return {
        id: 'E3',
        name: 'GitHub 接入（内网模式：显式禁用自动合并回写）',
        status: 'PASS',
        detail: `已由执行者确认不使用 GitHub 集成（--github-disabled-ack），部署报告 github=disabled；补丁审批停留在平台内，不发布 commit status、不自动合并，合并需在受控沙箱仓库人工执行并留痕${repoValue ? `；目标仓库标识 ${repoValue}` : ''}`,
        evidence: {
          mode: 'disabled',
          configuredKeys: [],
          missingKeys: [],
          repo: repoValue,
          githubDependencyStatus: 'disabled',
          githubDisabledAck: true,
          manualMergeAcknowledged: true,
          webhookEndpoint: null,
        },
      };
    }
    return {
      id: 'E3',
      name: 'GitHub 接入（内网模式：显式禁用自动合并回写）',
      status: 'FAIL',
      detail: `--github-disabled-ack 仅在部署报告 github=disabled 时有效（当前 github=${githubStatus ?? 'missing'}）；请移除该参数走 enabled 模式，或从部署移除 GitHub 凭据与 allowlist`,
      evidence: {
        mode: 'disabled',
        repo: repoValue,
        githubDependencyStatus: githubStatus ?? null,
        githubDisabledAck: true,
        manualMergeAcknowledged: false,
        webhookEndpoint: null,
      },
    };
  }
  const required = ['GITHUB_TOKEN', 'GITHUB_WEBHOOK_SECRET', 'PILOT_REPO', 'CONSOLE_BASE_URL'];
  const missingKeys = required.filter((key) => !env?.[key]);
  const repoConfigured = Boolean(repo || env?.PILOT_REPO);
  if (!repoConfigured) missingKeys.push('--repo');
  if (missingKeys.length > 0) {
    const suffix =
      profile === 'intranet'
        ? '；若内网无法接入 GitHub，可由责任人确认后传入 --github-disabled-ack（部署须报告 github=disabled）'
        : '';
    return {
      id: 'E3',
      name: 'GitHub 接入凭据 / 公网 Webhook / 沙箱仓库',
      status: 'MANUAL',
      detail: `需在预检环境配置 ${missingKeys.join(', ')}，并在 GitHub 侧确认 Webhook 与分支保护${suffix}`,
      evidence: {
        configuredKeys: required.filter((key) => Boolean(env?.[key])),
        missingKeys,
        repo: repo || env?.PILOT_REPO || null,
        githubDependencyStatus: githubStatus ?? null,
      },
    };
  }
  const webhookEndpoint = `${new URL(env.CONSOLE_BASE_URL).origin}/api/v1/integrations/github/webhook`;
  const ok = githubStatus === 'ok';
  return {
    id: 'E3',
    name: 'GitHub 接入凭据 / 公网 Webhook / 沙箱仓库',
    status: ok ? 'PASS' : 'FAIL',
    detail: ok
      ? `凭据已配置且 /health/dependencies 报告 github=ok；目标仓库 ${repo || env.PILOT_REPO}`
      : `凭据已配置但部署 /health/dependencies 报告 github=${githubStatus ?? 'missing'}；请核对部署环境凭据、allowlist 与出站网络`,
    evidence: {
      configuredKeys: required.filter((key) => Boolean(env?.[key])),
      missingKeys: [],
      repo: repo || env?.PILOT_REPO,
      githubDependencyStatus: githubStatus ?? null,
      webhookEndpoint,
    },
  };
}

export function evaluateE4({
  repo,
  sandboxAck,
  productionRepo = PRODUCTION_REPO,
  profile = 'standard',
}) {
  const target = repo || '';
  const name =
    profile === 'intranet'
      ? '受控沙箱仓库（与生产隔离、受控写入）'
      : '受控沙箱仓库（与生产代码隔离、开启分支保护）';
  if (!target || target === productionRepo) {
    return {
      id: 'E4',
      name,
      status: 'FAIL',
      detail: '需指定独立于生产仓库的沙箱仓库，并确认分支保护与参与者白名单',
      evidence: { repo: target || null, productionRepo, sandboxAck: Boolean(sandboxAck) },
    };
  }
  const passDetail =
    profile === 'intranet'
      ? `目标为独立沙箱仓库 ${target}；已由执行者确认访问控制与参与者白名单（--sandbox-ack）`
      : `目标为独立仓库 ${target}；已由执行者确认分支保护与参与者白名单（--sandbox-ack）`;
  return {
    id: 'E4',
    name,
    status: sandboxAck ? 'PASS' : 'MANUAL',
    detail: sandboxAck
      ? passDetail
      : `目标为独立仓库 ${target}；请人工确认分支保护与参与者白名单后传入 --sandbox-ack`,
    evidence: { repo: target, productionRepo, sandboxAck: Boolean(sandboxAck) },
  };
}

export function evaluateE5({ members, agents, error }) {
  if (error) {
    return {
      id: 'E5',
      name: '参与者（2–5 人类 / 2–4 异构 Agent）',
      status: 'FAIL',
      detail: `读取成员/Agent 失败：${error}`,
      evidence: null,
    };
  }
  const humans = normalizeList(members).filter(
    (item) =>
      item?.status !== 'REVOKED' &&
      item?.principal?.kind === 'HUMAN' &&
      (item?.principal?.status ?? 'ACTIVE') === 'ACTIVE',
  );
  const activeAgents = normalizeList(agents).filter(
    (item) => (item?.status ?? 'ACTIVE') === 'ACTIVE' && item?.principal?.kind !== 'HUMAN',
  );
  const runtimes = [
    ...new Set(activeAgents.map((item) => item?.runtimeType).filter(Boolean)),
  ].sort();
  const ok =
    humans.length >= 2 &&
    humans.length <= 5 &&
    activeAgents.length >= 2 &&
    activeAgents.length <= 4 &&
    runtimes.length >= 2;
  return {
    id: 'E5',
    name: '参与者（2–5 人类 / 2–4 异构 Agent）',
    status: ok ? 'PASS' : 'FAIL',
    detail: `人类=${humans.length}，Agent=${activeAgents.length}，Runtime=${runtimes.join(' / ') || '未知'}`,
    evidence: { humans: humans.length, agents: activeAgents.length, runtimes },
  };
}

export function evaluateE6({ complianceAck }) {
  return {
    id: 'E6',
    name: '数据合规确认（仅沙箱仓库与合成/脱敏数据）',
    status: complianceAck ? 'PASS' : 'MANUAL',
    detail: complianceAck
      ? '已由执行者以 --compliance-ack 声明；仍需责任人在试点计划 §3 留痕确认'
      : '需人类确认并传入 --compliance-ack：不引入生产数据与真实客户信息',
    evidence: { humanAcknowledged: Boolean(complianceAck) },
  };
}

export function evaluateE7({ agents, error }) {
  if (error) {
    return {
      id: 'E7',
      name: 'Agent 出站运行环境与心跳',
      status: 'FAIL',
      detail: `读取 Agent presence 失败：${error}`,
      evidence: null,
    };
  }
  const list = normalizeList(agents).filter(
    (item) => (item?.status ?? 'ACTIVE') === 'ACTIVE' && item?.principal?.kind !== 'HUMAN',
  );
  const online = list.filter((item) => item?.presence?.online === true);
  const ok = list.length >= 2 && online.length === list.length;
  return {
    id: 'E7',
    name: 'Agent 出站运行环境与心跳',
    status: ok ? 'PASS' : 'FAIL',
    detail: `在线 Agent=${online.length}/${list.length}（在线窗口 = 心跳间隔 × 2）；运行时应仅出站轮询，无入站监听端口`,
    evidence: { online: online.length, total: list.length },
  };
}

export function summarize(checks) {
  const pass = checks.filter((item) => item.status === 'PASS').length;
  const manual = checks.filter((item) => item.status === 'MANUAL').length;
  const fail = checks.filter((item) => item.status === 'FAIL').length;
  return { pass, manual, fail, readyToStart: fail === 0 && manual === 0 };
}
