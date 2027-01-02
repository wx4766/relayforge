# RelayForge 多 Worker / Fencing / Agent 崩溃恢复闭环报告（B1–B5，P0-02 / P0-03）

> 日期：2027-01-02｜代码基线：`main` @ Sprint 1（`f8400d9`）→ 本轮 Sprint 2 改动
> 验证环境：沙箱 Ubuntu 22.04，2 vCPU，PostgreSQL 16（host 网络，127.0.0.1:55432），真实 `dist/main.js` API + N 个独立 `dist/worker.js` 进程 + 真实 Agent 子进程
> 原则：每项先跑出失败/基线证据，再修实现并复测；不把单测通过等同于进程级验证。

## 1. 结论与交付物

| 任务 | 结论 | 关键证据 |
|---|---|---|
| **B1 多 Worker/Fencing 压测矩阵** | ✅ 2/4/8 Worker 全通过 | `scripts/reliability/multi-worker-drill.mjs`；3 份 JSON/MD 原始报告 + 逐点积压/DB 连接曲线 |
| **B2 可靠性负向测试** | ✅ 11 条（新增 4 + 既有 7）全通过 | `tests/reliability/multi-worker-fencing.reliability.test.ts`（4）、`delivery-fencing.integration.test.ts`（2）、`ops-dlq.integration.test.ts`（5） |
| **B3 Agent 生命周期协议** | ✅ 文档 + 纯函数 + 5 条测试通过 | `docs/development/agent-lifecycle-protocol.md`、`agents/agent-lifecycle.ts`、`tests/unit/agent-lifecycle.test.ts`（2）、`tests/reliability/agent-lifecycle-contract.reliability.test.ts`（3） |
| **B4 等待审批崩溃恢复 E2E** | ✅ 通过 / 拒绝 / 超时三路径各 16/16 检查通过 | `scripts/reliability/agent-approval-crash-recovery.mjs` + `dev-agent-worker.mjs`；真实 SIGKILL 与重启 |
| **B5 修复与报告** | ✅ 修复 1 项实测缺陷并留前后对照 | `packages/ack-core/src/index.ts`（租约 60→15s）、`delivery.service.ts`（`WORKER_LEASE_SECONDS`）、`Dockerfile` 无关 |

## 2. B1 实测矩阵（修复后，租约 15s）

每阶段相同混合负载：24 条 GROUP 消息 + 1 条公告（6 个 Agent 扇出，期望 150 Delivery / 150 Inbox）+ 3 个 Agent Inbox 拉取；注入三类故障后等待队列排空并逐项核对一致性。

| Worker | 阶段 | 请求/错误 | p50 (ms) | p95 (ms) | p99 (ms) | 吞吐 (req/s) | 排空 | 恢复耗时 (ms) | Outbox/Delivery 峰值 | 一致性 |
|---:|---|---:|---:|---:|---:|---:|---|---:|---:|---|
| 2 | baseline | 28/0 | 30.46 | 42.90 | 44.45 | 184.29 | ✅ | 1,530.92 | 22 / 109 | PASS |
| 2 | SIGKILL w0 | 28/0 | 28.86 | 33.68 | 34.41 | 178.69 | ✅ | 1,545.35 | 17 / 90 | PASS |
| 2 | SIGSTOP w1 (1.8s) | 28/0 | 24.66 | 30.02 | 30.46 | 14.63* | ✅ | 614.31 | 0 / 0 | PASS |
| 2 | DB 短断 w1 | 28/0 | 24.29 | 32.32 | 32.90 | 219.30 | ✅ | 1,532.25 | 25 / 136 | PASS |
| 4 | baseline | 28/0 | 31.31 | 52.39 | 53.30 | 179.90 | ✅ | 1,227.74 | 18 / 46 | PASS |
| 4 | SIGKILL w0 | 28/0 | 28.22 | 37.62 | 39.34 | 193.09 | ✅ | 1,226.52 | 25 / 111 | PASS |
| 4 | SIGSTOP w1 (1.8s) | 28/0 | 23.99 | 36.19 | 36.58 | 14.54* | ✅ | 616.32 | 0 / 0 | PASS |
| 4 | DB 短断 w3 | 28/0 | 25.07 | 30.27 | 32.33 | 203.89 | ✅ | 5,805.97 | 23 / 73 | PASS |
| 8 | baseline | 28/0 | 28.60 | 48.46 | 50.06 | 178.72 | ✅ | 1,229.89 | 16 / 54 | PASS |
| 8 | SIGKILL w0 | 28/0 | 23.57 | 37.20 | 37.59 | 198.19 | ✅ | 1,232.11 | 18 / 42 | PASS |
| 8 | SIGSTOP w1 (1.8s) | 28/0 | 29.73 | 43.29 | 45.35 | 14.41* | ✅ | 615.61 | 0 / 0 | PASS |
| 8 | DB 短断 w7 | 28/0 | 26.72 | 31.56 | 32.14 | 173.71 | ✅ | 15,878.47 | 4 / 120 | PASS |

\* SIGSTOP 阶段主动停顿 1.8s 计入墙钟，吞吐数字不代表正常处理能力。

**一致性与资源**：12/12 阶段均为 `open_outbox=0`、`outbox_dlq=0`、`open_delivery=0`、`delivery_dlq=0`、`duplicate_inbox=0`、残留 `lease_token=0`、实际扇出/Inbox 均精确 `150/150`；DB 峰值总连接随 Worker 数为 **14 / 17 / 26**（每 Worker 约 1–2 条常驻连接）。

**故障注入真实性**：SIGKILL 后立刻重启替代进程；SIGSTOP 精确停顿 1.8s 后 SIGCONT；DB 短断通过 `ss -tnp` 按目标 Worker PID 找到其 PostgreSQL 客户端端口并调用 `pg_terminate_backend`，精确切断 1–2 条后端连接（不影响 API 与其他 Worker）。原始记录见 JSON 的 `faults[].applied / terminatedBackends / ports`。

### 2.1 修复前后对照（真实缺陷）

修复前 2 Worker 压测中，SIGKILL 恰好发生在 worker-0 已认领 2 个 `outbox_events` 之后；这 2 行停留在 `PROCESSING`，直到 60 秒租约到期才被其他 Worker 重认领，积压从 919ms 持续到 60,076ms。

| 指标 | 修复前（`leaseSeconds=60`） | 修复后（`leaseSeconds=15`，`WORKER_LEASE_SECONDS` 可配） |
|---|---:|---:|
| SIGKILL 后恢复耗时（2 Worker，同负载） | **60,684.26 ms**（实测捕获） | **1,545.35 ms**（2） / 1,226.52 ms（4） / 1,232.11 ms（8） |
| 最坏 DB 短断恢复耗时 | — | **15,878.47 ms**（8 Worker，等于 15s 租约 + 轮询余量） |
| 数据丢失 / DLQ / 重复 Inbox | 0 / 0 / 0 | 0 / 0 / 0 |

**根因**：`OUTBOX_DEFAULTS.leaseSeconds=60` 且 `leaseCutoff()` 硬编码该值，SIGKILL 无法优雅释放租约；恢复延迟下界就是租约时长。
**修复**：`OUTBOX_DEFAULTS.leaseSeconds` 由 60 降为 15（单条事件处理是短事务，p99 请求 < 54ms，15s 有充足余量）；`DeliveryService.leaseCutoff()` 支持 `WORKER_LEASE_SECONDS`（整数 5–300，越界/非法回落 15）；生产 Compose 与部署文档同步暴露该项。新增 `tests/unit/worker-lease.test.ts`（2 条）验证契约与边界。

## 3. B2 负向场景覆盖

| 文件 | 用例 | 验证内容 |
|---|---|---|
| `tests/reliability/multi-worker-fencing.reliability.test.ts` | 并发 claim 独占 | 2 Worker 并行认领 12 个事件与 12 条 Delivery，无重叠、全覆盖、恰好消费一次 |
| 同上 | 重投幂等 | 已完成事件/Delivery 强制回队列后 3 Worker 并发重跑，Inbox 唯一且已 ACK 状态不被重置 |
| 同上 | 受众快照一致性 | 公告发布后撤销一名成员资格：快照 4 人不变，实际仅投递 2 名仍授权成员；恢复并重投后补齐第 3 人且不重复 |
| 同上 | DLQ replay 竞争 | 重放死信 Delivery 后 2 Worker 竞争，仅 1 条 Inbox、无重复 |
| `delivery-fencing.integration.test.ts`（既有 2） | 陈旧租约/同 workerId 复用 | 旧 token 不能完成或失败新租约，`runOnce` 可恢复 |
| `ops-dlq.integration.test.ts`（既有 5） | 权限/审计/幂等/并发重放 | `ack.ops.manage` human-only、Idempotency-Key、跨项目隔离、并发 fence |

## 4. B3/B4 生命周期与审批崩溃恢复

协议将 `READY / BUSY / OFFLINE / SUSPENDED` 定义为**持久化字段的确定性推导**（`agent-lifecycle.ts` 纯函数，序列化器复用同一在线窗口判定），不新增状态列、不依赖进程内存：
- `READY`：ACTIVE 注册 + 窗口内心跳 + 无 ACTIVE lease；`BUSY`：同前但持 ACTIVE lease；`OFFLINE`：心跳过期（既有租约仍按 `expiresAt` 到期，不立即失效）；`SUSPENDED`：注册 SUSPENDED/REVOKED 或主体非 ACTIVE，认证层直接拒绝（401）。
- `expireDueLeases()` 收敛过期租约并把 Execution 置 `EXPIRED`；重新分配时 `fencingToken` 单调递增，旧 token 续约/完成均被 409 拒绝。

**进程级 E2E（真实 SIGKILL）**：审批门 `ack.workflow.approval-gate` 下，开发 Agent 进程取得租约并创建 Decision 后被 SIGKILL，新 PID 进程重新认证只读恢复，人类按三条路径解析：

| 路径 | 被杀 PID → 重启 PID | 决策终态 | 工作流终态 | 检查项 | 结论 |
|---|---|---|---|---:|---|
| APPROVED | 11337 → 11346 | APPROVED | COMPLETED | 16/16 | PASS |
| REJECTED | 11354 → 11363 | REJECTED | FAILED | 16/16 | PASS |
| EXPIRED | 11371 → 11380 | EXPIRED | FAILED | 16/16 | PASS |

每条路径均验证：崩溃后 Decision 仍 `PENDING`、Workflow 仍 `WAITING_DECISION`、Lease 已 `RELEASED`、Execution 为 `WAITING`；旧 `fencingToken` 续约 409；Agent 不能自我审批（403）；重启后 Decision/Workflow 数量恒为 1；最终审计含决策解析记录。原始证据：`.demo/reliability/agent-approval-crash-agent-crash-20270102072940.{json,md}` 与对应 `logs/`。

## 5. 残余风险与边界

1. **最坏恢复延迟 = 租约时长**：`WORKER_LEASE_SECONDS` 默认 15s，SIGKILL/DB 短断若恰在持租约瞬间发生，恢复最坏约 15–16s（8 Worker DB 短断实测 15.88s）；调低可更快但会压缩慢事务余量，部署时按实际负载调参。
2. **网络抖动等价注入**：用 SIGSTOP/CONT 1.8s 模拟处理停滞，未使用 `tc netem` 对网卡注入丢包/延迟（容器网络权限与生产拓扑差异大）；真实网络分区须在公司内网试跑中补证。
3. **并发吞吐未随 Worker 线性增长**：2/4/8 Worker 的 API 侧吞吐均约 178–198 req/s，瓶颈在 API 进程与单库写入而非 Worker 数量；8 Worker 在 2 vCPU 沙箱下未出现 OOM 或连接耗尽（峰值 26 连接），真实硬件与更大规模负载需在试点环境复测。
4. **审批对象边界**：B4 使用 `ack.workflow.approval-gate`（WorkItem 级审批门）模拟「提交补丁后等待审批」，验证进程崩溃恢复与审批不可绕过；补丁双权限、合并授权快照、GitHub Webhook 重放/乱序由 `tests/integration/patches.integration.test.ts` 独立覆盖。

## 6. 复现命令

```bash
# 独立数据库与迁移
docker exec rf-s2-pg psql -U relayforge -p 55432 -d postgres -c 'CREATE DATABASE relayforge_drill;'
DATABASE_URL=postgresql://relayforge:relayforge@127.0.0.1:55432/relayforge_drill \
  pnpm --filter @relayforge/engineering-backend run prisma:migrate:deploy

# B1 矩阵（2/4/8 Worker）
for w in 2 4 8; do
  node scripts/reliability/multi-worker-drill.mjs \
    --database-url postgresql://relayforge:relayforge@127.0.0.1:55432/relayforge_drill \
    --workers "$w" --out-dir .demo/reliability
done

# B4 三路径崩溃恢复
node scripts/reliability/agent-approval-crash-recovery.mjs \
  --database-url postgresql://relayforge:relayforge@127.0.0.1:55432/relayforge_drill \
  --out-dir .demo/reliability

# B2/B3 自动化测试
TEST_DATABASE_URL=postgresql://relayforge:relayforge@127.0.0.1:55432/relayforge_test \
  npx vitest run tests/reliability tests/integration/delivery-fencing.integration.test.ts \
  tests/integration/ops-dlq.integration.test.ts tests/unit/worker-lease.test.ts tests/unit/agent-lifecycle.test.ts
```
