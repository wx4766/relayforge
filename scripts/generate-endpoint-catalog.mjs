#!/usr/bin/env node
/**
 * Generates docs/api/endpoint-catalog.md from the OpenAPI contract.
 *
 * Governance metadata lives on each OpenAPI operation as x-ack-* vendor
 * extensions (docs/architecture/04 §12, AGENTS.md §6, ADR-0010):
 *   x-ack-actor            public | human | agent | any
 *   x-ack-permission       permission key or null (self-scoped / public)
 *   x-ack-scope            public | self | organization | project | deployment
 *   x-ack-idempotency      read-only | natural | none | idempotency-key
 *   x-ack-agent-callable   boolean
 *   x-ack-audit            audit actions written on success / conditional paths
 *
 * Usage:
 *   node scripts/generate-endpoint-catalog.mjs           # write the catalog
 *   node scripts/generate-endpoint-catalog.mjs --check   # fail if out of date
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import yaml from 'js-yaml';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const openapiPath = path.join(repoRoot, 'packages/ack-api/openapi/openapi.yaml');
const catalogPath = path.join(repoRoot, 'docs/api/endpoint-catalog.md');

const doc = yaml.load(readFileSync(openapiPath, 'utf8'));
const serverUrl = doc.servers?.[0]?.url ?? '';
const methods = ['get', 'post', 'put', 'patch', 'delete'];

const rows = [];
for (const [openapiPathKey, item] of Object.entries(doc.paths)) {
  for (const method of methods) {
    const op = item[method];
    if (!op) continue;
    rows.push({ path: `${serverUrl}${openapiPathKey}`, method: method.toUpperCase(), op });
  }
}
rows.sort((a, b) => a.path.localeCompare(b.path) || a.method.localeCompare(b.method));

const groupTitles = {
  system: '系统',
  auth: '认证',
  principals: 'Principal',
  organizations: '组织',
  projects: '项目与成员',
  teams: '团队',
  acl: '资源 ACL',
  agents: 'Agent Registry',
  conversations: '会话',
  channels: '频道与订阅',
  messaging: '消息与线程',
  announcements: '公告',
  delivery: '投递与收件箱',
  'work-items': '工作项',
  executions: '执行与租约',
  sessions: '协作会话',
  workflows: '工作流',
  decisions: '决策',
  ops: '运维（DLQ 重放）',
};
const groups = new Map();
for (const row of rows) {
  const tag = row.op.tags?.[0] ?? 'other';
  if (!groups.has(tag)) groups.set(tag, []);
  groups.get(tag).push(row);
}

const auditCell = (audit) => (audit.length === 0 ? '—' : audit.map((a) => `\`${a}\``).join(', '));

let out = '';
out += '# 端点治理目录\n\n';
out +=
  '> 由 `scripts/generate-endpoint-catalog.mjs` 从 `packages/ack-api/openapi/openapi.yaml` 生成，请勿手工编辑。\n\n';
out +=
  '每个操作在 OpenAPI 上携带 `x-ack-*` 治理元数据（主体、权限、项目/组织范围、幂等要求、审计事件、是否允许 Agent 调用）。\n\n';
out += '## 约定\n\n';
out +=
  '- ** Actor **：`public`（无需令牌）、`human`（仅人类）、`agent`（仅 Agent）、`any`（已认证的人或 Agent，仍受角色权限和成员关系约束）。\n';
out +=
  '- ** Permission **：服务端 `PolicyService` 校验的权限码；`null` 表示自服务或公开端点，由成员关系/身份约束控制。\n';
out +=
  '- ** Scope **：资源作用域；`project` 表示所有查询均绑定 `projectId`，`organization` 表示共享组织/组织内作用域，`self` 表示仅当前主体，`deployment` 表示部署级只读元数据。\n';
out +=
  '- ** Idempotency **：`read-only`（GET）、`natural`（PUT/DELETE 或重复调用安全，天然幂等）、`none`（当前无幂等键语义）、`idempotency-key`（支持 `Idempotency-Key` 请求头）。\n';
out +=
  '- ** Audit **：成功或条件路径写入的审计动作；所有受保护端点在鉴权失败时还会写 `auth.token.rejected`，授权拒绝写 `authz.denied`。\n';
out +=
  '- ** Agent callable **：是否允许 Agent 主体调用（`human` 专属操作返回 403 `HUMAN_REQUIRED`）。\n\n';
out += '## 端点清单\n';
for (const [tag, tagRows] of groups) {
  out += `\n### ${groupTitles[tag] ?? tag}\n\n`;
  out +=
    '| Method | Path | Operation | Actor | Agent | Permission | Scope | Idempotency | Audit |\n';
  out += '|---|---|---|---|---|---|---|---|---|\n';
  for (const { path: rowPath, method, op } of tagRows) {
    const permission = op['x-ack-permission'] === null ? '—' : `\`${op['x-ack-permission']}\``;
    const agent = op['x-ack-agent-callable'] ? 'yes' : 'no';
    out += `| ${method} | \`${rowPath}\` | \`${op.operationId}\` | ${op['x-ack-actor']} | ${agent} | ${permission} | ${op['x-ack-scope']} | ${op['x-ack-idempotency']} | ${auditCell(op['x-ack-audit'] ?? [])} |\n`;
  }
}
out += `\n> 共 ${rows.length} 个操作。\n`;

if (process.argv.includes('--check')) {
  if (!existsSync(catalogPath) || readFileSync(catalogPath, 'utf8') !== out) {
    console.error('[FAIL] docs/api/endpoint-catalog.md is out of date; run `pnpm docs:api`.');
    process.exit(1);
  }
  console.log(`Endpoint catalog up to date (${rows.length} operations).`);
} else {
  mkdirSync(path.dirname(catalogPath), { recursive: true });
  writeFileSync(catalogPath, out);
  console.log(`Wrote ${path.relative(repoRoot, catalogPath)} (${rows.length} operations).`);
}
