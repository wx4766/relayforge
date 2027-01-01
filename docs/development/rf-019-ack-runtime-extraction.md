# RF-019 — ACK Runtime 抽取、Domain Pack Registry 与迁移目录分治（Q-08）

> **日期**：2027-01-01 · **阶段**：Phase 6 · **分支**：`feat/rf-019-ack-runtime-extraction` → `main`
> **目标**：把可复用的 ACK 运行时内核从宿主应用中抽为独立包，引入 Domain Pack Manifest/Registry，并关闭 `Q-08`（ACK Core 与 Domain Pack 迁移分目录管理）。

---

## 1. 结论

**通过。** `@relayforge/ack-runtime`（零领域词、零 Nest/DB 依赖）承载通用 Schema Registry、策略纯函数、退避/租约原语、Manifest 校验、Domain Pack Registry 与迁移目录计划；宿主后端 3 处真实消费该包（非并列重复实现）。两个 Domain Pack（`relayforge-engineering`、`relayforge-it-incident`）均由 Registry 统一注册与契约冲突校验。13 条迁移物理拆分为核心 10 条 + 工程领域 3 条，`scripts/migrate-all.mjs` 做边界校验并在全局时间序下调用原生 `prisma migrate deploy`，CI 与生产镜像路径均已实测。

---

## 2. 交付物

| 文件 | 作用 |
|---|---|
| `packages/ack-runtime/src/primitives.ts` | `SchemaRegistry`、`evaluateRolePermission`、`isHumanOnlyPermission`、`isAclControllablePermission`、`computeBackoffSeconds`、`isLeaseExpired` |
| `packages/ack-runtime/src/manifest.ts` | `DomainPackManifest` 类型与 `validateDomainPackManifest`（apiVersion、兼容区间、契约唯一性、迁移归属、零侵入 `extensibility`） |
| `packages/ack-runtime/src/registry.ts` | `DomainPackRegistry`：注册/查询/兼容性校验/契约冲突检测；`ack.*` 通用契约允许跨 Pack 共享 |
| `packages/ack-runtime/src/migrations.ts` | `classifyMigrations` / `buildOrderedMigrationPlan`：分目录分类与全局时间序部署计划（Q-08） |
| `domain-packs/relayforge-engineering/domain-pack.yaml` | Engineering Pack 正式 Manifest（10 个消息契约、4 个 Artifact 类型、2 个决策类型、5 张领域表） |
| `domain-packs/relayforge-engineering/migrations/` | 3 条领域迁移（由后端 `prisma/migrations` 物理迁入） |
| `scripts/migrate-all.mjs` | 统一迁移入口：自动校验核心/领域表边界，合并到临时 Prisma 目录执行原生 `migrate deploy`（保持 `_prisma_migrations` checksum 不变）；兼容工作区与生产镜像两种目录布局 |
| `tests/unit/domain-pack-registry.test.ts` | 两个 Manifest 注册、契约与代码对齐、迁移目录分治校验（3 条） |
| `packages/ack-runtime/src/index.test.ts` | 运行时原语/Manifest/Registry/迁移计划单测（7 条，新包 lines 98.48%） |

### 宿主真实消费（非死代码）

| 宿主文件 | 消费的 ACK Runtime 原语 |
|---|---|
| `applications/.../backend/src/messaging/schema-registry.service.ts` | `extends SchemaRegistry<MessageSchemaDefinition>`，移除重复的 Map 与 key/sort 实现 |
| `applications/.../backend/src/policy/policy.service.ts` | `isHumanOnlyPermission`、`isAclControllablePermission`、`evaluateRolePermission`（Role 权限缓存热路径零额外分配） |
| `applications/.../backend/src/delivery/backoff.ts` | `deliveryRetryDelaySeconds` 委托 `computeBackoffSeconds` |

### 迁移入口切换

`backend/package.json` 的 `prisma:migrate:deploy`、`scripts/migration-test.mjs`、`scripts/backup-restore-drill.mjs` 与 `docker-compose.prod.yml` 均统一调用 `scripts/migrate-all.mjs`；`Dockerfile` runtime 阶段新增 `COPY scripts/migrate-all.mjs` 与 `COPY domain-packs`。

---

## 3. Q-08 迁移分目录明细

| 归属 | 目录 | 迁移 | 说明 |
|---|---|---|---|
| ACK Core | `applications/.../backend/prisma/migrations`（10 条） | `init`、`m1_ack_foundation`、`m2_collaboration`、`m3_reliable_delivery`、`m4_durable_work`、`m5_evidence`、`p0_evidence_immutability`、`p1_lease_tokens_and_rate_limit`、`phase4_health_indexes`、`p1_ops_dlq_replay` | 仅创建/修改 ACK 通用表 |
| Engineering Pack | `domain-packs/relayforge-engineering/migrations`（3 条） | `m6_defect_case_domain`、`m7_patch_verification_merge`、`p1_runner_attestation` | 创建/修改 `defect_cases`、`defect_case_evidence`、`patch_proposals`、`verification_runs`、`github_webhook_deliveries` |

**边界核查发现**：历史迁移 `20261229110000_p1_runner_attestation` 只 `ALTER TABLE "verification_runs"`（领域表），此前与核心迁移混放；分目录时按实际 SQL 引用归位到 Engineering Pack，并由 `migrate-all.mjs` 对两个方向（核心→领域、领域→核心）做自动拒绝校验。

---

## 4. 验证证据

| 项 | 结果 |
|---|---|
| `pnpm test:migration`（独立空库 + 幂等重跑） | **Migration test PASSED**：13 迁移 / 44 表 / 51 权限（40 ACK + 11 Engineering）/ 5 角色 / 104 授权；重跑 `No pending migrations to apply` |
| `scripts/migrate-all.mjs` 边界校验 | 核心迁移触碰领域表 0；领域迁移触碰核心表 0；全局时间序 13 条 |
| 类生产镜像（`pnpm deploy --prod /out` 布局）迁移验证 | `relayforge:rf019-verify`（基于 `prod-drill` 注入新脚本与 domain-packs）：`All migrations have been successfully applied`，13 迁移 / 44 表，重跑幂等 |
| `pnpm test:ci` | **86 文件 / 408 条 / 0 skipped**（较 RF-018 的 84 / 398 为 **+2 文件 / +10 条**）；覆盖率 lines **93.01%**（+0.09pp）、stmts **91.65%**（+0.12pp）、funcs 97.69%、branches **82.71%**（+0.38pp）；`ack-runtime` lines 98.48% |
| 静态门禁 | `format:check`、`lint`、`typecheck`、`test:arch`（221 文件 / 7 规则）、`check:secrets`（483 文件 / 5 规则）、`check:authz`（139 路由）、`check:api-docs`（139 操作）、`build` 全过 |
| 领域词边界 | `tests/unit/it-incident-pack.test.ts` 已把 `ack-runtime` 纳入 ACK 包零领域词扫描 |

> **沙箱限制说明**：完整 `docker build --target runtime` 两次均受外网 registry 抖动影响（Docker Hub TLS 握手超时 / corepack 下载 pnpm 超时），故采用本地已构建的生产基础镜像 `relayforge:prod-drill` 注入相同 Dockerfile COPY 资产并复刻迁移分目录布局，验证 `/app/prisma`、`/app/domain-packs`、`/app/scripts/migrate-all.mjs` 与 `/app/node_modules/prisma/build/index.js` 的真实容器执行路径；CI 的 `image` job 会在云端完整重建镜像。

---

## 5. 与 RF-020 的关系

ACK Runtime 与 Domain Pack Manifest/Registry 就绪后，RF-020 开源 v0.1 门禁可基于这些契约生成发布清单、SBOM 与社区文档；`Q-08` 关闭后，后续新增领域表必须落在对应 `domain-packs/<id>/migrations` 并通过 `migrate-all.mjs` 的边界校验。
