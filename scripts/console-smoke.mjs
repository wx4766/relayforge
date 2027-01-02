#!/usr/bin/env node
/**
 * Browser smoke test for the Phase 2 console (D-03).
 *
 * Drives the real golden path in headless Chromium against a running demo
 * (`pnpm demo:up`): login -> create suspected defect -> request evidence ->
 * demo Agent auto-reply -> attach agent artifact -> browser-upload artifact ->
 * investigate -> classify CONFIRMED (root cause) -> approve/reject decisions.
 * Screenshots are written to `.demo/screenshots/`.
 *
 * Requires Playwright (local or global install) with Chromium available.
 */
import { createRequire } from 'node:module';
import { execSync, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
function loadPlaywright() {
  try {
    return require('playwright');
  } catch {
    const globalRoot = execSync('npm root -g', { encoding: 'utf8' }).trim();
    return require(join(globalRoot, 'playwright'));
  }
}

const { chromium } = loadPlaywright();
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const baseUrl = (process.env.CONSOLE_URL ?? 'http://localhost:3000').replace(/\/+$/, '');
const email = process.env.DEMO_ADMIN_EMAIL ?? 'demo@relayforge.local';
const password = process.env.DEMO_ADMIN_PASSWORD ?? 'RelayForge-demo-2026';
const shotDir = resolve(root, process.env.SMOKE_SCREENSHOT_DIR ?? '.demo/screenshots');
mkdirSync(shotDir, { recursive: true });

function assert(condition, message) {
  if (!condition) throw new Error(`Assertion failed: ${message}`);
}

// Re-seed first so the pending Agent-requested decision exists on repeated runs.
if (process.env.SMOKE_SKIP_SEED !== '1') {
  const seed = spawnSync(process.execPath, [join(root, 'scripts/demo-seed.mjs')], {
    cwd: root,
    stdio: 'inherit',
    env: process.env,
  });
  if (seed.status !== 0) throw new Error('demo seed failed before smoke run');
}

const consoleErrors = [];
const pageErrors = [];
const extraChromiumArgs = (process.env.SMOKE_CHROMIUM_ARGS ?? '').split(' ').filter(Boolean);
const browser = await chromium.launch({
  headless: true,
  args: ['--no-sandbox', ...extraChromiumArgs],
});
const context = await browser.newContext({
  viewport: { width: 1440, height: 940 },
  locale: 'zh-CN',
  // Production TLS drill (self-signed certificate in deploy/certs): opt in with
  // SMOKE_IGNORE_HTTPS=1 so the golden path can run through the nginx TLS proxy.
  ignoreHTTPSErrors: process.env.SMOKE_IGNORE_HTTPS === '1',
});
const page = await context.newPage();
page.on('console', (message) => {
  if (message.type() === 'error') consoleErrors.push(message.text());
});
page.on('pageerror', (error) => pageErrors.push(String(error)));

const shot = async (name) => {
  await page.evaluate(() => {
    globalThis.document
      .querySelectorAll('.toast-stack .notice-close')
      .forEach((close) => close.click());
    globalThis.document.activeElement?.blur();
    globalThis.scrollTo(0, 0);
  });
  await page.waitForTimeout(120);
  await page.screenshot({ path: join(shotDir, name), fullPage: true });
  console.log(`[console-smoke] screenshot ${name}`);
};

// H2: real-browser accessibility gate (serious/critical axe-core violations).
const axeSource = readFileSync(join(root, 'node_modules/axe-core/axe.min.js'), 'utf8');
const assertA11y = async (label) => {
  if (!(await page.evaluate(() => Boolean(window.axe)))) {
    await page.addScriptTag({ content: axeSource });
  }
  const violations = await page.evaluate(async () => {
    const result = await window.axe.run(document, {
      rules: { 'color-contrast': { enabled: false }, region: { enabled: false } },
    });
    return result.violations
      .filter((v) => v.impact === 'serious' || v.impact === 'critical')
      .map((v) => ({ id: v.id, nodes: v.nodes.map((n) => n.html) }));
  });
  assert(
    violations.length === 0,
    `${label} serious/critical a11y violations: ${JSON.stringify(violations)}`,
  );
  console.log(`[console-smoke] a11y PASS (${label})`);
};

try {
  // 1. Login
  await page.goto(`${baseUrl}/`, { waitUntil: 'networkidle' });
  await page.getByRole('heading', { name: '登录工作区' }).waitFor();
  await shot('01-login.png');
  await assertA11y('login');
  await page.getByPlaceholder('demo@relayforge.local').fill(email);
  await page.getByPlaceholder('••••••••').fill(password);
  await page.getByRole('button', { name: '登录', exact: true }).click();

  // 2. Overview
  await page.getByRole('heading', { name: 'Demo · Checkout' }).waitFor();
  await page.locator('.row-title', { hasText: 'Checkout fails after upgrade' }).first().waitFor();
  await page.getByText('在线', { exact: false }).first().waitFor();
  await shot('02-workspace.png');

  // 3. Create a suspected defect from the UI
  const title = `Checkout fails after upgrade（控制台实测 ${Date.now().toString().slice(-6)}）`;
  await page.getByRole('button', { name: '新建疑似缺陷' }).click();
  await page.getByPlaceholder('例如：Checkout fails after upgrade').fill(title);
  await page
    .getByPlaceholder('现象、复现条件或已观察到的影响')
    .fill('升级后提交订单返回 500（控制台实测创建）。');
  await page.locator('.create-card select').selectOption('HIGH');
  await page.getByRole('button', { name: '创建并进入详情' }).click();
  await page.getByRole('heading', { name: title }).waitFor();
  await shot('03-defect-detail-created.png');

  // 4. Move to evidence collection and ask the agent for evidence
  await page.getByRole('button', { name: '推进到「收集证据」' }).click();
  await page.getByRole('button', { name: '推进到「调查中」' }).waitFor();
  await page
    .getByPlaceholder('例如：现有信息不足以复现该问题')
    .fill('需要发布包应用日志以确认是否为回归');
  await page.getByRole('button', { name: '发送证据请求' }).click();
  await page.getByText('证据请求已发送').waitFor();
  await page.locator('.message-list').getByText('请求证据').first().waitFor();
  await shot('04-evidence-request-sent.png');

  // 5. Wait for the demo Agent to upload an artifact and reply (worker + agent loop)
  let replied = false;
  for (let attempt = 0; attempt < 30; attempt += 1) {
    await page.waitForTimeout(800);
    await page.getByRole('button', { name: '刷新消息' }).click();
    await page.waitForTimeout(300);
    const text = await page
      .locator('.message-list')
      .innerText()
      .catch(() => '');
    if (text.includes('提交证据')) {
      replied = true;
      break;
    }
  }
  assert(replied, 'demo Agent replied with evidence.submitted');
  await shot('05-agent-replied.png');

  // 6. Attach the agent-uploaded artifact to the case evidence set
  await page.getByRole('button', { name: '刷新', exact: true }).click();
  await page.locator('.attach-existing select').waitFor();
  await page.waitForTimeout(700);
  const attachSelect = page.locator('.attach-existing select');
  const agentOption = await attachSelect.evaluate((select) => {
    const option = Array.from(select.options).find((item) =>
      (item.textContent ?? '').includes('agent-log-'),
    );
    return option ? option.value : '';
  });
  assert(agentOption, 'agent artifact is offered for attachment');
  await attachSelect.selectOption(agentOption);
  await page.locator('.attach-existing input').fill('由 Demo Agent 自动上传');
  await page.locator('.attach-existing').getByRole('button', { name: '挂载' }).click();
  await page.getByText('证据已挂载').waitFor();
  await page.locator('.evidence-item').filter({ hasText: 'agent-log-' }).waitFor();
  await shot('06-evidence-attached.png');

  // 7. Upload an artifact directly from the browser (presigned PUT + finalize)
  const uploadPath = join(shotDir, 'console-evidence.txt');
  writeFileSync(uploadPath, `human uploaded evidence at ${new Date().toISOString()}\n`);
  await page.locator('input[type=file]').setInputFiles(uploadPath);
  await page.getByPlaceholder('证据来源说明').fill('控制台人工上传');
  await page.getByRole('button', { name: '上传并挂载' }).click();
  await page.getByText('证据已上传并挂载到证据集').waitFor();
  await page.locator('.evidence-item').filter({ hasText: 'console-evidence.txt' }).waitFor();
  await shot('07-evidence-uploaded.png');

  // 8. Investigate and classify CONFIRMED with rationale + root cause + evidence
  await page.getByRole('button', { name: '推进到「调查中」' }).click();
  await page.getByRole('button', { name: '推进到「待补充证据」' }).waitFor();
  const classifyCard = page.locator('section.card').filter({ hasText: '记录定性结论' });
  await classifyCard.locator('select').selectOption('CONFIRMED');
  await classifyCard
    .locator('textarea')
    .nth(0)
    .fill('Agent 日志与控制台上传证据均可复现 checkout 500');
  await classifyCard
    .locator('textarea')
    .nth(1)
    .fill('checkout 提交处理未对可空 order 上下文做保护');
  await classifyCard.locator('input[type=checkbox]').first().check();
  await classifyCard.getByRole('button', { name: '提交定性' }).click();
  await page.getByText('定性结论已记录').waitFor();
  await page.locator('.classification-card').filter({ hasText: '根因分析' }).waitFor();
  await page.locator('.detail-head').getByText('已确认缺陷').first().waitFor();
  await page.locator('.timeline').getByText('记录定性结论').first().waitFor();
  await shot('08-classified.png');

  // 9. Approvals: approve the Agent-requested decision, then create a self-request
  await page.getByRole('link', { name: /人工审批/ }).click();
  await page.getByRole('heading', { name: '决策与合并授权' }).waitFor();
  await page
    .locator('.decision-item')
    .filter({ hasText: '人工审批：修复 checkout 空指针' })
    .click();
  await page.getByPlaceholder('记录批准或拒绝的理由').fill('已核对证据，同意合并');
  await page.getByRole('button', { name: '通过', exact: true }).click();
  await page.getByRole('main').getByText('审批已通过').waitFor();
  await page.locator('.resolution').getByText('已通过').first().waitFor();
  await shot('09-approvals.png');

  await page.getByRole('button', { name: '发起审批' }).click();
  const decisionCaseSelect = page.locator('.create-card select');
  const caseValue = await decisionCaseSelect.evaluate((select, wanted) => {
    const option = Array.from(select.options).find((item) =>
      (item.textContent ?? '').includes(wanted),
    );
    return option ? option.value : '';
  }, title);
  assert(caseValue, 'new defect is selectable for a decision');
  await decisionCaseSelect.selectOption(caseValue);
  await page
    .getByPlaceholder('说明待批准的变更与依据，例如：Patch 已通过复现验证，请求合并到 main')
    .fill('修复已通过复现验证，请审批合并');
  await page.getByRole('button', { name: '发起审批请求' }).click();
  await page.getByRole('main').getByText('等待其他人类成员审批').waitFor();
  await page.getByText('人类裁决').waitFor();
  assert(
    await page.getByRole('button', { name: '通过', exact: true }).isDisabled(),
    'self-requested approval is disabled (separation of duties)',
  );
  await assertA11y('approval-self-request');
  await shot('10-approval-self-request.png');

  // 10. Back to the overview: the new case shows as confirmed
  await page.getByRole('link', { name: '项目总览' }).click();
  await page.getByRole('heading', { name: 'Demo · Checkout' }).waitFor();
  const row = page.locator('tbody tr').filter({ hasText: title });
  await row.first().waitFor();
  assert((await row.first().innerText()).includes('已确认缺陷'), 'workspace row shows confirmed');
  await shot('11-workspace-final.png');

  // 11. Governance surfaces introduced by the console redesign
  for (const [linkName, heading, filename] of [
    ['Agent 管理', 'Agent 管理', '13-agents.png'],
    ['成员与权限', '成员与权限', '14-access.png'],
    ['审计日志', '审计日志', '15-audit.png'],
    ['公告栏', '项目公告栏', '16-announcements.png'],
    ['运行健康', '运行健康', '17-health.png'],
  ]) {
    await page.getByRole('link', { name: linkName }).first().click();
    await page.getByRole('heading', { name: heading }).waitFor();
    await page.waitForTimeout(350);
    await shot(filename);
  }

  // 12. Light theme + command palette
  await page.getByRole('button', { name: '切换浅色主题' }).click();
  await page.getByRole('link', { name: '项目总览' }).first().click();
  await page.getByRole('heading', { name: 'Demo · Checkout' }).waitFor();
  await page.waitForTimeout(300);
  await assertA11y('overview-light');
  await shot('18-overview-light.png');
  await page.getByRole('button', { name: '打开命令面板' }).click();
  await page.getByPlaceholder('跳转页面、缺陷或审批…').waitFor();
  await shot('19-command-palette.png');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: '切换深色主题' }).click();

  // 13. Mobile viewport sanity
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(300);
  await shot('12-workspace-mobile.png');

  const realConsoleErrors = consoleErrors.filter((text) => !text.includes('favicon'));
  assert(pageErrors.length === 0, `page errors: ${pageErrors.join(' | ')}`);
  assert(realConsoleErrors.length === 0, `console errors: ${realConsoleErrors.join(' | ')}`);
  console.log('[console-smoke] PASS — golden path completed without console errors');
  console.log(`[console-smoke] screenshots: ${shotDir}`);
} catch (error) {
  console.error(
    `[console-smoke] FAILED: ${error instanceof Error ? error.message : String(error)}`,
  );
  if (consoleErrors.length > 0) console.error(`console errors: ${consoleErrors.join(' | ')}`);
  if (pageErrors.length > 0) console.error(`page errors: ${pageErrors.join(' | ')}`);
  await page.screenshot({ path: join(shotDir, 'failure.png'), fullPage: true }).catch(() => {});
  throw error;
} finally {
  await context.close();
  await browser.close();
}
