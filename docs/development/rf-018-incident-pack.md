# RF-018 — IT Incident Pack：用第二个领域验证 ACK 通用性

> **日期**：2027-01-01 · **阶段**：Phase 5 · **分支**：`feat/rf-018-incident-pack` → `main`
> **目标**：以轻量 IT Incident Pack 在不修改 ACK 核心与后端代码、不新增数据库表的前提下，验证 ACK 原语可承载软件工程缺陷闭环之外的真实协作流程。

---

## 1. 结论

**通过。** 一个完全独立的 `domain-packs/it-incident/` 仅通过 Manifest 声明 + 4 个版本化消息 Schema + 3 个 Artifact 类型，就在真实 ACK 栈（Nest API + PostgreSQL + Outbox/Delivery/Inbox + Policy + Audit）上跑通了 5 个 IT 事故场景（检测分诊、证据链、缓解租约 fencing、生产变更审批门、跨团队隔离与 DLQ 恢复）。**`packages/ack-core`、`packages/ack-{api,adapters,sdk}`、`applications/*` 与 `prisma/migrations` 零改动**。

这直接回应 `docs/architecture/05-ack-domain-pack-extension-spec.md` §3.2/§3.3 的扩展契约：领域语义属于 Domain Pack，ACK Core 只提供通用原语；第二个独立领域的落地证明了边界划分成立，而非仅针对 Engineering Pack 的巧合适配。

---

## 2. 交付物

| 文件 | 作用 |
|---|---|
| `domain-packs/it-incident/domain-pack.yaml` | `ack.domain/v1` Manifest：兼容区间 `ackCore >=0.1.0 <0.2.0`、4 个消息契约、2 个通用 Workflow、1 个通用 Decision Type、3 个 Artifact 类型、`migrations.namespace: none`、`extensibility` 三项均为 0 |
| `domain-packs/it-incident/schemas/messages.ts` | 4 个版本化载荷校验器（闭合形状、有界字符串、枚举白名单），仅校验不执行、不推断权限 |
| `domain-packs/it-incident/README.md` | 领域概念 → ACK 原语映射表与运行方式 |
| `tests/unit/it-incident-pack.test.ts` | Manifest 一致性、零迁移资产、ACK 包无领域标识符泄漏（3 条） |
| `tests/eval/it-incident-pack.eval.test.ts` | 真实 API/DB 上的 IT 事故 Eval（5 条） |

---

## 3. 场景与不变量证据

| # | IT 事故场景 | 使用的 ACK 原语 | 验证的不变量（真实响应 + DB + 审计） |
|---|---|---|---|
| 1 | SEV1 `payments-db` 连接池耗尽检测与分诊 | `WorkItem(URGENT, domainRef)`、`Conversation`、`MessageSchemaRegistry`、`Outbox`/`Delivery`/Inbox | 已注册 Schema `schemaRegistered=true`；非法 `severity` → 400 `VALIDATION_ERROR` + `message.schema.invalid`；未注册 Schema → `STORE_OPAQUE` + `message.schema.unrecognized`；两次 `runOnce` 后值班 Agent exactly-once 收件并 ack/process，`delivery.processed` 审计绑定 `messageId` |
| 2 | `auth-gateway` 日志/指标证据链 | `Artifact`（`relayforge.it-incident.log` / `.metric-snapshot`）、`download-url`、`ARTIFACT_PUBLISHED` 领域消息 | 服务端 promote 后 `storageKey` 字节 SHA-256 与 DB 摘要一致；对 AVAILABLE 工件再次申请 `upload-url` → 409（正式对象无客户端写 URL，T-01）；`artifact.download_url_issued` 审计；消息 `artifactRefs` 回读一致 |
| 3 | `billing-worker` 缓解执行与值班交接 | `Execution` + `Lease`（fencing token）、`mitigation.proposed@1.0` | 单活跃租约（并发启动 409）；租约过期 `expireDueLeases()` 后备用值班 Agent 接管获得 `fencingToken=2`；旧值班用 token 1 完成 → 409；新值班 token 2 完成 → `SUCCEEDED`，事故单 PATCH `DONE`，审计含 `execution.lease_expired` / `execution.completed` |
| 4 | `search-index` 生产变更审批与结案 | `Workflow(ack.workflow.approval-gate)`、`Decision(ack.decision.generic)`、`HUMAN_ONLY`、`resolution.approved@1.0` | Agent 自批 → 403 `HUMAN_REQUIRED` + `authz.denied` 审计；独立人类 `PROJECT_ADMIN` 批准 → `APPROVED` 且 Workflow `COMPLETED`；重复审批 409；`decision.approved` / `workflow.created` 审计齐全 |
| 5 | `cdn-edge` 跨团队隔离与死信恢复 | `Policy`/`ACL`、`ops/dead-letters[/replay]`、`Outbox` | 组织 outsider 读事故单 → 403 + `authz.denied`（`PROJECT_MEMBERSHIP_MISSING`，审计归属目标项目）；跨项目路径 → 404；Agent 访问运维端点 → 403；将事故通知 Outbox 置死信后，管理员 `replay` → `replayedOutboxEvents=1` + `ops.dlq.replayed` 审计，重跑 Worker 后 Inbox 收到 |

---

## 4. 通用性边界验证

- **零核心改动**：`domain-pack.yaml` 声明 `ackCoreChanges: 0`、`newDomainTables: 0`、`backendChanges: 0`；单元测试 `tests/unit/it-incident-pack.test.ts` 自动校验 ACK 四个包的源码（剥离注释后）不含 `incident|defect|patch|pullRequest|commit|testReport|codeReview|bug` 标识符，并校验 Pack 目录内无 `.sql`/`.prisma`/migration 资产。
- **零领域权限**：`contracts.policies: []`；所有授权沿用 ACK `PERMISSIONS` 与 `HUMAN_ONLY_PERMISSIONS`（例如生产变更审批走 `ack.decision.decide`，死信重放走 `ack.ops.manage`）。
- **Domain Reference 而非外键**：事故语义放在 `WorkItem.domainRef` 与消息 `payload` 中，ACK 核心表无需知道 `incidentId` / `service` / `severity`。

---

## 5. 复验命令

```bash
TEST_DATABASE_URL=postgresql://relayforge:relayforge@127.0.0.1:5432/relayforge_ci \
  pnpm exec vitest run tests/unit/it-incident-pack.test.ts tests/eval/it-incident-pack.eval.test.ts
```

全量门禁（`pnpm test:ci`、`format:check`、`lint`、`typecheck`、`test:arch`、`check:secrets`、`check:authz`、`check:api-docs`、`build`）与云端 CI 结果见 `docs/development/milestone-tracker.md` 对应记录。

---

## 6. 与后续阶段的关系

RF-018 保持"不改 ACK 核心"的约束；由此形成的 Domain Pack Manifest / Schema 契约将作为 RF-019（ACK Runtime 抽取 + Domain Pack Manifest/Registry + Q-08 迁移分目录）的输入。若后续第二个领域再次需要同一新原语，才按 §3.3 规则评估上升到 ACK Core。
