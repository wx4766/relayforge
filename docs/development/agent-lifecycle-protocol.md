# RelayForge Agent 生命周期协议（P1-04 / P0-03）

> 日期：2027-01-02｜基线：`main` @ Sprint 2｜领域模型：冻结，不新增状态列
>
> **目标**：把 Agent 进程崩溃、重启、心跳丢失、凭证撤销、版本升级和等待人工审批恢复成一套**完全由持久化状态推导**的协议，使任何 Agent 进程被 SIGKILL 后，平台都能在无需进程内存的前提下恢复 WorkItem / Execution / Session 上下文，且绝不重复提交副作用或绕过审批。

## 1. 逻辑状态与持久化映射

协议对外的四个逻辑状态由既有表字段**确定性推导**，不新增数据库列、不写入进程内存：

| 逻辑状态 | 推导条件（全部满足） | 可执行动作 |
|---|---|---|
| `READY` | `principal.status=ACTIVE`、`agent_registrations.status=ACTIVE`、心跳在窗口内（`lastHeartbeatAt` 距今 ≤ `heartbeatIntervalSeconds × AGENT_ONLINE_WINDOW_MULTIPLIER`，默认 30×2=60s）、该项目下无 `leases.status=ACTIVE` | heartbeat、start execution、收发消息、认领 Inbox |
| `BUSY` | 同 `READY` 前三项，但存在 `leases.status=ACTIVE` 且 `expiresAt > now()` | 仅持租约续约/上报；同一 WorkItem 的其他 start 被 409 拒绝 |
| `OFFLINE` | `agent_registrations.status=ACTIVE` 且 `principal.status=ACTIVE`，但心跳超出窗口或 `lastHeartbeatAt IS NULL` | 不可被新任务轮询选中；**既有租约不因 OFFLINE 立即失效**，按 `expiresAt` 到期后由 `expireDueLeases()` 转为 `EXPIRED` |
| `SUSPENDED` | `agent_registrations.status IN ('SUSPENDED','REVOKED')` 或 `principal.status <> 'ACTIVE'` | fail-closed：所有 `/agent/auth`、heartbeat、start、renew、Inbox 写操作均被拒绝并审计 |

`READY`/`BUSY`/`OFFLINE` 中的"在线"由 `presence.online` 计算（`agents.service.ts`）；`SUSPENDED` 由注册状态与凭证校验强制。路线图阶段内的 `READY/BUSY/OFFLINE/SUSPENDED` 是**逻辑视图**，不改变 `AgentRegistrationStatus = ACTIVE|SUSPENDED|REVOKED` 的持久化枚举。

## 2. 状态转换与故障语义

| 事件 | 转换 | 持久化副作用 | 幂等 / 安全边界 |
|---|---|---|---|
| 凭证签发与 `/agent/auth` | `SUSPENDED` → `READY`（仅当注册 ACTIVE） | 签发短期 access token，不写在线状态 | 凭证撤销立即影响下一次请求 |
| heartbeat | `READY` ↔ `BUSY` 保持 | 更新 `lastHeartbeatAt`；返回 `onlineWindowSeconds` | 重复 heartbeat 幂等；不扩展租约 |
| start execution | `READY` → `BUSY` | 事务内 `FOR UPDATE` 串行化 + `fencingToken = max+1` + `lease.expiresAt` | 单 WorkItem 同时最多一个 ACTIVE lease（部分唯一索引） |
| renew | `BUSY` → `BUSY` | 仅当 `lease.status=ACTIVE && fencingToken 匹配 && expiresAt>now` 更新 `expiresAt` | 过期租约、旧 token、非 ACTIVE 一律 409，**不可续用** |
| 请求人工审批（`REQUEST_DECISION` 工作流） | `BUSY` → `READY`（`Execution.status=WAITING`） | 释放原 lease（状态 `RELEASED`），创建 `Decision(PENDING)` 与 `WorkflowInstance(WAITING_DECISION)` | 等待期间 Agent 进程崩溃不影响决策；其他 attempt 可启动并获得更高 fencingToken |
| 决策通过 / 拒绝 / 超时 | 工作流 `COMPLETED` / `FAILED` / `FAILED` | `Decision` 终态、工作流终态、审计各写一次 | 十并发审批仅一次生效；`expireDueDecisions()` 幂等 |
| SIGKILL / 进程崩溃 | 当前状态 → `OFFLINE`（心跳窗口到期） | **无状态丢失**：WorkItem/Execution/Session/Decision/Lease 全部在 DB | 租约到期后 `expireDueLeases()` 把执行置 `EXPIRED` 并审计；替换进程以新 `/agent/auth` 恢复 |
| 崩溃后重启 | `OFFLINE` → `READY` | 从 DB 读取未决 decision/workflow/session，重新认证 | **禁止**重发相同 `Idempotency-Key` 之外的创建请求；重启不绕过 `PENDING` 决策 |
| 凭证撤销 / 版本升级 | → `SUSPENDED` → （重新授权后）`READY` | `revokedAt` / `runtimeVersion` 更新 | 在途 ACTIVE lease 由到期/人工介入收敛，不因进程存活而延续 |
| 人工介入 / 重分配 | 任意 → `READY`（另一 Agent） | 旧 lease `EXPIRED`/`RELEASED`，新 attempt 获更高 `fencingToken` | 旧 Agent 的迟到写入因 token 不匹配被拒 |

## 3. 检查点与幂等边界

Agent 侧检查点**不是**新增平台表，而是使用现有持久化原语：

1. **任务上下文**：`WorkItem` + `CollaborationSession` + 会话消息（已持久化，含 `traceId`）；重启后通过项目/WorkItem/Inbox 读取恢复。
2. **审批等待点**：`WorkflowInstance(state, waitingDecisionId)` + `Decision`，由 `REQUEST_DECISION` 在单事务内创建；Agent 崩溃后它们保持 `PENDING`，不会被重启重试重建。
3. **写入幂等**：所有创建类 HTTP 写支持 `Idempotency-Key`；算法要求 Agent 在崩溃重启后对同一操作复用同一 key（或先读后写，不盲目重放），否则重复创建由业务唯一约束与 409 拒绝。
4. **副作用边界**：旧租约持有者的迟到完成/失败、旧 outbox/delivery 租约的迟到确认，均由 `fencingToken` / `leaseToken` + 状态守卫拒绝并审计为 ignored；见 `delivery-fencing.integration.test.ts` 与 `durable-work.integration.test.ts`。

## 4. 不变量（契约测试与 E2E 必查）

- **I1 状态不依赖进程内存**：同一 principal 新进程/新 token 登录后，READY/BUSY/OFFLINE/SUSPENDED 与未决审批保持一致。
- **I2 单活跃租约**：同一 WorkItem 最多一个 `ACTIVE` lease；`fencingToken` 单调递增；过期 lease 不可续用。
- **I3 等待审批零占用**：`WAITING_DECISION` 期间原 lease 必须 `RELEASED`，Execution 为 `WAITING`。
- **I4 审批不可绕过**：Agent 崩溃与重启不产生新的 Patch/Decision，不改变 `PENDING` 决策；仅人类（满足职责分离）可解析。
- **I5 fail-closed**：SUSPENDED / REVOKED 或心跳过期的 Agent 不能取得新租约或写 Inbox 状态。

## 5. 验证入口

- 契约测试：`tests/reliability/agent-lifecycle-contract.reliability.test.ts`（I1/I2/I3/I5）
- 进程级崩溃恢复 E2E：`scripts/reliability/agent-approval-crash-recovery.mjs`（I1/I3/I4，覆盖通过/拒绝/超时三条路径）
- 汇总报告：`docs/development/reliability-closure-report.md`
