# M1 实施记录（ACK Foundation）

本文件记录 M1-01 – M1-04 的落地实现、契约与验证证据，不修改 ADR-0007 / ADR-0008 基线内容。

## M1-01 Principal 与认证（ADR-0007）

- **实现位置**：`applications/relayforge-engineering/backend/src/auth/`（`auth.service.ts`、`auth.guard.ts`、`token.service.ts`、`password.service.ts`、`credential.service.ts`、`login-throttle.service.ts`、`auth.config.ts`）。
- **模型**：`principals`（`kind`、`status`、`token_version`）、`credentials`（`PASSWORD`/`REFRESH_TOKEN`/`AGENT_SECRET`，仅存 Argon2id 或 SHA-256 哈希）、`agent_registrations`（独立于 Principal）。
- **令牌**：HS256 JWT（`iss=relayforge`、`aud=relayforge-api`、`sub`、`kind`、`tv`、`reg`），默认 TTL 900s；缺少 `AUTH_JWT_SECRET` 或长度 <32 时启动即失败。
- **刷新令牌**：随机 32 字节 opaque token，仅存 SHA-256；每次刷新在事务内以条件更新原子占用（`status ACTIVE → ROTATED`）并签发新令牌；重放 `ROTATED` 凭证或并发竞争失败均视为重用，撤销该主体全部刷新令牌并递增 `tokenVersion`。
- **撤销**：`tokenVersion` 在登录、刷新、登出与 `AuthGuard` 中校验；登出为主体级（撤销全部刷新令牌 + `tokenVersion++`），禁用、凭证轮换后下一次请求立即 401 并审计 `auth.token.rejected`。
- **密钥校验**：缺少 `AUTH_JWT_SECRET`、长度 <32 或仍为 `.env.example` 占位值（`replace-with*`/`change-me*`）时启动即失败。
- **限流**：内存 `FailureTracker`（默认 5 次 / 900s，最多跟踪 10000 个 key，超限清理过期窗口并淘汰最旧 key）返回 429；未知账户执行 dummy Argon2 校验以归一化时序。
- **验证**：`tests/integration/auth.integration.test.ts` 19 条、`tests/unit/auth.test.ts` 14 条。

## M1-02 Organization / Project / Team

- **实现位置**：`src/organizations/`、`src/projects/`、`src/teams/`、`src/principals/`、`src/bootstrap/`、`src/cli/`。
- **规则**：
  - 创建组织者自动成为 `ORG_ADMIN`；创建项目者自动成为 `PROJECT_ADMIN`。人类 Principal 可自助创建组织，因此同一主体可同时属于多个组织（各自独立组织成员关系）。
  - 组织成员管理接口只允许引用本组织既有成员或曾属成员（用于重新激活）；引用已在其他组织拥有活跃成员关系的 Principal 时返回 404 并记录 `RESOURCE_OUT_OF_SCOPE`，避免无邀请跨租户挂载。
  - 列表仅返回调用者拥有活跃成员关系的组织/项目；禁用主体从活跃 Principal 列表消失。
  - 项目级表（`project_memberships`、`teams`、`team_memberships`、`resource_acls` 及带项目作用域的审计事件）均含 `project_id NOT NULL`。
  - 团队成员必须是项目活跃成员；移除项目成员会级联删除其团队关系并清理该项目内其 ACL；移除组织成员会级联撤销其在组织下所有项目的成员关系、删除团队席位与 ACL（重新加入不会静默恢复旧权限）；禁用主体在同一事务内撤销全部成员关系、团队席位与 ACL。
- **验证**：`tests/integration/workspace.integration.test.ts` 9 条、`tests/integration/authorization.integration.test.ts`（级联与禁用）13 条。

## M1-03 Membership / RBAC / Resource ACL（ADR-0008）

- **权限目录（16）**：`ack.org.{create,read,update,disable}`、`ack.principal.{read,manage}`、`ack.membership.{read,manage}`、`ack.project.{create,read,update,disable}`、`ack.team.{read,manage}`、`ack.acl.manage`、`ack.audit.read`。
- **系统角色（5）**：`ORG_ADMIN`、`ORG_MEMBER`、`PROJECT_ADMIN`、`PROJECT_MEMBER`、`PROJECT_VIEWER`；由迁移 SQL 幂等种子写入。
- **授权入口**：`PolicyService.requireOrganization` / `requireProject` / `authorizePrincipalRead` / `resourceNotFound`。所有拒绝写 `audit_events(action=authz.denied, outcome=DENIED, metadata={permission, reason})`；reason 使用 `AUTHORIZATION_DENY_REASONS` 稳定码（`HUMAN_REQUIRED`、`ORGANIZATION_MEMBERSHIP_MISSING`、`PROJECT_MEMBERSHIP_MISSING`、`ROLE_PERMISSION_MISSING`、`ACL_DENIED`、`RESOURCE_OUT_OF_SCOPE` 等）。
- **检查顺序**：主体存在与类别 →（human-only 边界）→ 组织成员 → 组织状态 → 项目成员 → 项目状态 → 角色权限 → 资源 ACL。跨租户失败统一 403；跨范围资源引用统一 404（IDOR-safe）。
- **资源 ACL 语义（`evaluateAcl`）**：某资源在给定权限上只要存在任一条目即视为受限；受限时调用者需要自己的显式 `ALLOW`，自己的 `DENY` 永远优先；无条目时回退 RBAC。可控制权限集合复用 `ack-core` 的 `ACL_CONTROLLABLE_PERMISSIONS`（`project.read/update`、`team.read/manage`）。
- **一致覆盖**：项目与团队的详情、更新、禁用、成员列表/增删全部经过同一资源 ACL 判定；`GET /projects/:id/teams` 通过 `PolicyService.filterAllowedResources` 过滤受限团队。ACL 写入使用自然键原子 `upsert`。
- **Agent 边界**：`HUMAN_ONLY_PERMISSIONS`（组织创建/更新/禁用、Principal 管理、成员管理、ACL 管理、项目创建/禁用）拒绝 Agent（403 `HUMAN_REQUIRED`）。
- **Principal 管理拒绝码**：先判定共享活跃组织（无 → `ORGANIZATION_MEMBERSHIP_MISSING`，审计作用域取调用者组织）；有共享组织时 Agent → `HUMAN_REQUIRED`，角色缺 `ack.principal.manage` → `ROLE_PERMISSION_MISSING`。
- **最后管理员保护**：组织最后一个 `ORG_ADMIN` 与项目最后一个 `PROJECT_ADMIN` 不可被移除或降级（409）；计数仅包含 `principal.status = ACTIVE` 的管理员；禁用主体时同步保护其担任最后管理员的活跃组织/项目；主体不可自禁用。
- **验证**：`tests/integration/authorization.integration.test.ts` 13 条、`tests/unit/acl.test.ts` 8 条。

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
