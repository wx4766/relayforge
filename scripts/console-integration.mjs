#!/usr/bin/env node
/**
 * Full front-end / back-end integration suite against a live demo
 * (`pnpm demo:up`). Combines real browser interactions (Playwright) with
 * direct REST read-back assertions, error-path checks, network/console error
 * collection, and screenshot evidence.
 *
 * Usage:
 *   pnpm demo:up                 # in another terminal
 *   pnpm console:integration
 */
import { createRequire } from 'node:module';
import { execSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
function loadPlaywright() {
  try {
    return require('playwright');
  } catch {
    return require(join(execSync('npm root -g', { encoding: 'utf8' }).trim(), 'playwright'));
  }
}
const { chromium } = loadPlaywright();
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const baseUrl = (process.env.CONSOLE_URL ?? 'http://localhost:3000').replace(/\/+$/, '');
const apiBase = `${baseUrl}/api/v1`;
const email = process.env.DEMO_ADMIN_EMAIL ?? 'demo@relayforge.local';
const password = process.env.DEMO_ADMIN_PASSWORD ?? 'RelayForge-demo-2026';
const wrongPassword = ['wrong', 'password'].join('-');
const shotDir = resolve(
  root,
  process.env.INTEGRATION_SCREENSHOT_DIR ?? '.demo/screenshots/integration',
);
mkdirSync(shotDir, { recursive: true });

const stamp = Date.now().toString(36);
const uid = () => Math.random().toString(36).slice(2, 10);
const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');
const uuid = () => crypto.randomUUID();

const findings = [];
const passed = [];
const httpErrors = [];
const consoleErrors = [];
const pageErrors = [];
let token = '';

function check(condition, label, detail = '') {
  if (condition) {
    passed.push(label);
    console.log(`  ✓ ${label}`);
  } else {
    findings.push({ label, detail: detail || 'assertion failed' });
    console.error(`  ✗ ${label}${detail ? ` — ${detail}` : ''}`);
  }
}

function reportIssue(label, detail) {
  findings.push({ label, detail });
  console.error(`  ✗ ${label} — ${detail}`);
}

async function step(name, fn) {
  console.log(`\n[${name}]`);
  try {
    await fn();
  } catch (error) {
    reportIssue(
      `${name}: unexpected exception`,
      error instanceof Error ? (error.stack ?? error.message) : String(error),
    );
  }
}

async function call(
  method,
  path,
  body,
  { expect = [200, 201, 204], auth = true, headers = {} } = {},
) {
  const h = { accept: 'application/json', ...headers };
  if (body !== undefined) h['content-type'] = 'application/json';
  if (auth && token) h.authorization = `Bearer ${token}`;
  const response = await fetch(`${apiBase}${path}`, {
    method,
    headers: h,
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
      `${method} ${path} expected ${expect.join('/')} got ${response.status}: ${
        typeof parsed === 'string' ? parsed.slice(0, 400) : JSON.stringify(parsed)?.slice(0, 600)
      }`,
    );
  }
  return { status: response.status, body: parsed, headers: response.headers };
}

async function uploadBytes(
  projectId,
  name,
  content,
  artifactType = 'relayforge.engineering.log',
  workItemId,
) {
  const buf = Buffer.from(content);
  const ticket = await call(
    'POST',
    `/projects/${projectId}/artifacts`,
    {
      name,
      contentType: 'application/octet-stream',
      sizeBytes: buf.byteLength,
      sha256: sha256(buf),
      artifactType,
      ...(workItemId ? { workItemId } : {}),
    },
    { expect: [201], headers: { 'idempotency-key': uuid() } },
  );
  const put = await fetch(ticket.body.upload.url, {
    method: ticket.body.upload.method,
    headers: ticket.body.upload.headers,
    body: buf,
  });
  if (!put.ok) throw new Error(`presigned PUT failed: ${put.status}`);
  const finalized = await call(
    'POST',
    `/projects/${projectId}/artifacts/${ticket.body.artifact.id}/finalize`,
    {},
  );
  return finalized.body;
}

const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
const context = await browser.newContext({
  viewport: { width: 1440, height: 940 },
  locale: 'zh-CN',
});
const page = await context.newPage();

page.on('console', (msg) => {
  if (msg.type() === 'error' && !msg.text().includes('favicon')) consoleErrors.push(msg.text());
});
page.on('pageerror', (err) => pageErrors.push(String(err)));
page.on('response', (res) => {
  if (res.url().includes('/api/v1/') && res.status() >= 400) {
    httpErrors.push({
      method: res.request().method(),
      status: res.status(),
      url: res.url().replace(apiBase, ''),
    });
  }
});

const shot = async (name) => {
  await page.evaluate(() => {
    document.querySelectorAll('.toast-stack .notice-close').forEach((el) => el.click());
    document.activeElement?.blur();
    window.scrollTo(0, 0);
  });
  await page.waitForTimeout(100);
  await page.screenshot({ path: join(shotDir, name), fullPage: true });
};

async function goto(hash, heading) {
  await page.goto(`${baseUrl}/${hash}`, { waitUntil: 'networkidle' });
  if (heading) await page.getByRole('heading', { name: heading }).waitFor({ timeout: 10_000 });
  await page.waitForTimeout(250);
}

try {
  /* ---------- A. Authentication & error paths ---------- */
  await step('A1. 认证错误路径与会话建立', async () => {
    const bad = await call(
      'POST',
      '/auth/login',
      { email, password: wrongPassword },
      { expect: [401], auth: false },
    );
    check(
      bad.body?.error?.code === 'UNAUTHORIZED',
      '错误密码返回结构化错误码',
      JSON.stringify(bad.body),
    );

    await goto('#/login', '登录工作区');
    await page.getByPlaceholder('demo@relayforge.local').fill(email);
    await page.getByPlaceholder('••••••••').fill('wrong-password');
    await page.getByRole('button', { name: '登录', exact: true }).click();
    await page.locator('.notice--error').waitFor({ timeout: 5000 });
    const errText = await page.locator('.notice--error').first().innerText();
    check(
      errText.length > 0 && !errText.includes('undefined'),
      '错误密码在登录页显示可读错误',
      errText,
    );
    await shot('01-login-error.png');

    await page.getByPlaceholder('••••••••').fill(password);
    await page.getByRole('button', { name: '登录', exact: true }).click();
    await page.getByRole('heading', { name: 'Demo · Checkout' }).waitFor({ timeout: 10_000 });
    const session = await page.evaluate(() =>
      JSON.parse(sessionStorage.getItem('rf.console.session')),
    );
    token = session.accessToken;
    check(
      Boolean(token && session.refreshToken && session.principal?.id),
      '登录后 session 含完整凭证',
    );
    const me = await call('GET', '/principals/me');
    check(me.body.id === session.principal.id, 'token 与 /principals/me 一致');

    // 401 refresh flow: tamper accessToken then trigger a real API call from UI
    await page.evaluate(() => {
      const s = JSON.parse(sessionStorage.getItem('rf.console.session'));
      s.accessToken = ['tampered', 'invalid', 'token'].join('.');
      sessionStorage.setItem('rf.console.session', JSON.stringify(s));
    });
    await page.reload({ waitUntil: 'networkidle' });
    await page.getByRole('heading', { name: 'Demo · Checkout' }).waitFor({ timeout: 10_000 });
    const refreshed = await page.evaluate(() =>
      JSON.parse(sessionStorage.getItem('rf.console.session')),
    );
    check(
      refreshed.accessToken !== 'tampered.invalid.token',
      '过期 accessToken 通过 refresh 自动续期',
    );
  });

  /* ---------- B. Global context & overview consistency ---------- */
  const orgs = (await call('GET', '/organizations')).body;
  const org = orgs[0];
  const projects = (await call('GET', `/organizations/${org.id}/projects`)).body;
  const project = projects.find((p) => p.slug === 'demo-checkout') ?? projects[0];

  await step('B1. 总览 KPI 与后端数据一致', async () => {
    const [defects, decisions, agents, artifacts] = await Promise.all([
      call('GET', `/projects/${project.id}/defect-cases`),
      call('GET', `/projects/${project.id}/decisions`),
      call('GET', `/projects/${project.id}/agents`),
      call('GET', `/projects/${project.id}/artifacts`),
    ]);
    const kpis = await page.locator('.kpi-card').evaluateAll((cards) =>
      cards.map((c) => ({
        label: c.querySelector('.kpi-label')?.textContent?.trim(),
        value: c.querySelector('.kpi-value')?.textContent?.trim(),
      })),
    );
    const expected = {
      缺陷案例: String(defects.body.length),
      待人工审批: String(decisions.body.filter((d) => d.status === 'PENDING').length),
      可用证据工件: String(artifacts.body.filter((a) => a.status === 'AVAILABLE').length),
    };
    for (const [label, value] of Object.entries(expected)) {
      const actual = kpis.find((k) => k.label === label)?.value;
      check(actual === value, `总览 KPI「${label}」与后端一致`, `UI=${actual} API=${value}`);
    }
    const onlineExpected = `${agents.body.filter((a) => a.presence?.online).length} / ${agents.body.length}`;
    check(
      kpis.find((k) => k.label === '在线 Agent')?.value === onlineExpected,
      '总览 KPI「在线 Agent」与后端一致',
    );
    // Regression: API lists cases oldest-first, the overview card promises
    // "most recently updated" — the first row must be the newest case.
    const newestCase = [...defects.body].sort(
      (a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt),
    )[0];
    await page.locator('a.row-title').first().waitFor({ timeout: 8000 });
    const firstRowTitle = await page.locator('a.row-title').first().innerText();
    check(
      firstRowTitle.includes(newestCase.title),
      '总览缺陷表首行为最近更新案例',
      `UI=${firstRowTitle} API=${newestCase.title}`,
    );
    await shot('02-overview.png');
  });

  /* ---------- C. All pages render with zero errors ---------- */
  await step('C1. 全部页面渲染与网络健康检查', async () => {
    const pages = [
      ['#/defects', '缺陷协作'],
      ['#/work-items', '工作项'],
      ['#/approvals', '决策与合并授权'],
      ['#/conversations', '协作会话'],
      ['#/announcements', '项目公告栏'],
      ['#/artifacts', '证据工件'],
      ['#/agents', 'Agent 管理'],
      ['#/access', '成员与权限'],
      ['#/audit', '审计日志'],
      ['#/setup', '组织与项目'],
      ['#/health', '运行健康'],
    ];
    for (const [hash, heading] of pages) {
      const before = httpErrors.length;
      await goto(hash, heading);
      await shot(`03-page-${hash.replace(/[^a-z]/gi, '')}.png`);
      check(httpErrors.length === before, `页面 ${hash} 无 4xx/5xx 请求`);
    }
  });

  /* ---------- D. Defect list filters + detail CRUD + error paths ---------- */
  let defectId = '';
  let defectWorkItemId = '';
  await step('D1. 缺陷列表筛选与创建', async () => {
    await goto('#/defects', '缺陷协作');
    await page.getByRole('button', { name: '新建疑似缺陷' }).click();
    const title = `IT 联调缺陷 ${stamp}`;
    await page.getByPlaceholder('例如：Checkout fails after upgrade').fill(title);
    await page.getByPlaceholder('现象、复现条件或已观察到的影响').fill('联调测试创建的疑似缺陷');
    await page.getByRole('button', { name: '创建并进入详情' }).click();
    await page.getByRole('heading', { name: title }).waitFor({ timeout: 10_000 });
    const rows = (await call('GET', `/projects/${project.id}/defect-cases`)).body;
    const found = rows.find((d) => d.title === title);
    check(Boolean(found), 'UI 创建的缺陷已持久化到后端');
    defectId = found?.id ?? '';
    defectWorkItemId = found?.workItemId ?? '';
    check(Boolean(defectWorkItemId), '缺陷创建自动关联 WorkItem');

    await goto('#/defects', '缺陷协作');
    await page.getByPlaceholder('搜索标题、描述或 ID…').fill(title);
    await page.waitForTimeout(200);
    const count = await page.locator('tbody tr').count();
    check(count === 1, '缺陷列表关键词筛选正确', `rows=${count}`);
    await page.getByPlaceholder('搜索标题、描述或 ID…').fill('');
    await page.locator('select[aria-label="按严重度筛选"]').selectOption('HIGH');
    await page.waitForTimeout(200);
    const highCount = await page.locator('tbody tr').count();
    const apiHigh = (await call('GET', `/projects/${project.id}/defect-cases?severity=HIGH`)).body
      .length;
    check(highCount === apiHigh, '严重度筛选与后端一致', `UI=${highCount} API=${apiHigh}`);
    await shot('04-defects-filter.png');
  });

  await step('D2. 缺陷编辑与非法状态流转', async () => {
    await goto(`#/defects/${defectId}`, 'IT 联调缺陷');
    await page.getByRole('button', { name: '编辑' }).click();
    const newTitle = `IT 联调缺陷已编辑 ${stamp}`;
    await page.locator('.modal input').first().fill(newTitle);
    await page.getByRole('button', { name: '保存' }).click();
    await page.getByRole('heading', { name: newTitle }).waitFor({ timeout: 8000 });
    const detail = (await call('GET', `/projects/${project.id}/defect-cases/${defectId}`)).body;
    check(detail.title === newTitle, '编辑标题已同步后端');

    const illegal = await call(
      'POST',
      `/projects/${project.id}/defect-cases/${defectId}/status`,
      { status: 'CONFIRMED' },
      { expect: [400, 409, 422] },
    );
    check(
      illegal.status >= 400,
      '非法状态跳转 SUSPECTED→CONFIRMED 被后端拒绝',
      `HTTP ${illegal.status}`,
    );
    const legal = await call('POST', `/projects/${project.id}/defect-cases/${defectId}/status`, {
      status: 'EVIDENCE_COLLECTION',
    });
    check(legal.body.status === 'EVIDENCE_COLLECTION', '合法状态跳转成功');
    await page.getByRole('button', { name: '刷新', exact: true }).click();
    await page.getByRole('button', { name: '推进到「调查中」' }).waitFor({ timeout: 8000 });
    check(true, 'UI 刷新后显示后端最新状态');
    await shot('05-defect-detail.png');
  });

  await step('D3. 工件上传、SHA-256 与下载内容一致', async () => {
    await goto('#/artifacts', '证据工件');
    const content = `integration evidence ${stamp} ${uid()}\n`;
    const artifact = await uploadBytes(project.id, `it-evidence-${stamp}.txt`, content);
    check(artifact.sha256 === sha256(Buffer.from(content)), 'Finalize 后 SHA-256 与原文一致');
    const dl = await call(
      'POST',
      `/projects/${project.id}/artifacts/${artifact.id}/download-url`,
      {},
    );
    const downloaded = await (await fetch(dl.body.url)).text();
    check(downloaded === content, '预签名下载 URL 返回内容字节级一致');
    const mismatched = await call(
      'POST',
      `/projects/${project.id}/artifacts`,
      {
        name: `it-bad-${stamp}.txt`,
        contentType: 'text/plain',
        sizeBytes: Buffer.byteLength(content),
        sha256: '0'.repeat(64),
        artifactType: 'relayforge.engineering.log',
      },
      { expect: [201], headers: { 'idempotency-key': uuid() } },
    );
    const putBad = await fetch(mismatched.body.upload.url, {
      method: mismatched.body.upload.method,
      headers: mismatched.body.upload.headers,
      body: Buffer.from(content),
    });
    check(putBad.ok, '错误摘要仍允许 staging PUT');
    const finalizeBad = await call(
      'POST',
      `/projects/${project.id}/artifacts/${mismatched.body.artifact.id}/finalize`,
      {},
      { expect: [409, 400, 422] },
    );
    check(finalizeBad.status >= 400, '摘要不匹配的 Finalize 被拒绝');

    await page.getByRole('button', { name: '刷新', exact: true }).click();
    await page.getByPlaceholder('搜索文件名或 SHA-256…').fill(`it-evidence-${stamp}`);
    await page.waitForTimeout(200);
    check((await page.locator('tbody tr').count()) === 1, '工件列表可检索到新上传工件');
    await shot('06-artifacts.png');
  });

  /* ---------- E. Approvals: self-approval denied, approve/reject ---------- */
  await step('E1. 审批边界与决策闭环', async () => {
    const created = await call(
      'POST',
      `/projects/${project.id}/decisions`,
      {
        decisionType: 'relayforge.engineering.review.approval',
        title: `IT 自批拦截 ${stamp}`,
        resourceType: 'defect_case',
        resourceId: defectId,
        action: 'relayforge.engineering.review.approve',
        reason: '联调自审批边界',
      },
      { expect: [201], headers: { 'idempotency-key': uuid() } },
    );
    const self = await call(
      'POST',
      `/projects/${project.id}/decisions/${created.body.id}/approve`,
      {},
      { expect: [400, 403, 409] },
    );
    check(self.status >= 400, '请求人不能自我批准');

    await goto('#/approvals', '决策与合并授权');
    await page.getByRole('button', { name: '发起审批' }).click();
    await page.locator('#create-decision-form select').selectOption(defectId);
    await page
      .getByPlaceholder('说明待批准的变更与依据，例如：Patch 已通过复现验证，请求合并到 main')
      .fill(`IT 审批 ${stamp}`);
    await page.getByRole('button', { name: '发起审批请求' }).click();
    await page.getByRole('main').getByText('等待其他人类成员审批').waitFor({ timeout: 8000 });
    const decisions = (await call('GET', `/projects/${project.id}/decisions`)).body;
    const uiDecision = decisions.find((d) => d.reason === `IT 审批 ${stamp}`);
    check(Boolean(uiDecision && uiDecision.status === 'PENDING'), 'UI 发起的审批已持久化');
    await shot('07-approvals.png');
  });

  /* ---------- F. Work items: create, status, session, close ---------- */
  await step('F1. 工作项、协作会话与历史审计', async () => {
    await goto('#/work-items', '工作项');
    const title = `IT 工作项 ${stamp}`;
    await page.getByRole('button', { name: '新建工作项' }).click();
    await page.locator('#create-work-item-form input').first().fill(title);
    await page.locator('#create-work-item-form textarea').fill('前后端联调工作项');
    await page.getByRole('button', { name: '创建工作项' }).click();
    await page.locator('tbody tr').filter({ hasText: title }).waitFor({ timeout: 8000 });
    const items = (await call('GET', `/projects/${project.id}/work-items`)).body;
    const item = items.find((i) => i.title === title);
    check(Boolean(item), 'UI 创建的工作项已持久化');
    await page
      .locator('tbody tr')
      .filter({ hasText: title })
      .getByRole('button', { name: title })
      .click();
    await page.getByRole('button', { name: '进行中', exact: true }).click();
    await page.waitForTimeout(600);
    const updated = (await call('GET', `/projects/${project.id}/work-items/${item.id}`)).body;
    check(updated.status === 'IN_PROGRESS', '工作项状态更新同步后端', `status=${updated.status}`);
    const sTitle = `IT 会话 ${stamp}`;
    await page.getByPlaceholder('新会话标题').fill(sTitle);
    await page.getByRole('button', { name: '创建', exact: true }).click();
    await page.getByText(sTitle).waitFor({ timeout: 8000 });
    const sessions = (await call('GET', `/projects/${project.id}/work-items/${item.id}/sessions`))
      .body;
    check(
      sessions.some((s) => s.title === sTitle),
      '协作会话已创建',
    );
    await shot('08-work-items-drawer.png');
    await page
      .locator('.evidence-item')
      .filter({ hasText: sTitle })
      .getByRole('button', { name: '关闭', exact: true })
      .click();
    await page.waitForTimeout(500);
    const closed = (await call('GET', `/projects/${project.id}/work-items/${item.id}/sessions`))
      .body;
    check(closed.find((s) => s.title === sTitle)?.status === 'CLOSED', '协作会话关闭同步后端');
  });

  /* ---------- G. Conversations & announcements ---------- */
  await step('G1. 协作会话发消息与公告发布', async () => {
    await goto('#/conversations', '协作会话');
    const text = `IT 消息 ${stamp}`;
    await page.getByPlaceholder('输入消息…').fill(text);
    await page.getByRole('button', { name: '发送' }).click();
    await page.locator('.message-list').getByText(text).waitFor({ timeout: 8000 });
    const convId = (await call('GET', `/projects/${project.id}/conversations`)).body[0].id;
    const msgs = (await call('GET', `/projects/${project.id}/conversations/${convId}/messages`))
      .body.items;
    check(
      msgs.some((m) => m.payload?.text === text),
      'UI 发送的消息已持久化',
    );
    await shot('09-conversations.png');

    await goto('#/announcements', '项目公告栏');
    await page.getByRole('button', { name: '新建频道' }).click();
    const chName = `IT 频道 ${stamp}`;
    await page.locator('#create-channel-form input').first().fill(chName);
    await page.locator('#create-channel-form input.mono').fill(`it-channel-${stamp}`);
    await page.getByRole('button', { name: '创建频道', exact: true }).click();
    await page.locator('.decision-item').filter({ hasText: chName }).waitFor({ timeout: 8000 });
    const channelsAfter = (await call('GET', `/projects/${project.id}/channels`)).body;
    const newChannel = channelsAfter.find((c) => c.name === chName);
    check(Boolean(newChannel && newChannel.type === 'ANNOUNCEMENT'), 'UI 新建公告频道同步后端');

    const aTitle = `IT 公告 ${stamp}`;
    await page.getByRole('button', { name: '发布公告' }).click();
    await page.locator('#publish-announcement-form input').first().fill(aTitle);
    await page.locator('#publish-announcement-form textarea').fill('联调公告正文');
    await page
      .getByRole('dialog', { name: '发布公告' })
      .getByRole('button', { name: '发布公告' })
      .click();
    await page.locator('.message-bubble').filter({ hasText: aTitle }).waitFor({ timeout: 8000 });
    const cMsgs = (await call('GET', `/projects/${project.id}/channels/${newChannel.id}/messages`))
      .body.items;
    const announcement = cMsgs.find((m) => m.payload?.title === aTitle);
    check(Boolean(announcement), 'UI 发布的公告已持久化');
    await page
      .locator('.message-bubble')
      .filter({ hasText: aTitle })
      .getByRole('button', { name: '受众快照' })
      .click();
    await page.getByRole('heading', { name: '公告受众快照' }).waitFor({ timeout: 8000 });
    const audience = await page.locator('.drawer pre').innerText();
    check(audience.includes('PROJECT_MEMBERS'), '公告受众快照可读');
    await shot('10-announcement-audience.png');
    await page
      .locator('.drawer .btn--icon, .drawer [aria-label="关闭"]')
      .first()
      .click()
      .catch(() => {});
  });

  /* ---------- H. Governance: teams, ACL, agent lifecycle ---------- */
  await step('H1. 团队、ACL 与 Agent 暂停恢复', async () => {
    await goto('#/access', '成员与权限');
    await page.getByRole('tab', { name: /团队/ }).click();
    const teamName = `IT 团队 ${stamp}`;
    await page.locator('input[required]').first().fill(teamName);
    await page.locator('input.mono[required]').fill(`it-team-${stamp}`);
    await page.getByRole('button', { name: '创建', exact: true }).click();
    await page.getByText(teamName).waitFor({ timeout: 8000 });
    const teams = (await call('GET', `/projects/${project.id}/teams`)).body;
    check(
      teams.some((t) => t.name === teamName),
      '团队创建同步后端',
    );

    await page.getByRole('tab', { name: /资源 ACL/ }).click();
    const principals = (await call('GET', `/organizations/${org.id}/principals`)).body;
    const human = principals.find((p) => p.kind === 'HUMAN');
    await page
      .locator('.field')
      .filter({ hasText: '主体' })
      .locator('select')
      .selectOption(human.id);
    await page.getByRole('button', { name: '保存 ACL' }).click();
    await page.getByText('ACL 条目已保存').first().waitFor({ timeout: 8000 });
    const acl = (await call('GET', `/projects/${project.id}/acl`)).body;
    check(
      acl.some((a) => a.principalId === human.id && a.permissionKey === 'ack.artifact.read'),
      'ACL 条目保存同步后端且权限字段可见',
    );
    // cleanup ACL
    await page
      .locator('tbody tr')
      .filter({ hasText: human.id.slice(0, 8) })
      .locator('button[title="删除 ACL"]')
      .first()
      .click();
    await page.waitForTimeout(500);
    const aclAfter = (await call('GET', `/projects/${project.id}/acl`)).body;
    check(
      !aclAfter.some((a) => a.principalId === human.id && a.permission === 'ack.artifact.read'),
      'ACL 条目删除同步后端',
    );
    await shot('11-access.png');

    await goto('#/agents', 'Agent 管理');
    const agentRow = page.locator('tbody tr').filter({ hasText: 'demo-triage-agent' }).first();
    await agentRow.getByRole('button', { name: '暂停' }).click();
    await page.getByRole('button', { name: '确认执行' }).click();
    await page.getByText('Agent 已暂停').first().waitFor({ timeout: 8000 });
    const agentsAfterSuspend = (await call('GET', `/projects/${project.id}/agents`)).body;
    check(
      agentsAfterSuspend.find((a) => a.name === 'demo-triage-agent')?.status === 'SUSPENDED',
      'Agent 暂停同步后端',
    );
    await page
      .locator('tbody tr')
      .filter({ hasText: 'demo-triage-agent' })
      .getByRole('button', { name: '恢复' })
      .click();
    await page.getByRole('button', { name: '确认执行' }).click();
    await page.getByText('Agent 已恢复').first().waitFor({ timeout: 8000 });
    const agentsAfterResume = (await call('GET', `/projects/${project.id}/agents`)).body;
    check(
      agentsAfterResume.find((a) => a.name === 'demo-triage-agent')?.status === 'ACTIVE',
      'Agent 恢复同步后端',
    );
    await shot('12-agents.png');
  });

  /* ---------- I. Audit, health, setup, shortcuts & layout ---------- */
  await step('I1. 审计、健康、组织项目与前端交互', async () => {
    await goto('#/audit', '审计日志');
    const auditUi = await page.locator('tbody tr').count();
    const auditApi = (
      await call('GET', `/organizations/${org.id}/audit-events?projectId=${project.id}&limit=100`)
    ).body.items.length;
    check(
      auditUi === Math.min(auditApi, 100),
      '审计日志条数与后端一致',
      `UI=${auditUi} API=${auditApi}`,
    );
    await page.locator('tbody tr').first().click();
    await page
      .getByRole('heading', { name: /原始动作|Actor|成功|拒绝|失败/ })
      .first()
      .waitFor({ timeout: 5000 })
      .catch(() => {});
    await shot('13-audit.png');
    await page
      .locator('.drawer [aria-label="关闭"], .drawer .notice-close')
      .first()
      .click()
      .catch(() => {});

    await goto('#/health', '运行健康');
    const live = (await call('GET', '/health/live', undefined, { auth: false })).body;
    check(
      (await page.locator('.kpi-card').first().innerText()).includes('OK'),
      '运行健康页展示存活状态',
      JSON.stringify(live),
    );
    await shot('14-health.png');

    await goto('#/setup', '组织与项目');
    const pName = `IT 项目 ${stamp}`;
    await page.locator('input[placeholder="例如：RelayForge Core"]').fill(pName);
    await page.getByRole('button', { name: '创建项目' }).click();
    await page.getByText('项目已创建并切换为当前项目').first().waitFor({ timeout: 8000 });
    const allProjects = (await call('GET', `/organizations/${org.id}/projects`)).body;
    check(
      allProjects.some((p) => p.name === pName),
      '组织与项目页创建项目同步后端',
    );
    // switch back to demo project
    await page.locator('select[aria-label="切换项目"]').selectOption(project.id);
    await page.waitForTimeout(300);

    await goto('#/', 'Demo · Checkout');
    await page.getByRole('button', { name: '打开命令面板' }).click();
    const paletteText = await page.locator('.palette, .command-palette, .modal').innerText();
    check(paletteText.includes('项目总览'), '命令面板可用');
    await page.keyboard.press('Escape');

    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(300);
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    check(overflow <= 1, '移动端无水平溢出', `overflow=${overflow}px`);
    await shot('15-mobile.png');
    await page.setViewportSize({ width: 1440, height: 940 });
  });

  /* ---------- K. Two-human governance: patch, verification, approval ---------- */
  let confirmedDefectId = '';
  let patchId = '';
  let reviewerDecisionId = '';
  await step('K1. 构造已确认缺陷并由管理员提交补丁提案', async () => {
    const caseTitle = `IT 已确认缺陷 ${stamp}`;
    const created = await call(
      'POST',
      `/projects/${project.id}/defect-cases`,
      {
        title: caseTitle,
        description: '联调双人职责分离链路',
        severity: 'HIGH',
      },
      { expect: [201], headers: { 'idempotency-key': uuid() } },
    );
    confirmedDefectId = created.body.id;
    await call('POST', `/projects/${project.id}/defect-cases/${confirmedDefectId}/status`, {
      status: 'EVIDENCE_COLLECTION',
    });
    await call('POST', `/projects/${project.id}/defect-cases/${confirmedDefectId}/status`, {
      status: 'INVESTIGATING',
    });
    const evidence = await uploadBytes(
      project.id,
      `it-confirm-${stamp}.log`,
      'confirmed root cause log\n',
    );
    await call('POST', `/projects/${project.id}/defect-cases/${confirmedDefectId}/evidence`, {
      artifactIds: [evidence.id],
    });
    const classified = await call(
      'POST',
      `/projects/${project.id}/defect-cases/${confirmedDefectId}/classify`,
      {
        verdict: 'CONFIRMED',
        rationale: '联调证据可复现根因',
        rootCauseAnalysis: '空上下文未保护',
        evidenceArtifactIds: [evidence.id],
      },
    );
    check(classified.body.status === 'CONFIRMED', '已确认缺陷构造成功');

    await goto(`#/defects/${confirmedDefectId}`, caseTitle);
    await page.getByRole('button', { name: '提交补丁提案' }).click();
    const patchPath = join(shotDir, `it-fix-${stamp}.patch`);
    writeFileSync(
      patchPath,
      'diff --git a/src/index.ts b/src/index.ts\n--- a/src/index.ts\n+++ b/src/index.ts\n@@ -1 +1 @@\n-old\n+new\n',
    );
    await page.locator('form.form--grid input[type=file]').setInputFiles(patchPath);
    const headSha = 'a'.repeat(40);
    const baseSha = 'b'.repeat(40);
    await page.getByPlaceholder('owner/repo').fill('wx4766/relayforge');
    await page.getByPlaceholder('40 位 SHA').first().fill(baseSha);
    await page.getByPlaceholder('40 位 SHA').last().fill(headSha);
    await page.locator('form.form--grid input[maxlength="2000"]').fill('联调补丁：修复空上下文');
    await page.getByRole('button', { name: '上传补丁并创建提案' }).click();
    await page.getByRole('main').getByText('补丁提案已创建').waitFor({ timeout: 10_000 });
    const patches = (
      await call('GET', `/projects/${project.id}/patch-proposals?defectCaseId=${confirmedDefectId}`)
    ).body;
    patchId = patches[0]?.id ?? '';
    check(Boolean(patchId && patches[0].headSha === headSha), 'UI 提交的补丁提案已持久化');

    // Verify self-verification is denied (separation of duties), both on API and UI
    const selfVerify = await call(
      'POST',
      `/projects/${project.id}/patch-proposals/${patchId}/verifications`,
      {},
      { expect: [403] },
    );
    check(selfVerify.status === 403, '补丁作者不能启动自验证（职责分离）');
    const separationNotice = await page
      .getByRole('main')
      .locator('.notice--info')
      .filter({ hasText: '职责分离' })
      .innerText();
    check(
      separationNotice.includes('另一位人类成员'),
      'UI 对补丁作者展示职责分离提示而非可点击按钮',
    );
    await shot('16-patch-panel.png');
  });

  let reviewerCredential = null;
  await step('K2. 创建第二位人类成员并验证未授权访问拒绝', async () => {
    await goto('#/setup', '组织与项目');
    const reviewerEmail = `it-reviewer-${stamp}@relayforge.local`;
    const reviewerPassword = ['Reviewer', stamp, '2026'].join('-');
    await page.locator('input[placeholder="例如：Alice"]').fill(`IT Reviewer ${stamp}`);
    await page.locator('input[type=email]').fill(reviewerEmail);
    await page.locator('input[type=password]').fill(reviewerPassword);
    await page.getByRole('button', { name: '创建成员' }).click();
    await page.getByRole('main').getByText('人类成员已创建').waitFor({ timeout: 8000 });
    const principals = (await call('GET', `/organizations/${org.id}/principals`)).body;
    const reviewer = principals.find((p) => p.email === reviewerEmail);
    check(Boolean(reviewer && reviewer.kind === 'HUMAN'), '第二位人类成员已创建');

    const reviewerLogin = await call(
      'POST',
      '/auth/login',
      { email: reviewerEmail, password: reviewerPassword },
      { expect: [200, 201], auth: false },
    );
    const reviewerToken = reviewerLogin.body.accessToken;
    const denied = await fetch(`${apiBase}/projects/${project.id}/defect-cases`, {
      headers: { authorization: `Bearer ${reviewerToken}` },
    });
    check(denied.status === 403, '未加入项目的成员访问项目资源被拒绝', `HTTP ${denied.status}`);
    const audit = (
      await call('GET', `/organizations/${org.id}/audit-events?projectId=${project.id}&limit=100`)
    ).body.items;
    check(
      audit.some((e) => e.outcome === 'DENIED' && e.actorPrincipalId === reviewer.id),
      '越权拒绝写入审计日志',
    );

    // Add reviewer to project as PROJECT_ADMIN via SetupPage UI
    // (merge.approve / decision.decide are granted to PROJECT_ADMIN, not PROJECT_MEMBER)
    await page
      .locator('.field')
      .filter({ hasText: '组织主体' })
      .locator('select')
      .selectOption(reviewer.id);
    await page
      .locator('.field')
      .filter({ hasText: '项目角色' })
      .locator('select')
      .selectOption('PROJECT_ADMIN');
    await page.getByRole('button', { name: '加入项目' }).click();
    await page.getByText('成员已加入项目').first().waitFor({ timeout: 8000 });
    const members = (await call('GET', `/projects/${project.id}/members`)).body;
    const reviewerMembership = members.find((m) => m.principalId === reviewer.id);
    check(Boolean(reviewerMembership), '第二位成员已加入项目');
    check(
      reviewerMembership?.roleKey === 'PROJECT_ADMIN',
      '第二位成员以 PROJECT_ADMIN 角色加入',
      `role=${reviewerMembership?.roleKey}`,
    );
    reviewerCredential = {
      token: reviewerToken,
      email: reviewerEmail,
      password: reviewerPassword,
      id: reviewer.id,
    };
  });

  await step('K3. 第二位成员独立验证补丁并双人审批合并授权', async () => {
    const reviewerContext = await browser.newContext({
      viewport: { width: 1440, height: 940 },
      locale: 'zh-CN',
    });
    const reviewerPage = await reviewerContext.newPage();
    reviewerPage.on('pageerror', (err) => pageErrors.push(`[reviewer] ${err}`));
    reviewerPage.on('console', (msg) => {
      if (msg.type() === 'error' && !msg.text().includes('favicon'))
        consoleErrors.push(`[reviewer] ${msg.text()}`);
    });
    reviewerPage.on('response', (res) => {
      if (res.url().includes('/api/v1/') && res.status() >= 400) {
        httpErrors.push({
          method: res.request().method(),
          status: res.status(),
          url: `[reviewer] ${res.url().replace(apiBase, '')}`,
        });
      }
    });
    try {
      await reviewerPage.goto(`${baseUrl}/`, { waitUntil: 'networkidle' });
      await reviewerPage.getByPlaceholder('demo@relayforge.local').fill(reviewerCredential.email);
      await reviewerPage.getByPlaceholder('••••••••').fill(reviewerCredential.password);
      await reviewerPage.getByRole('button', { name: '登录', exact: true }).click();
      await reviewerPage
        .getByRole('heading', { name: 'Demo · Checkout' })
        .waitFor({ timeout: 10_000 });
      check(true, '第二位成员可成功登录控制台');

      await reviewerPage.goto(`${baseUrl}/#/defects/${confirmedDefectId}`, {
        waitUntil: 'networkidle',
      });
      await reviewerPage
        .getByRole('heading', { name: `IT 已确认缺陷 ${stamp}` })
        .waitFor({ timeout: 10_000 });
      await reviewerPage.getByRole('button', { name: '开始独立验证' }).waitFor({ timeout: 10_000 });
      await reviewerPage.getByRole('button', { name: '开始独立验证' }).click();
      await reviewerPage.getByRole('button', { name: '提交验证结果' }).waitFor({ timeout: 8000 });
      const patchDetail = (await call('GET', `/projects/${project.id}/patch-proposals/${patchId}`))
        .body;
      const vRun = patchDetail.verifications.find((v) => v.status === 'PENDING');
      check(Boolean(vRun), '独立验证运行由第二位成员创建');
      const reportPath = join(shotDir, `it-report-${stamp}.json`);
      writeFileSync(
        reportPath,
        JSON.stringify({
          schema: 'relayforge.engineering.test-report',
          schemaVersion: '1.1',
          patchHeadSha: patchDetail.headSha,
          verificationRunId: vRun.id,
          suite: 'integration-suite',
          status: 'passed',
          tests: { total: 4, passed: 4, failed: 0, skipped: 0 },
          environment: { os: 'linux', runtime: 'node-22' },
        }),
      );
      check(
        await reviewerPage.getByRole('button', { name: '下载合规模板 JSON' }).isVisible(),
        '独立验证表单提供合规报告模板下载',
      );
      await reviewerPage.locator('input[type=file][accept*="json"]').setInputFiles(reportPath);
      await reviewerPage.getByPlaceholder('例如：独立回归测试全部通过').fill('独立回归验证通过');
      await reviewerPage.getByRole('button', { name: '提交验证结果' }).click();
      await reviewerPage.getByRole('main').getByText('验证结果已记录').waitFor({ timeout: 10_000 });
      const verified = (await call('GET', `/projects/${project.id}/patch-proposals/${patchId}`))
        .body;
      check(
        verified.verifications.some((v) => v.status === 'PASSED'),
        '独立验证 PASSED 已持久化',
      );
      await reviewerPage.screenshot({
        path: join(shotDir, '17-independent-verification.png'),
        fullPage: true,
      });

      await reviewerPage.getByRole('button', { name: '申请合并授权' }).click();
      await reviewerPage.getByRole('main').getByText('合并授权已创建').waitFor({ timeout: 10_000 });
      const auths = (await call('GET', `/projects/${project.id}/patch-proposals/${patchId}`)).body
        .mergeAuthorizations;
      reviewerDecisionId = auths.find((d) => d.status === 'PENDING')?.id ?? '';
      check(Boolean(reviewerDecisionId), '合并授权决策已创建');

      // Reviewer approves the admin-requested decision (双人审批)
      await reviewerPage.goto(`${baseUrl}/#/approvals`, { waitUntil: 'networkidle' });
      await reviewerPage
        .getByRole('heading', { name: '决策与合并授权' })
        .waitFor({ timeout: 10_000 });
      await reviewerPage
        .locator('.decision-item')
        .filter({ hasText: `IT 审批 ${stamp}` })
        .first()
        .click();
      await reviewerPage.getByPlaceholder('记录批准或拒绝的理由').fill('双人复核通过');
      await reviewerPage.getByRole('button', { name: '通过', exact: true }).click();
      await reviewerPage.getByRole('main').getByText('审批已通过').waitFor({ timeout: 10_000 });
      const decisions = (await call('GET', `/projects/${project.id}/decisions`)).body;
      check(
        decisions.find((d) => d.reason === `IT 审批 ${stamp}`)?.status === 'APPROVED',
        '双人审批闭环：第二位成员批准了管理员发起的决策',
      );
    } finally {
      await reviewerContext.close();
    }

    // Separation of duties: the admin IS the patch author, so the admin must
    // NOT be able to approve the merge authorization — the UI explains why and
    // disables the decision buttons instead of letting the click 403.
    await goto(`#/approvals/${reviewerDecisionId}`, '决策与合并授权');
    await page.getByRole('main').getByText('补丁作者不能批准').waitFor({ timeout: 10_000 });
    check(
      await page.getByRole('button', { name: '通过', exact: true }).isDisabled(),
      '补丁作者在审批页看到禁用按钮与职责分离说明',
    );
    const authorAttempt = await call(
      'POST',
      `/projects/${project.id}/decisions/${reviewerDecisionId}/approve`,
      { note: '本人不应能批准' },
      { expect: [403] },
    );
    check(authorAttempt.status === 403, '补丁作者直接调用审批接口仍被服务端拒绝');

    // A third human PROJECT_ADMIN (not patch author, not requester) approves it
    const approverEmail = `it-approver-${stamp}@relayforge.local`;
    const approverPassword = ['Approver', stamp, '2026'].join('-');
    const approverCreated = await call(
      'POST',
      `/organizations/${org.id}/principals`,
      {
        kind: 'HUMAN',
        displayName: `IT Approver ${stamp}`,
        email: approverEmail,
        password: approverPassword,
      },
      { expect: [201], headers: { 'idempotency-key': uuid() } },
    );
    const approverPrincipal = approverCreated.body.principal;
    await call(
      'POST',
      `/projects/${project.id}/members`,
      {
        principalId: approverPrincipal.id,
        roleKey: 'PROJECT_ADMIN',
      },
      { expect: [201], headers: { 'idempotency-key': uuid() } },
    );
    const approverLogin = await call(
      'POST',
      '/auth/login',
      { email: approverEmail, password: approverPassword },
      { expect: [200, 201], auth: false },
    );
    const approved = await call(
      'POST',
      `/projects/${project.id}/decisions/${reviewerDecisionId}/approve`,
      { note: '第三人复核批准合并授权' },
      {
        expect: [200, 201],
        auth: false,
        headers: { authorization: `Bearer ${approverLogin.body.accessToken}` },
      },
    );
    check(
      approved.body.status === 'APPROVED',
      '第三位 PROJECT_ADMIN 批准合并授权（作者≠验证者≠审批者）',
    );
    const approval = (await call('GET', `/projects/${project.id}/decisions/${reviewerDecisionId}`))
      .body;
    check(approval.status === 'APPROVED', '合并授权决策已持久化为 APPROVED');
    const synced = await call(
      'POST',
      `/projects/${project.id}/patch-proposals/${patchId}/merge-authorizations/${reviewerDecisionId}/sync`,
      {},
    );
    check(
      typeof synced.body.message === 'string' && synced.body.fresh === true,
      'GitHub 门禁同步返回新鲜快照结果',
      JSON.stringify(synced.body),
    );
    await shot('18-merge-authorization.png');
  });

  /* ---------- J. Global runtime error assertions ---------- */
  await step('J1. 全局运行时错误汇总', async () => {
    check(pageErrors.length === 0, '无未捕获页面异常', pageErrors.join(' | '));
    const unexpectedConsole = consoleErrors.filter(
      (text) =>
        !/Failed to load resource: the server responded with a status of (400|401|403|409)/.test(
          text,
        ),
    );
    check(
      unexpectedConsole.length === 0,
      '无非预期浏览器 console error',
      unexpectedConsole.join(' | '),
    );
    const expectedDenials = httpErrors.filter(
      (e) => e.status === 403 && e.url.includes('/audit-events'),
    );
    const unexpected = httpErrors.filter(
      (e) => e.status >= 500 || (e.status >= 400 && !expectedDenials.includes(e)),
    );
    check(
      unexpected.filter((e) => e.status >= 500).length === 0,
      '无 5xx 服务端错误',
      JSON.stringify(unexpected),
    );
    check(
      unexpected.every((e) => e.status === 401 || e.status === 403),
      '无非预期 4xx（除登录/权限错误路径外）',
      JSON.stringify(unexpected),
    );
    console.log(
      `  ℹ 预期权限拒绝（项目成员无组织审计权限，前端已降级）: ${expectedDenials.length} 次`,
    );
  });
} finally {
  await context.close();
  await browser.close();
}

console.log('\n================ 联调结果汇总 ================');
console.log(`通过: ${passed.length}  失败: ${findings.length}  4xx/5xx 请求: ${httpErrors.length}`);
if (httpErrors.length) {
  console.log('\nHTTP 错误明细:');
  for (const e of httpErrors) console.log(`  ${e.status} ${e.method} ${e.url}`);
}
if (findings.length) {
  console.log('\n问题清单:');
  for (let i = 0; i < findings.length; i += 1) {
    console.log(`  ${i + 1}. ${findings[i].label}\n     ${findings[i].detail}`);
  }
}
writeFileSync(
  join(shotDir, 'integration-report.json'),
  JSON.stringify({ passed, findings, httpErrors, consoleErrors, pageErrors }, null, 2),
);
if (findings.length > 0) process.exit(1);
