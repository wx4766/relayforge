# M2 评审记录（ACK Collaboration）

- **评审对象**：分支 `feat/m2-collaboration`（M2-01 – M2-04 全部交付，提交 `7f66333`）
- **评审依据**：`docs/architecture/02` §5–§7、`docs/architecture/04` §8/§12、`docs/architecture/05` §5、`docs/roadmap/06` M2 验收、ADR-0015、ADR-0016、`AGENTS.md`
- **结论**：共发现 3 项 P1、3 项 P2、4 项 P3；全部已修复并补充回归测试。修复后全量测试 141 条通过（22 个文件），迁移门禁与全部质量门禁通过（见文末验证记录）。

## 发现与修复

| 编号 | 级别 | 问题 | 修复 | 回归验证 |
|---|---|---|---|---|
| R2-01 | P1 | `PolicyService.authorizeAgentManage` 的目标组织集合未过滤成员关系状态，且只取首个共享组织判定权限：已撤销（`REVOKED`）的历史成员关系仍被当作共享组织，该租户管理员可 suspend/resume/revoke 本租户 Agent；主体属于多个组织时，若首个共享组织角色无 `ack.agent.manage`，即使另一共享组织有权限也被拒绝 | 目标组织仅计入 `status = ACTIVE` 的成员关系；按 `organizationId` 确定性排序遍历全部共享活跃组织，任一组织具备 `ack.agent.manage` 即放行（与 M1 `requireSharedAdminOrganization` 语义一致） | `agent-registry.integration.test.ts`：`does not treat a revoked foreign organization membership as shared ownership` |
| R2-02 | P1 | 全部 DTO 使用 class-validator `@IsOptional()`，显式 JSON `null` 会跳过其余校验进入服务与持久层：`PATCH /channels {name:null}`、`PATCH /agents/me {runtimeType:null}` 等触发 500；`POST .../announcements` 缺省或 `null` audience 直接解引用导致 500；`schema: null` 被静默视为默认值 | 新增 `SkipIfUndefined()`（仅 `undefined` 跳过校验），替换 11 个 DTO 文件共 49 处 `@IsOptional()`；`PublishAnnouncementDto.audience` 增加 `@IsObject()`。OpenAPI 请求 Schema 本就非 nullable，保持一致 | `workspace.integration.test.ts`、`agent-registry.integration.test.ts`、`channels-announcements.integration.test.ts`、`messaging.integration.test.ts` 新增 400 断言 |
| R2-03 | P1 | `AgentsService.suspend/resume/revoke` 先读状态、事务内再按 id 无条件 `update`：并发 suspend 与 revoke 时，suspend 可把已 `REVOKED` 覆盖回 `SUSPENDED`，随后 `resume` 可恢复 `ACTIVE`，绕过 revoke 终态保证 | 事务内改为按源状态条件的 `updateMany`（suspend: `ACTIVE`；resume: `SUSPENDED`；revoke: `ACTIVE`/`SUSPENDED`），`count !== 1` 时重新读取当前状态并返回精确 409 | `agent-registry.integration.test.ts`：`keeps revoke terminal when suspend and revoke race`（3 轮并发，revoke 始终成功且终态为 `REVOKED`、凭证全部撤销、resume 409） |
| R2-04 | P2 | 协作成员校验与公告受众解析只检查 Principal 与项目成员关系，未区分 Agent 注册状态：`SUSPENDED` / `REVOKED` Agent 仍可被加入会话与频道，并被写入 Audience 快照（M3 Fan-out 将向已撤销 Agent 投递） | 抽出 `isActiveCollaborator`：受众仅包含 ACTIVE Principal 且 Agent 注册状态为 ACTIVE 的主体；`requireActiveProjectMember` 同步要求 Agent 注册为 ACTIVE（Registry 列表仍保留全生命周期记录供审计） | `agent-registry.integration.test.ts`：`keeps suspended and revoked agents out of collaboration membership and audiences` |
| R2-05 | P2 | `ChannelsService.subscribe` 先查后建，首次并发 `PUT .../subscriptions/me` 会撞唯一键返回 409，违反幂等语义 | 捕获 `P2002` 后读取并返回并发胜出的订阅记录；仅成功创建者写 `channel.subscription.created` 审计 | `channels-announcements.integration.test.ts` 并发 PUT 断言（两个 200、同一 id、仅 1 条创建审计） |
| R2-06 | P2 | `MessagesService.prepareEnvelope` 对 `schema` / `schemaVersion` 仅 `trim` 不判空，纯空白字符串被存成空 Schema 的 opaque 消息 | trim 后为空直接返回 400 `VALIDATION_ERROR` | `messaging.integration.test.ts`：`msg-blank-schema` 与空白 `schemaVersion` 断言 |
| R2-07 | P3 | `ChannelsService.update` 空请求体仍执行 `update` 并写 `channel.updated`（`fields: []`）审计，与 Agent 注册表更新的“空更新不写库不审计”不一致 | 无字段时直接返回当前频道，不写库不写审计 | `channels-announcements.integration.test.ts`：`channel-empty-update` |
| R2-08 | P3 | `AgentsService.listProjectAgents` 仅按成员关系 `createdAt` 排序，同毫秒并列时顺序不稳定 | 追加 `principalId` 次序排序 | 既有 Registry 列表断言 |
| R2-09 | P3 | 跨租户“状态零变更”快照只覆盖 `conversations` / `channels` / `messages`，未覆盖 M2 子表 | 快照追加 `conversation_members`、`channel_members`、`subscriptions`、`threads`、`message_artifacts`、`audience_snapshots`、`audience_snapshot_members` | `cross-tenant.security.test.ts` 8 条通过 |
| R2-10 | P3 | `.env.example` 未记录 `MESSAGE_UNKNOWN_SCHEMA_POLICY` | 补充默认 `STORE_OPAQUE` 与 `REJECT` 行为说明 | 配置审阅 |

## 已评估但本次不修改（附理由）

| 事项 | 决定与理由 |
|---|---|
| 移除项目成员 / 禁用主体时未级联更新 M2 的会话成员、频道成员与订阅行 | 访问控制在每次请求先经 `requireProject`（主体与项目成员关系必须 ACTIVE），撤权即时生效；残留行仅在重新加入项目后恢复原有协作成员身份，属于明确的产品语义。M3 Fan-out 与保留策略将按“活跃协作者”解析，不依赖行状态。 |
| `PROJECT_ADMIN` 角色含 `ack.agent.manage` / `ack.channel.manage`，但 Agent 生命周期端点按共享活跃组织角色判定（仅 `ORG_ADMIN` 实际通过） | 与 M1 Principal 管理（`requireSharedAdminOrganization`）保持一致；Agent Registration 属组织级资源，不在 M2 引入项目级 Agent 管理。 |
| 私有频道管理者（`ack.channel.manage` 非成员）不能读取频道内容、成员与订阅 | 刻意区分“管理权”与“内容读权”：管理端点可操作，内容读取仍需频道成员身份，避免管理权绕过私有频道隔离。 |
| `GET .../audience` 与 `GET .../subscriptions` 对项目成员可读（含 `PublicPrincipal`） | 与现有成员/频道成员列表的 PublicPrincipal 可见性一致，且仅限项目内可见频道/公告；不新增更高等级的敏感字段。 |
| 数据库未对 `audience_snapshots` 非 TEAM 的 `team_id IS NULL`、回复与线程目标一致性增加 CHECK | 服务层已保证；避免在未合并迁移中追加非必要 DDL，后续如引入原始 SQL 写入再补强约束。 |
| 并发创建 DIRECT 会话 / 频道 slug 冲突依赖唯一约束（P2002 → 409） | 结果正确且与契约冲突码一致，仅为并发失败路径的通用提示文案，不视为缺陷。 |

## 验证记录

```
pnpm format:check                     PASS
pnpm lint                             PASS
pnpm typecheck                        PASS（8 个包）
pnpm test:arch                        PASS（93 个源文件，6 条规则）
pnpm check:secrets                    PASS（204 个文件）
pnpm check:authz                      PASS（77 controller routes, 4 public, 73 protected）
pnpm build                            PASS
pnpm check:audit                      PASS（无已知漏洞）
TEST_DATABASE_URL=... pnpm test:migration   PASS（新库 24 表、25/5/46 种子、trigger、幂等重跑）
TEST_DATABASE_URL=... npx vitest run        22 files, 141 tests PASS
```

测试数量变化（修复前 → 修复后）：Agent Registry 集成 6 → 10；工作区集成 9 → 10；频道与公告集成 6 → 6（新增断言）；消息与线程集成 5 → 5（新增断言）；跨租户安全 8 → 8（快照扩展）；全量 136 → 141。
