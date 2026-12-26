# M1 实施记录（ACK Foundation）

本文件记录 M1-01 – M1-04 的落地实现、契约与验证证据，不修改 ADR-0007 / ADR-0008 基线内容。

## M1-01 Principal 与认证（ADR-0007）

- **实现位置**：`applications/relayforge-engineering/backend/src/auth/`（`auth.service.ts`、`auth.guard.ts`、`token.service.ts`、`password.service.ts`、`credential.service.ts`、`login-throttle.service.ts`、`auth.config.ts`）。
- **模型**：`principals`（`kind`、`status`、`token_version`）、`credentials`（`PASSWORD`/`REFRESH_TOKEN`/`AGENT_SECRET`，仅存 Argon2id 或 SHA-256 哈希）、`agent_registrations`（独立于 Principal）。
- **令牌**：HS256 JWT（`iss=relayforge`、`aud=relayforge-api`、`sub`、`kind`、`tv`、`reg`），默认 TTL 900s；缺少 `AUTH_JWT_SECRET` 或长度 <32 时启动即失败。
- **刷新令牌**：随机 32 字节 opaque token，仅存 SHA-256；每次刷新轮换并标记旧凭证 `ROTATED`，重放 `ROTATED` 凭证会撤销该主体全部刷新令牌并递增 `tokenVersion`。
- **撤销**：`tokenVersion` 在登录、刷新、登出与 `AuthGuard` 中校验；登出、禁用、凭证轮换后下一次请求立即 401 并审计 `auth.token.rejected`。
- **限流**：内存 `FailureTracker`（默认 5 次 / 900s）返回 429；未知账户执行 dummy Argon2 校验以归一化时序。
- **验证**：`tests/integration/auth.integration.test.ts` 17 条、`tests/unit/auth.test.ts` 13 条。

## M1-02 Organization / Project / Team

- **实现位置**：`src/organizations/`、`src/projects/`、`src/teams/`、`src/principals/`、`src/bootstrap/`、`src/cli/`。
- **规则**：
  - 创建组织者自动成为 `ORG_ADMIN`；创建项目者自动成为 `PROJECT_ADMIN`。
  - 列表仅返回调用者拥有活跃成员关系的组织/项目。
  - 项目级表（`project_memberships`、`teams`、`team_memberships`、`resource_acls` 及带项目作用域的审计事件）均含 `project_id NOT NULL`。
  - 团队成员必须是项目活跃成员；移除项目成员会级联删除其团队关系。
  - 同一 Principal 同时只能属于一个活跃组织；向组织/项目/团队/ACL 引用其他租户 Principal 时返回 404 并记录 `RESOURCE_OUT_OF_SCOPE`。
- **验证**：`tests/integration/workspace.integration.test.ts` 9 条。

## M1-03 Membership / RBAC / Resource ACL（ADR-0008）

- **权限目录（16）**：`ack.org.{create,read,update,disable}`、`ack.principal.{read,manage}`、`ack.membership.{read,manage}`、`ack.project.{create,read,update,disable}`、`ack.team.{read,manage}`、`ack.acl.manage`、`ack.audit.read`。
- **系统角色（5）**：`ORG_ADMIN`、`ORG_MEMBER`、`PROJECT_ADMIN`、`PROJECT_MEMBER`、`PROJECT_VIEWER`；由迁移 SQL 幂等种子写入。
- **授权入口**：`PolicyService.requireOrganization` / `requireProject` / `authorizePrincipalRead` / `resourceNotFound`。所有拒绝写 `audit_events(action=authz.denied, outcome=DENIED, metadata={permission, reason})`；reason 使用 `AUTHORIZATION_DENY_REASONS` 稳定码（`HUMAN_REQUIRED`、`ORGANIZATION_MEMBERSHIP_MISSING`、`PROJECT_MEMBERSHIP_MISSING`、`ROLE_PERMISSION_MISSING`、`ACL_DENIED`、`RESOURCE_OUT_OF_SCOPE` 等）。
- **检查顺序**：主体存在与类别 →（human-only 边界）→ 组织成员 → 组织状态 → 项目成员 → 项目状态 → 角色权限 → 资源 ACL。跨租户失败统一 403；跨范围资源引用统一 404（IDOR-safe）。
- **资源 ACL 语义（`evaluateAcl`）**：某资源在给定权限上只要存在任一条目即视为受限；受限时调用者需要自己的显式 `ALLOW`，自己的 `DENY` 永远优先；无条目时回退 RBAC。
- **Agent 边界**：`HUMAN_ONLY_PERMISSIONS`（组织创建/更新/禁用、Principal 管理、成员管理、ACL 管理、项目创建/禁用）拒绝 Agent（403 `HUMAN_REQUIRED`）。
- **最后管理员保护**：组织最后一个 `ORG_ADMIN` 与项目最后一个 `PROJECT_ADMIN` 不可被移除或降级（409）；主体不可自禁用。
- **验证**：`tests/integration/authorization.integration.test.ts` 9 条、`tests/unit/acl.test.ts` 8 条。

## M1-04 跨项目越权测试基线

- **夹具**：`tests/security/fixtures.ts` 提供双租户（A/B）× 双项目种子数据（admin/member/viewer/outsider/agent，项目 1/2，团队与 ACL 条目）。
- **清单**：`tests/security/authorization-manifest.json` 登记全部 41 条路由（4 公开 + 37 受保护；33 条带租户路径参数）；`scripts/check-authz-coverage.mjs` 与控制器源码双向校验。
- **测试**：`tests/security/cross-tenant.security.test.ts` 8 条：
  - 逐条受保护路由未认证 → 401 统一信封 + `auth.token.rejected` 审计；
  - 逐条跨租户路由（33 条）→ 403/404 + `authz.denied` 审计且权限码一致；
  - 伪造 `project_id`/`teamId`/`principalId`/`aclId` 与查询参数；
  - 跨租户 Principal 引用 → 404 + `RESOURCE_OUT_OF_SCOPE`，且不产生成员/ACL 写入；
  - 列表与自服务读取作用域；同租户正向对照；全部尝试后租户状态零变更。
- **CI 门禁**：`.github/workflows/ci.yml` 新增 `authorization` job（`check:authz` + 干净库迁移 + 集成测试 + 安全测试），失败阻止合并。
- **新增受保护端点流程**：见 `docs/development/testing-strategy.md` §新增受保护端点流程。
