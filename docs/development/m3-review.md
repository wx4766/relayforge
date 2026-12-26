# M3 评审记录（Reliable Delivery）

- **评审对象**：分支 `feat/m3-reliable-delivery`（M2.5 收口 + M3 薄切交付）
- **评审依据**：`docs/architecture/02` §7、`04` §6/§8/§9/§12、`06` M3-01 – M3-04 验收、ADR-0005/0006/0010/0011/0016/0017、`AGENTS.md`、`docs/development/milestone-tracker.md`
- **结论**：发现并修复 1 项 P1 安全问题、2 项 P2 状态一致性问题、1 项 P3 过期/边界问题；验证 1 项并发幂等风险；其余为已评估的已知限制。修复后全量测试 166 条通过（28 个文件），迁移门禁在全新数据库通过。

## 发现与修复

| 编号 | 级别 | 问题 | 修复 | 回归验证 |
|---|---|---|---|---|
| R3-01 | P1 | `GET /agents/me/inbox` 只按“项目成员 ACTIVE”过滤，未按会话/频道访问权过滤：Agent 被移出私有会话或私有频道后，仍能从收件箱列表读到历史消息 Payload；而 ack/process 却会 403，列表与回执权限不一致 | 新增 `InboxService.filterReadable`：按当前 ACTIVE 会话成员且 `joinedAt <= message.createdAt`、频道 ACTIVE、私有频道需仍为成员进行逐条可读性过滤；分页与 `total` 基于过滤后的结果 | `delivery.integration.test.ts`：Agent 被移出会话后收件箱不再返回该条，ack 返回 403 `FORBIDDEN` |
| R3-02 | P2 | 并发相同 `Idempotency-Key` 的行为未验证：取决于唯一约束冲突后的回滚与重放路径是否真正生效 | 补充并发测试，确认两个请求均 201 且返回同一 Message id、只创建 1 条消息与 1 条幂等记录；实现上靠 `(principal_id, scope, key)` 唯一约束 + 事务回滚后重放 | `delivery.integration.test.ts`：`enforces Idempotency-Key...` 并发断言 |
| R3-03 | P2 | 调度器缺少租约栅栏：`failOutboxEvent`/`failDelivery` 读取事件/Delivery 后无条件更新，租约过期被新 Worker 接管后，慢 Worker 的迟到失败可能把 `DONE`/`DELIVERED` 覆盖回 `RETRY`/`DEAD_LETTER`，且 `PROCESSING`/`DISPATCHING` 且 `locked_at IS NULL` 的行无法被回收 | `deliveries` 新增 `locked_by`；认领时写入 `workerId`，处理完成与失败登记均以 `(status, locked_by=workerId)` 条件 `updateMany` 并校验 `count=1` 才写审计；`attemptDelivery` 失去租约时抛错回滚 Inbox 写入；陈旧认领查询兼容 `locked_at IS NULL` | 新增 `delivery.integration.test.ts`：`fences a stale worker lease so a late failure cannot overwrite a completed delivery`（w1 阻塞 → 过期 → w2 完成 → w1 醒来失败，最终 DELIVERED/attempt=1/lockedBy=null/无重试/死信审计） |
| R3-04 | P2 | 公告幂等重放会重新解析受众：`resolveAudience` 位于幂等记录检查之外，首次发布后团队被禁用/成员变化时，同 key 重放返回 409 而非原响应 | 将 `resolveAudience` 移入幂等事务 handler；重放路径直接返回已存储响应，不再读取团队当前状态 | `delivery.integration.test.ts`：TEAM 公告发布 → 禁用团队 → 同 key 重放仍 201 且返回同一 message/audience id，消息仅 1 条 |
| R3-05 | P3 | 过期幂等键永不失效；`stableStringify` 使用 `localeCompare` 受运行环境 locale 影响；陈旧认领漏掉 `locked_at IS NULL` | `replay` 发现 `expires_at <= now` 时惰性删除并视为未使用；键排序改为确定性比较；认领 SQL 兼容空 `locked_at` | `delivery.integration.test.ts`：过期 key 可重新用于新请求并生成新消息；`tests/unit/delivery.test.ts` 稳定序列化断言 |

## 已验证并加固的点

- **Outbox 同事务**：消息/回复/公告/更正的业务写入与 `outbox_events`、审计同一事务；测试断言发送后 Delivery/Inbox 尚不存在，调度后才产生。
- **调度器崩溃恢复与租约栅栏**：手工把 Outbox 事件置为 `PROCESSING` 且 `locked_at` 过期 → `runOnce` 重新认领并完成；回放同一事件与重复 Outbox 行均不产生重复 Delivery/Inbox（`skipDuplicates` + 唯一约束）；真实双 Worker 场景验证过期 Worker 的迟到失败不会覆盖新 Worker 已完成投递。
- **重试/死信**：注入失败 sink 后 Delivery 进入 `RETRY`（`attempt_count=1`、`available_at` 在未来、`last_error` 记录原因并审计 `delivery.retry_scheduled`）；达到上限进入 `DEAD_LETTER` 并审计 `delivery.dead_lettered`；恢复后同一 Delivery `DELIVERED` 且写入 Inbox。
- **受众授权**：公告发布后、调度前撤销接收人的项目成员关系 → 不产生 Delivery；冻结快照本身保持发布时成员数；发送者永不进入 Delivery。
- **收件箱回执**：`PENDING` 直接 process → 409 且无审计；ack/process 幂等不重复审计；跨 Agent 访问 entryId → 404。
- **连接器**：真实 HTTP 轮询 Inbox → ack → process → 回复（同 key 重放不重复）→ 心跳；离线缓冲在恢复后按同一幂等键 FIFO 补发；子进程运行参考 CLI 成功。
- **授权清单与元数据**：新增 4 条受保护路由全部登记并由跨租户测试覆盖未认证 401 与同租户外拒绝；81 个 OpenAPI 操作全部带 `x-ack-*` 元数据并与授权清单一致。

## 已评估但本次不修改（附理由）

| 事项 | 决定与理由 |
|---|---|
| 幂等键仅覆盖 5 个消息/公告写接口 | M3 薄切优先保障最容易重复副作用的写入路径；其他写接口在 OpenAPI 中明确标为 `idempotency-key` 以外（`none`/`natural`），后续统一扩展 `@Idempotent` 拦截器，不在本轮扩大改动面 |
| `idempotency_records` 未做 TTL 清理 | 已记录 `expires_at`（24h）；清理任务与保留策略需配合运维确定，M8 加固阶段处理 |
| 收件箱列表在应用内过滤后分页 | 单 Agent 收件箱规模有限，先保证权限正确性；大规模下需数据库侧过滤与游标分页，列入 M8 规模测试 |
| `POST .../acknowledge|process` 的 `x-ack-idempotency` 标为 `natural` | 重复调用返回 200 且不重复副作用/审计，属天然幂等，不接受 `Idempotency-Key` 头 |
| 公告 Fan-out 不含速率限制/运营重放 | 06 M3-04 的“速率限制”属于运营增强，核心验收（不向未授权主体创建 Delivery、批次失败可恢复、不在请求内等待）已满足；速率限制与 DLQ 重放界面列入后续 |
| 消息发送幂等重放与 schema 校验的优先级 | 重放请求会先经过策略与信封校验；同 key 但请求体非法时返回 400 而非 409，属于边缘语义，后续统一 idempotency 拦截器时解决 |
| 订阅取消用于在途消息 | 接收人在发送时冻结，取消订阅仅影响后续消息；符合“偏好存储 + 冻结接收人”语义 |
| `GET .../deliveries` 读权限为 `ack.message.read` | 与 M2 频道成员列表、公告受众可见性一致；仅限对该消息有读权限的项目成员，不扩大暴露面 |
| Artifact 上传未包含在 Connector SDK | Artifact API 属于 M5，当前仅支持消息信封里的 `artifactRefs` 逻辑引用；在 M3 实施记录与 CLI 文档中明示 |

## 验证记录

```
pnpm check（format / lint / typecheck / arch / secrets / authz / api-docs / test）   PASS（70 passed，96 skipped）
TEST_DATABASE_URL=… npx vitest run                                                 28 files, 166 tests PASS
TEST_DATABASE_URL=… pnpm test:migration                                             PASS（28 表、25/5/46 种子、trigger、4 条迁移记录、幂等重跑）
pnpm build                                                                          PASS
pnpm check:audit                                                                    PASS（无已知漏洞）
pnpm check:authz                                                                    PASS（81 routes / 4 public / 77 protected）
pnpm check:api-docs                                                                 PASS（81 operations）
```
