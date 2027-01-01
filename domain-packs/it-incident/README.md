# IT Incident Pack（RF-018）

轻量 IT 事故协作 Domain Pack，用来在**第二个非软件工程领域**验证 ACK Core 的通用性。

**核心约束**：不改 `packages/ack-core`、不改 `applications/*` 后端代码、不新增数据库表或 Prisma 迁移。全部领域语义通过 ACK 既有原语 + Domain Pack 声明与 Schema 注册表达（见 `domain-pack.yaml` 的 `extensibility`）。

## 领域概念 → ACK 原语映射

| IT 事故语义 | ACK Core 原语 | 不变量来源 |
|---|---|---|
| 事故单（SEV1/SEV2/SEV3、服务、症状） | `WorkItem`（`priority=URGENT/HIGH`、`domainRef`） | 通用工作项状态机与审计 |
| 战时沟通室 / 值班告警 | `Conversation` + `Message` + `Outbox`/`Delivery`/Inbox | Schema Registry 闭合校验、exactly-once 投递 |
| 日志 / 指标快照 / 事后复盘 | `Artifact`（`artifactType`、SHA-256、Presigned URL） | 服务端 promote、正式对象无客户端写 URL |
| 缓解执行 / 值班交接 | `Execution` + `Lease`（fencing token） | 单活跃租约、过期回收、旧 token 拒绝 |
| 生产变更审批 / 结案批准 | `Decision` + `Workflow`（`ack.workflow.approval-gate`） | `HUMAN_ONLY` + 独立审批人 + 幂等 |
| 跨团队隔离 / 死信恢复 | `Policy`/`ACL` + `ops/dead-letters` | 默认拒绝、审计事实、人类专属运维权限 |

## 契约

`domain-pack.yaml` 声明 4 个版本化消息 Schema（`schema@version`）：

- `relayforge.it-incident.incident.detected@1.0`
- `relayforge.it-incident.diagnostic.submitted@1.0`
- `relayforge.it-incident.mitigation.proposed@1.0`
- `relayforge.it-incident.resolution.approved@1.0`

校验器在 `schemas/messages.ts`，由宿主在进程启动时通过 `MessageSchemaRegistry.register()` 注入；未注册 Schema 按 `MESSAGE_UNKNOWN_SCHEMA_POLICY` 以 `STORE_OPAQUE` 存储并审计 `message.schema.unrecognized`。3 个领域 Artifact 类型：`relayforge.it-incident.log`、`relayforge.it-incident.metric-snapshot`、`relayforge.it-incident.postmortem`。

## 验证

```bash
TEST_DATABASE_URL=postgresql://relayforge:relayforge@127.0.0.1:5432/relayforge_ci \
  pnpm exec vitest run tests/unit/it-incident-pack.test.ts tests/eval/it-incident-pack.eval.test.ts
```

- `tests/unit/it-incident-pack.test.ts`（3 条）：Manifest 一致性、零迁移/零核心变更、ACK 包无领域词泄漏。
- `tests/eval/it-incident-pack.eval.test.ts`（5 条）：真实 Nest + PostgreSQL + DeliveryService 上的事故检测分诊、证据不可变、租约 fencing、独立人类审批门、跨团队隔离与 DLQ 恢复。

详见 `docs/development/rf-018-incident-pack.md`。
