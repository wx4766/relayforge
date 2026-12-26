# M1 评审记录（ACK Foundation）

- **评审对象**：分支 `feat/m1-ack-foundation`（M1-01 – M1-04 全部交付）
- **评审依据**：`docs/architecture/02` §6、`docs/architecture/04` §12/§14、`docs/roadmap/06` M1 验收与专项测试、ADR-0007、ADR-0008、ADR-0017、`AGENTS.md`
- **结论**：共发现 3 项 P1、7 项 P2、3 项 P3；全部已修复并补充回归测试。修复后全量测试 101 条通过（见文末验证记录）。

## 发现与修复

| 编号 | 级别 | 问题 | 修复 | 回归验证 |
|---|---|---|---|---|
| R-01 | P1 | 团队级 ACL 只覆盖 `GET/PATCH /teams/:teamId`：`disable`、成员增删查忽略 `ack.team.manage` / `ack.team.read` 资源 ACL，`GET /teams` 列表不做过滤，受限团队仍可被列出与操作 | 所有团队端点统一向 `PolicyService.requireProject` 传入 `{ type: 'team', id }`；新增 `PolicyService.filterAllowedResources` 批量过滤，列表与单资源判定使用同一 `evaluateAcl` 语义 | `authorization.integration.test.ts`：`applies team-level ACLs consistently…` |
| R-02 | P1 | 刷新令牌轮换为非原子 `findFirst → update → insert`：同一 ACTIVE 令牌并发提交两次可同时成功并签发两个有效刷新令牌，绕过重用检测 | 事务内以 `updateMany({ id, status: 'ACTIVE' })` 原子占用，`count !== 1` 视为重用：撤销该主体全部刷新令牌 + `tokenVersion++`；顺序与并发重用走同一 `handleRefreshReuse` | `auth.integration.test.ts`：`rejects concurrent replay of one refresh token…` |
| R-03 | P1 | 最后管理员保护只统计 `membership.status = ACTIVE`：已禁用主体仍占管理员名额，活跃管理员可被降级/移除导致无可用管理员；禁用主体后其成员关系、团队席位、ACL 仍保持 ACTIVE | 组织/项目管理员计数追加 `principal.status = ACTIVE`；禁用主体时于同一事务撤销其组织/项目成员关系、删除团队席位与个人 ACL，并增加活跃项目最后管理员保护；活跃主体列表按 `principal.status = ACTIVE` 过滤 | `authorization.integration.test.ts`：`does not let disabled principals satisfy last-admin protection…` |
| R-04 | P2 | 访问令牌无会话标识，登出会 `tokenVersion++` 失效全部访问令牌，但只撤销请求体中的那个刷新令牌：其他会话仍可用旧刷新令牌换回新访问令牌 | 登出改为主体级：撤销该主体全部 ACTIVE 刷新令牌 + `tokenVersion++`；OpenAPI 同步说明 | `auth.integration.test.ts`：`revokes refresh tokens from every session…` |
| R-05 | P2 | `requireSharedAdminOrganization` 无论“无共享组织”还是“有共享组织但角色缺权限”都返回 `ORGANIZATION_MEMBERSHIP_MISSING`；Agent 边界在共享组织判定前触发并把目标所属组织写入审计 | 先计算共享活跃组织：无共享 → `ORGANIZATION_MEMBERSHIP_MISSING`（审计作用域取调用者自己的组织，不泄露目标组织）；有共享且为 Agent → `HUMAN_REQUIRED`；有共享但角色缺权限 → `ROLE_PERMISSION_MISSING` | `authorization.integration.test.ts`：`returns precise denial reasons on principal management endpoints` |
| R-06 | P2 | 移除组织成员只改组织成员关系：项目成员关系、团队席位、ACL 仍为活跃状态，重新加入组织会静默恢复原有项目权限；移除项目成员未清理该主体 ACL | 移除组织成员事务内级联撤销其在组织下所有项目的成员关系、删除团队席位与 ACL，审计记录 `revokedProjectMemberships`；移除项目成员时删除该项目内该主体的 ACL | `authorization.integration.test.ts`：`cascades membership removal to team seats and ACL grants…` |
| R-07 | P2 | ACL upsert 使用 `findFirst` 再 `create/update`，并发相同授权会撞唯一约束返回 409 | 改为基于自然唯一键 `projectId_resourceType_resourceId_principalId_permissionKey` 的原子 `upsert` | 既有 ACL 幂等用例（同一 entry id）继续通过 |
| R-08 | P2 | `PolicyService.isAclControllable` 硬编码 4 个权限名，与 `ack-core` 的 `ACL_CONTROLLABLE_PERMISSIONS` 双份维护 | 改为直接使用 `ACL_CONTROLLABLE_PERMISSIONS` 集合 | `pnpm typecheck`、授权集成测试 |
| R-09 | P2 | `.env.example` 的 50 字符占位密钥能通过长度校验，复制后可直接启动且签名密钥公开可猜 | `loadAuthConfig` 拒绝 `replace-with*` / `change-me*` 占位值；示例补充 `openssl rand -hex 32` 生成说明 | `tests/unit/auth.test.ts`：placeholder 断言 |
| R-10 | P3 | 登录失败限流 Map 按任意邮箱 key 增长无上限，可被邮箱喷洒造成内存持续增长 | `FailureTracker` 增加 `maxKeys`（默认 10000），超限先清理过期窗口、再淘汰最旧 key | `tests/unit/auth.test.ts`：`bounds tracked keys under key spraying…` |
| R-11 | P3 | `check-authz-coverage.mjs` 注释声称校验 permission 声明，实际未检查 | 补充校验：受保护条目必须显式声明 `permission` 字符串或 `null` | `pnpm check:authz`（41 条路由仍 PASSED） |
| R-12 | P3 | 实施记录声称“同一 Principal 同时只能属于一个活跃组织”，与实现和测试不符（人类可自助创建组织并同时属于多个组织；成员接口不允许引用其他组织已有成员） | 更正文档为实际规则：自助建组织可形成多组织成员关系；成员管理接口仅允许本组织既有/曾属成员，跨组织引用按 404 处理 | 文档审阅 |
| R-13 | P3 | 跨租户测试的“状态零变更”快照未包含 `team_memberships` | 快照追加 `team_memberships` 全量记录 | `cross-tenant.security.test.ts` 8 条通过 |

## 已评估但本次不修改（附理由）

| 事项 | 决定与理由 |
|---|---|
| 跨租户顶层资源 ID 返回 403（存在）与未知 ID 返回 404 | 与 M1 契约（“跨租户失败统一 403、跨范围资源引用统一 404”）及现有安全测试一致；ID 为 UUID 不可枚举，403 同时写入 `authz.denied` 审计。后续引入资源级可见性开关时再统一收敛为 404。 |
| 登录限流按邮箱计数可能导致定向锁定 | 在 M8 前替换为带 IP/全局维度的外部限流存储；本次仅修复内存无界增长。 |
| 同一主体可属于多个组织（自助创建） | 成员接口的“其他组织活跃成员 404”阻断了无邀请挂载；自助建组织属已确认成员行为。禁用主体为平台级身份动作，会影响其全部组织，已在实施记录中注明。 |
| `PolicyService` 角色权限内存缓存不失效 | M1 不提供角色/权限运行时修改接口，种子只在迁移中写入；后续若开放权限配置需加失效机制。 |
| PostgreSQL RLS 纵深防御 | 按 ADR-0017 作为后续加固项，不替代应用层授权。 |
| 角色权限/成员管理的并发最后管理员（先 count 后 update） | 已通过 `principal.status = ACTIVE` 修正逻辑计数；数据库级并发串行化与 RLS 一并留作后续加固。 |

## 验证记录

```
pnpm format:check                     PASS
pnpm lint                             PASS
pnpm typecheck                        PASS（8 个包）
pnpm test:arch                        PASS
pnpm check:secrets                    PASS
pnpm check:authz                      PASS（41 controller routes, 4 public, 37 protected）
TEST_DATABASE_URL=... npx vitest run  16 files, 101 tests PASS
```

测试数量变化（修复前 → 修复后）：认证集成 17 → 19；工作区集成 9 → 9；授权集成 9 → 13；安全基线 8 → 8；契约 12 → 12；单元 22 → 23。
