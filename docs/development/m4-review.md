# M4 评审记录（Durable Work）

- **评审对象**：分支 `feat/m4-durable-work`（M4-01 – M4-04）
- **评审依据**：`docs/architecture/02` §8/§10、`04` §6/§9、`06` M4-01 – M4-04 验收、ADR-0008/0012/0017、`AGENTS.md`、`docs/development/milestone-tracker.md`
- **结论**：发现并修复 2 项 P1/P2 并发与租约正确性问题、3 项 P2/P3 边界问题；全部补充回归测试。修复后全量 178 条测试通过（32 个文件），全新数据库迁移门禁通过。

## 发现与修复

| 编号 | 级别 | 问题 | 修复 | 回归验证 |
|---|---|---|---|---|
| R4-01 | P1 | **租约过期竞态**：`renew`/`complete`/`fail` 的租约条件更新仅按 `(id, status=ACTIVE, fencing_token)` 判定，未包含 `expires_at > now`；租约在外部校验后、事务更新前到期仍可被续租/完成。同时过期的 `expireLeaseById` / `expireOverdueForWorkItemTx` 更新条件未包含 `expires_at <= now`，若续租先提交，过期扫描可能把已续租的租约误置 `EXPIRED` | 所有租约续租/完成/失败条件更新加入 `expiresAt: { gt: now }`；两处过期更新加入 `expiresAt: { lte: now }`；过期结算失败时返回 409 并由后续扫描/惰性逻辑收敛 | 既有过期续租/完成拒绝与过期扫描回归测试通过；`durable-work.integration.test.ts` 租约生命周期用例全绿 |
| R4-02 | P2 | **执行取消权限过宽**：任何持有 `ack.execution.manage` 的成员（含同级 Agent）可取消其他 Agent 的执行，存在同级 Agent 拒绝服务风险 | 服务层限制：仅执行所属 Agent 或人类 `PROJECT_ADMIN` 可取消；其他调用者 403 `EXECUTION_OWNER_REQUIRED` 并审计 | `durable-work.integration.test.ts`：非所属 Agent 取消他人执行返回 403 + `EXECUTION_OWNER_REQUIRED` 审计，管理员仍可取消 |
| R4-03 | P2 | **工作项状态并发**：`PATCH` 先读后无条件更新，两个并发状态转换（如 `IN_PROGRESS→DONE` 与 `→CANCELLED`）可能都成功、后写覆盖先写 | 状态变更改为 `updateMany({ where: { id, status: 读取时状态 }, data })` 条件更新，`count !== 1` 返回 409 | 既有状态机与空 PATCH 用例通过（含终态拒绝） |
| R4-04 | P2 | **工作流取消与决策解决锁序相反**：`cancel` 先更新 `workflow_instances` 再更新 `decisions`，而决策解决先更新 `decisions` 再更新 `workflow_instances`，并发时可能死锁 | `cancel` 调整为与决策解决一致的锁序：先条件更新 PENDING 决策，再更新工作流；工作流条件更新失败时抛 409 回滚事务 | `workflow-decisions.integration.test.ts` 取消联动与审批/拒绝/过期联动通过 |
| R4-05 | P3 | 工作流事件 `payload` 被 DTO 接受但服务端丢弃且无大小限制；会话参与者上限校验未计入自动加入的创建者（50 人列表 + 创建者 = 51） | 事件载荷校验 16KB 预算后合入 `workflow_instances.state.event`（合并后再次校验预算）；会话参与人数在合并创建者后再次校验上限 | `workflow-decisions.integration.test.ts` 断言事件状态落库；`m4-components.test.ts` 校验辅助边界 |
| R4-06 | P3 | 会话创建产生的专属 conversation 未写 `conversation.created` 审计，与普通会话创建审计不一致 | 会话创建事务内同时记录 `conversation.created`（metadata 含 session id）与 `session.created` | 会话创建审计断言与既有 `conversation` 审计测试通过 |

## 已验证并加固的点

- **单写入权**：行锁 + 部分唯一索引 `leases_single_active_per_work_item`；并行启动仅一个成功（测试中重复启动 409）。
- **Fencing**：单调递增 `fencingToken`；错误 token、非所属 Agent、人类调用、终态执行、过期租约均被拒绝且不泄露当前 token；旧执行过期后再操作返回 409，失败/取消后可重试并递增 attempt/token。
- **等待不占租约**：Agent 创建审批型 Workflow 时其 ACTIVE 租约释放、Execution 置 `WAITING`、等待期间另一执行可启动；批准/拒绝/过期/取消分别驱动 Workflow 状态与审计。
- **Session ACL 独立**：项目成员但非会话参与者（含 viewer 与未邀请 Agent）403；facilitator 专属添加/移除/关闭；会话关闭后成员变更 `SESSION_CLOSED`、发消息 409、历史读取仍可。
- **会话与 Conversation 完整性**：session 专属 conversation 不能通过通用 API 增删成员（409）；移除/重加参与者同步会话成员并重置 `joinedAt`，旧消息按 M2 历史规则隐藏。
- **决策治理**：审批人类专属；自批 403；非 admin 人类成员缺权限；过期惰性/批量结算；独立审批人可批准他人请求。
- **跨租户安全**：全部新路由（107 受保护 / 96 跨租户）逐条未认证 401、跨租户 403/404 + 审计权限一致、租户状态零变更（快照含全部 M4 新表）。

## 已评估但本次不修改（附理由）

| 事项 | 决定与理由 |
|---|---|
| M4 权限目录/角色映射/人类专属扩展 | 属权限模型变更，需人类批准；已在分支实现并在 `permission-catalog.md`/`m4-implementation-record.md` 列出提案，合并 `main` 前等待老汪批准 |
| M4 新写接口未接入 `Idempotency-Key` | 沿用 M3 范围限制；OpenAPI 治理元数据明确标为 `none`/`natural`，后续统一幂等拦截器覆盖全部写接口 |
| 列表接口返回数组而非分页 | 与 M1/M2 多数集合端点一致；M8 规模测试前若数据增长再统一分页 |
| 移除项目成员不级联清理 session participant/conversation 成员 | 访问已由 `requireProject` 即时阻断；重新加入恢复原协作身份，沿用 M2/M3 已评审语义 |
| 执行等待后不自动恢复旧执行 | 由 Agent 启动新 attempt 获取新 fencing token，避免在无租约状态下复用旧写入权；`WAITING` 执行可被取消 |
| 决策 payload 读取范围 | 项目内 `decision.read` 可读决策（含 payload）；M4 文档提示敏感数据应放 Artifact（M5）而非决策 payload |
| `GET /workflow-definitions` 需项目上下文 | 避免跨租户枚举；定义本身非敏感，但统一放在项目作用域下简化授权与审计 |
| 取消执行的人类管理员范围 | 仅 `PROJECT_ADMIN`，不扩展到 `ORG_ADMIN`（非项目角色）；避免组织级角色绕过项目治理 |

## 验证记录

```
pnpm check（format / lint / typecheck / arch / secrets / authz / api-docs / test）   PASS（76 passed，102 skipped）
TEST_DATABASE_URL=… npx vitest run                                                 32 files, 178 tests PASS
TEST_DATABASE_URL=… pnpm test:migration                                             PASS（35 表、36/5/72 种子、trigger、5 条迁移记录、幂等重跑）
pnpm build                                                                          PASS
pnpm check:audit                                                                    PASS（无已知漏洞）
pnpm check:authz                                                                    PASS（111 routes / 4 public / 107 protected）
pnpm check:api-docs                                                                 PASS（111 operations）
```

## 合并前第二轮自检（结合测试加固，2026-12-26）

在测试加固完成后、批准合入 `main` 前，以测试成果为输入做了一轮补充自检（覆盖率盲区、契约差集、列表边界、越权路径）。

| 编号 | 检查项 | 结论 | 处置 |
|---|---|---|---|
| S-01 | 契约覆盖差集（OpenAPI 111 操作 vs `expectContract`） | 109 操作已校验：`GET /health` 由 `health.contract.test.ts` 独立校验；`POST /organizations/{organizationId}/disable` 无响应契约校验 | 已在 `m1-api.contract.test.ts` 补充组织禁用契约（使用一次性组织，避免影响租户夹具）；现 111/111 操作均有响应契约校验 |
| S-02 | Inbox ack/process 是否绕过历史可见性过滤 | `requireMessageAccess` 校验 `joinedAt` 与频道权限，重加成员或被移除成员无法通过回执接口读取旧消息 | 无需修改；已由 `HISTORY_NOT_VISIBLE` 路径与 M3 测试覆盖 |
| S-03 | Inbox 列表分页 | `list` 读取全部条目后在内存 `filterReadable` 再切片（读权依赖会话 `joinedAt` 与频道类型），高积压时成本线性增长 | 记为 M3 已知补全项（数据库侧分页），M8 规模测试前处理；当前功能正确性已由测试覆盖 |
| S-04 | 工作项/决策/执行列表无分页上限 | M4 评审已记录（“列表接口返回数组而非分页”），沿用 M1/M2 语义 | 维持记录，M8 规模测试前统一分页 |
| S-05 | `messages.artifactRefs` 仅校验 UUID 格式，不校验 Artifact 存在/归属/可用 | M2 的“逻辑引用”设计，M5 的真实 Artifact 接入点 | 移入 M5 实现：创建消息时校验 Artifact 存在、同项目、状态 `AVAILABLE` 且调用者可读；同步更新 M2 夹具与契约 |
| S-06 | 开发启动脚本修复后的行为变化（不再 `watch`） | 已修复 F-01；`pnpm dev:backend` / `dev:worker` 改为 `tsc` 编译后启动 | README 快速开始已注明；如需热重载后续可加 `dev:watch` 封装 |
| S-07 | 其他列表与输入边界 | `audit`（Max 200）、消息（Max 100）、Inbox（Max 200）有上限；`x-request-id` 仅接受安全字符（防日志注入）；JSON body 默认 100KB 上限 | 无需修改 |
| S-08 | 覆盖率盲区（`cli/bootstrap.ts`、`env.ts`、`http-exception.filter.ts`、`delivery.service.ts`） | 启动脚本/兜底过滤分支与防御性错误分支，未发现缺陷；关键业务路径已覆盖 | 维持已知盲区记录，M8 故障注入时补 |

**结论**：未发现新的 P1/P2 缺陷；S-01 已修复并随测试加固提交。M4 与测试加固满足合并条件（用户于 2026-12-26 批准 M4 权限模型扩展与合入 `main`）。
