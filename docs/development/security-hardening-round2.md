# 安全加固 Round 2 实施记录（RF-008 收尾 / RF-011 / RF-012 / RF-013）

> **日期**：2026-12-29
> **分支**：`feat/security-round2` → `main`
> **前序**：`security-hardening-baseline.md`、`security-hardening-implementation-record.md`（Round 1）
> **目标**：收尾 Phase 2 剩余项（RF-008）并完成 Phase 3 主线（RF-011 Engineering SDK、RF-012 SQLite Connector Outbox、RF-013 Trusted Runner Attestation）。

---

## 1. 完成状态

| 优先级 | ID | 工作项 | 状态 | 关键交付 | 回归证据 |
|---|---|---|---|---|---|
| P1 | RF-008 | 副作用 API 幂等补齐 | ✅ | 在 Round 1 基础上补齐 **Session participant add/remove、Session close、Workflow event/cancel**：幂等 handler 内重新读取状态并校验状态机/归属；`Idempotency-Key` 重放返回原响应，异体 409；无 key 的重复调用仍语义拒绝（409/404 对照） | `idempotency-side-effects.integration.test.ts` 新增第 5 条：Session 添加/移除/关闭、Workflow 事件/取消各自重放与审计计数为 1；OpenAPI 13 个写操作标注 `x-ack-idempotency: idempotency-key` 并声明 `IdempotencyKey` 参数；契约测试允许 DELETE 声明 `idempotency-key` |
| P1 | RF-011 | Engineering SDK / CLI | ✅ | 新增独立包 **`@relayforge/engineering-sdk`**（`packages/engineering-sdk`）：类型化客户端覆盖 patch 列表/详情/创建、验证开始/完成、合并授权申请/同步、Artifact 预签名上传；`createTestReport` 生成并校验 Schema 1.1 报告；错误映射 `EngineeringApiError`（status/code/requestId/details）；与 `@relayforge/ack-sdk` 分包，ACK SDK 不引入任何领域标识（R3 保持） | `packages/engineering-sdk/src/client.test.ts` 6 条（构造校验、令牌提供器、幂等键、presign→匿名 PUT→finalize、错误信封/网络错误、报告一致性）；`pnpm build/typecheck` 纳入新包；CLI 保留独立子进程用法并支持 `--attestation` |
| P1 | RF-012 | SQLite Connector Outbox | ✅ | `@relayforge/ack-sdk` 新增 `AckOutboundQueue` 接口、`SqliteOutboundQueue`（Node 内置 `node:sqlite`，WAL、唯一幂等键、FIFO）与 `InMemoryOutboundQueue`；`AckConnector` 新增 `outbox` / `outboxPath` 选项与 `close()`，离线缓冲持久化，重启后以原 `Idempotency-Key` 按序重放，进程崩溃不丢消息、重放不产生重复 | `packages/ack-sdk/src/outbox.test.ts` 4 条：队列跨重开持久化/去重/顺序；Connector 实例重启后 flush 携带原幂等键且鉴权正确；重试失败保留队列；`maxBufferSize` 生效 |
| P1 | RF-013 | Trusted Runner / Attestation | ✅ | 领域 Schema `relayforge.engineering.runner-attestation@1.0`（闭合字段 + 新鲜度：默认 24h、未来偏差 ≤5min）；`VerificationRun` 新增 `attestation` / `attestation_issuer` / `attestation_verified_at`；服务端校验 statement 绑定（run id、head SHA、report SHA-256、repository）并用配置的可信 Runner Ed25519 公钥验签（`VERIFICATION_TRUSTED_RUNNERS` JSON，未配置即不信任任何签发者）；`VERIFICATION_REQUIRE_ATTESTATION=true` 时 PASSED/FAILED 必须带已验证证明，合并授权与 Webhook 授权校验同样要求已验证证明；拒绝记录 `verification.attestation_rejected` FAILURE 审计；验证完成审计携带 issuer/runId；视图返回已脱敏的证明摘要 | 领域 `patch.test.ts` 2 条（闭合 Schema/绑定/新鲜度）；`patches.integration.test.ts` 1 条完整流程：坏签名、非可信签发者、报告摘要不符、run 不符、过期均 400 + 拒绝审计；有效证明 200 + 视图/DB/审计字段；强制策略下无证明 400、有证明 200 可申请合并、策略开启前产生的无证明 PASSED 运行不能授权合并 |

### 本轮新增测试一览

| 文件 | 条数 |
|---|---|
| `packages/engineering-sdk/src/client.test.ts` | 6（新） |
| `packages/ack-sdk/src/outbox.test.ts` | 4（新） |
| `tests/integration/idempotency-side-effects.integration.test.ts` | 5（+1） |
| `tests/integration/patches.integration.test.ts` | 10（+1） |
| `applications/relayforge-engineering/domain/src/patch.test.ts` | 17（+2） |

---

## 2. 变更清单

### 2.1 数据模型

- 迁移 `20261229110000_p1_runner_attestation`：`verification_runs.attestation JSONB`、`attestation_issuer TEXT`、`attestation_verified_at TIMESTAMP(3)`。
- 累计：**11 迁移 / 42 表 / 50 权限 / 5 角色 / 103 映射**。

### 2.2 后端与领域

- `domain/src/patch.ts`：`RUNNER_ATTESTATION_SCHEMA/VERSION`、`RUNNER_ATTESTATION_DEFAULT_MAX_AGE_SECONDS`、`RUNNER_ATTESTATION_MAX_FUTURE_SKEW_SECONDS`、`validateRunnerAttestationStatement()`、审计动作 `verification.attestation_rejected`。
- `backend/src/patches/attestation.ts`：`attestationRequired()`、`verifyRunnerAttestation()`（Ed25519 SPKI 公钥验签 canonical JSON）。
- `backend/src/patches/patches.service.ts`：验证完成校验并持久化证明；强制策略；视图输出 `attestation`；审计补充。
- `backend/src/patches/merge-authorization.service.ts` / `github-webhook.service.ts`：强制策略时无已验证证明的 PASSED 运行不可授权合并。
- `backend/src/work/sessions.service.ts` / `workflows.service.ts`：Session/Workflow 命令幂等化；控制器读取 `Idempotency-Key`。

### 2.3 SDK / CLI

- `packages/engineering-sdk`（新工作区包）：`client.ts`（`EngineeringClient`）、`types.ts`、`index.ts`、`client.test.ts`。
- `packages/ack-sdk/src/outbox.ts`：`AckOutboundQueue` / `InMemoryOutboundQueue` / `SqliteOutboundQueue`；`connector.ts` 接入 `outbox`/`outboxPath` + `close()`。
- `examples/connector-cli/relayforge-agent.mjs`：`verification submit --attestation <json file>`。

### 2.4 契约与环境

- OpenAPI：`VerificationRun.attestation`（nullable，required）、`CompleteVerificationRequest.attestation`（可选）、新增审计动作 `verification.attestation_rejected`；13 个写操作更新幂等元数据与 `IdempotencyKey` 参数；端点目录重新生成（132 操作不变）。
- `.env.example`：`VERIFICATION_TRUSTED_RUNNERS`（JSON：issuer → base64 DER SPKI Ed25519 公钥）、`VERIFICATION_REQUIRE_ATTESTATION`。
- `scripts/migration-test.mjs`：新增迁移名断言。

---

## 3. 验证结果

| 门禁 | 命令 | 结果 |
|---|---|---|
| 全量测试 + 覆盖率 + 防跳过 | `pnpm test:ci`（嵌入式 PostgreSQL 16，11 条迁移） | **54 文件 / 303 条 / 0 skipped**；覆盖率 lines 91.77% / stmts 90.35% / funcs 97.36% / branches 80.77% |
| 迁移测试（全新库 + 幂等重跑） | `TEST_DATABASE_URL=<fresh db> pnpm test:migration` | PASSED（11 迁移 / 42 表 / 50 权限 / 5 角色 / 103 映射） |
| 静态门禁 | `format:check`、`lint`、`typecheck`、`build`、`test:arch`、`check:secrets`、`check:authz`、`check:api-docs` | 见交付汇报 |
| 云端 CI | GitHub Actions（PR #5） | run `52447278577` **4/4 通过**：Quality gates / Migration test / Authorization & cross-tenant security / Dependency vulnerability scan |

---

## 4. 设计裁决与边界

1. **Attestation 证明什么**：证明"持有配置可信 Runner 私钥的主体为 `{repository, workflow, runId, headSha, verificationRunId, reportSha256, issuedAt}` 签过名"；不证明客观执行了测试。生产建议接 GitHub Actions OIDC / Artifact Attestation 或自托管 Runner，将签名密钥放进受控 Runner。
2. **默认不强制**：`VERIFICATION_REQUIRE_ATTESTATION` 默认关闭，避免破坏现有 Agent/人类验证流程；开启后对 PASSED/FAILED、合并授权与 Webhook 授权一致生效，且旧的无证明 PASSED 运行不能授权合并（失败闭合）。
3. **签名格式**：Ed25519 over `stableCanonicalJson(statement)`；私钥签名由 Runner 侧完成，平台只持有公钥；环境变量公钥为 base64 DER（SPKI）。公钥校验若类型非 Ed25519 直接拒绝。
4. **SDK 分包**：`packages/engineering-sdk` 完全独立于 `ack-sdk`，避免领域词汇进入 ACK 包（R3）；`ack-sdk` 只新增通用持久化出站队列。
5. **SQLite Outbox**：使用 Node 内置 `node:sqlite`，零外部依赖；`idempotency_key` 唯一约束保证重复入队无副作用；CLI 的独立脚本尚未改用 SDK/outbox（可后续接）。
6. **幂等重放与鉴权**：策略/成员校验仍在重放之前执行；状态校验移入幂等 handler，重放返回原始结果；`removeParticipant`/`close` 等 DELETE/终态命令重放不重复审计。

---

## 5. 残余与下一步

| 阶段 | 剩余项 |
|---|---|
| Phase 4 | RF-014 OTel traces/metrics/logs（当前仅 OBS-01a traceId 透传）；RF-015 真实 S3（Versioning/Copy 语义验证）+ 公网 Webhook；RF-016 备份恢复/故障注入/杀进程恢复矩阵；RF-017 非实现方独立安全审查 |
| Phase 4 部署 | 生产 Dockerfile / compose / 迁移 Job / 反向代理与 TLS / Secret 管理 / 健康与就绪检查 |
| Phase 3 余项 | 真实 Runner 接入（GitHub Actions OIDC/Artifact Attestation）、Agent Eval 场景扩展、SQLite outbox 接入 CLI |
| Phase 5–6 | Incident Pack 通用性验证、ACK 运行时抽取 / Domain Pack Manifest、开源 v0.1 门禁 |

**仍需人类/外部条件**：真实 S3 与 GitHub App/fine-grained PAT + Webhook 公网入口、独立审查人、部署目标与试点仓库。
