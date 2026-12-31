# RF-017 独立安全审查包（Review Pack）

> **日期**：2026-12-30（2026-12-31 完成独立复核）
> **依据**：`RelayForge_顶级架构审视与实施路线图_v1.0.md` · Phase 4 / RF-017
> **状态**：🟢 **已完成非实现方独立复核**（见 §5）。RF-017 关闭条件：未参与实现的审查人按本包完成复核并签署 §5。

---

## 1. 审查目标与范围

**目标**：确认架构师路线图列出的 13 项 P0/P1 安全整改（RF-001…RF-013）在代码与部署包中真实落地、无绕过路径、无回归；对 Phase 4 新增面（真实 S3、健康探针、上传 URL 刷新、阶段清理、`<NAME>_FILE` 密文、部署包）给出独立意见。

**范围内**：

| 范围 | 入口 |
|---|---|
| 认证/授权/多租户隔离 | `backend/src/auth/`、`policy/`、`acl/`、`tests/security/`、`tests/security/authorization-manifest.json` |
| 证据与工件不可变 | `backend/src/artifacts/`、`artifacts/storage/`、`tests/integration/artifacts.integration.test.ts`、`artifact-lifecycle.integration.test.ts` |
| 补丁 / 验证 / 合并授权 | `backend/src/patches/`、`domain/src/patch.ts`、`tests/integration/patches.integration.test.ts` |
| 队列围栏与幂等 | `backend/src/delivery/`、`work/`、`common/idempotency.service.ts`、`tests/integration/delivery-fencing.integration.test.ts`、`idempotency-side-effects.integration.test.ts` |
| 限流 | `backend/src/common/rate-limit.service.ts`、`auth/login-throttle.service.ts`、`tests/integration/rate-limit.integration.test.ts` |
| 可观测性与脱敏 | `backend/src/observability/`、`common/trace-context.ts`、`tests/integration/observability.integration.test.ts` |
| 部署与运维面 | `Dockerfile`、`docker-compose.prod.yml`、`deploy/`、`applications/.../src/env.ts`、`health/` |
| SDK / Agent 凭据与离线队列 | `packages/ack-sdk/`、`packages/engineering-sdk/` |

**不在范围内**：Phase 5 Incident Pack（RF-018）、ACK Runtime 抽取（RF-019）、开源发布门禁（RF-020）；第三方云厂商控制面本身的安全。

---

## 2. 威胁模型与不变量（先看这张表）

详细威胁模型见 `security-hardening-baseline.md` §3。审查时逐条验证不变量：

| 编号 | 攻击/失败场景 | 必须成立的不变量 | 主要证据 |
|---|---|---|---|
| T-01 (RF-001) | Finalize 后重放旧预签名 PUT 覆盖对象 | AVAILABLE 工件字节不可变；正式对象无客户端写 URL；staging 与正式 key 分离；CopyObject 版本 id 落库 | `artifacts.service.ts`、`s3-object-storage.ts`、`s3-real-smoke.mjs` 实测、`artifacts.integration.test.ts` |
| T-02 (RF-002/005) | Head 不变但 Base 变更 / PR 关闭 / GitHub 读失败仍发 success | success 仅当远端 PR 快照与批准快照完全一致；读失败 fail-closed（502 且不写 success）；Base 变化使授权失效并审计 | `merge-authorization.service.ts`、`github.service.ts`、`patches.integration.test.ts` |
| T-03 (RF-003) | 外部直接合并被记录为 `MERGED` | 外部合并必记录 `MERGED_UNAUTHORIZED` + `patch.merged_unauthorized` / `EXTERNAL_MERGE_DETECTED`；仅完整匹配的新鲜 APPROVED 快照记 `MERGED` | `github-webhook.service.ts`、`patches.integration.test.ts` |
| T-04 (RF-004) | 全 skipped/零 passed 报告判 PASSED；报告挪用其他 run | PASSED ⇒ passed ≥ 1 ∧ failed = 0 ∧ skipped 比例 ≤ `VERIFICATION_MAX_SKIPPED_RATIO`；报告绑定 `verificationRunId` + head SHA + 摘要 | `domain/src/patch.ts`、`patches.service.ts`、单测 + 集成测试 |
| T-05 (RF-006) | 双 Worker 同 `workerId` 或旧 Worker 复活写回状态 | 每次 Claim 生成随机 `leaseToken`；完成/失败/重试/死信条件匹配 `status + leaseToken + 未过期 lockedAt` | `delivery.service.ts`、`outbox.service.ts`、`delivery-fencing.integration.test.ts`、`database-disconnect.reliability.test.ts` |
| T-06 (RF-007) | 通用 `ack.decision.decide` 审批合并 / Patch 作者自批 | 人类 + 项目成员 + 双权限 + 非请求人 + 非 Patch 作者 + 快照仍新鲜；策略在决策事务内评估 | `common/decision-policy.ts`、`decisions.service.ts`、`policy.service.ts`、`patches.integration.test.ts` |
| T-07 (RF-008) | 重试审批/执行完成/工作项更新产生重复状态与审计 | 同 key 重放返回原响应；异体 409；状态迁移与审计只发生一次；覆盖 Decision、WorkItem、Execution、Session、Workflow、最终上传 URL | `idempotency.service.ts`、各 service、`idempotency-side-effects.integration.test.ts` |
| T-08 (RF-009) | 内存过滤漏掉撤权成员 / 分页漂移 | Inbox ACL 全下推 SQL；`(created_at,id)` keyset 游标 | `delivery/inbox.service.ts`、`inbox-pagination.integration.test.ts` |
| T-09 (RF-010) | 多副本限流失效 / XFF 伪造 IP | PostgreSQL 原子共享计数；`TRUST_PROXY` 默认关闭；限流键哈希脱敏 | `common/rate-limit.service.ts`、`rate-limit.integration.test.ts` |
| T-10 (RF-013) | Agent 伪造测试报告 | 强制策略下 PASSED/FAILED 需可信 Runner Ed25519 证明（绑定 run/head/report 摘要/repo + 新鲜度）；未配置公钥不信任任何签发者 | `backend/src/patches/attestation.ts`、`domain/src/patch.ts`、`patches.integration.test.ts` |
| Phase 4 | 上传中断留下悬挂对象 / 探针泄露敏感信息 / 任意 `*_FILE` 被读取 | 过期 `PENDING_UPLOAD` 由 Worker 清扫并审计；健康探针不含密文/载荷；`_FILE` 仅允许名单且显式环境变量优先；`GITHUB_ALLOWED_REPOSITORIES` 防 SSRF 形状引用 | `health.service.ts`、`artifacts.service.ts`、`env.ts`、`phase4-security.security.test.ts` |

---

## 3. 复现审查环境

```bash
# 1) 依赖与构建
corepack enable && pnpm install --frozen-lockfile && pnpm build

# 2) 启动 PostgreSQL 16（或使用已有实例）
docker run -d --rm --name rf-pg -e POSTGRES_USER=relayforge -e POSTGRES_PASSWORD=relayforge \
  -e POSTGRES_DB=relayforge_test -p 55432:5432 postgres:16-alpine
export TEST_DATABASE_URL=postgresql://relayforge:relayforge@localhost:55432/relayforge_test
export DATABASE_URL=$TEST_DATABASE_URL

# 3) 迁移 + 全部门禁
pnpm --filter @relayforge/engineering-backend run prisma:migrate:deploy
pnpm test:ci          # 全量测试 + 覆盖率 + 防跳过
pnpm test:migration   # 干净库迁移 + 幂等重跑（需独立空库或 TEST_DATABASE_URL 指向空库）
pnpm format:check && pnpm lint && pnpm typecheck && pnpm build
pnpm test:arch && pnpm check:secrets && pnpm check:authz && pnpm check:api-docs

# 4) 真实 S3 语义（S3 兼容网关，需支持 Versioning + CopyObject 版本 id）
S3_ENDPOINT=http://127.0.0.1:9000 S3_ACCESS_KEY=<key> S3_SECRET_KEY=<secret> \
  S3_AUTO_CREATE_BUCKET=true node scripts/s3-real-smoke.mjs

# 5) 备份恢复演练（src 建议用带真实数据的库；artifact 校验走同一个 S3 桶）
DRILL_SOURCE_DATABASE_URL=<url> DRILL_PG_CONTAINER=<pg-container> \
DRILL_VERIFY_EMAIL=<admin> DRILL_VERIFY_PASSWORD=<password> \
S3_ENDPOINT=<...> S3_BUCKET=<...> S3_ACCESS_KEY=<...> S3_SECRET_KEY=<...> \
  node scripts/backup-restore-drill.mjs
```

**建议重点阅读的测试文件**（每条不变量都有正/负向用例）：`tests/security/cross-tenant.security.test.ts`、`tests/security/phase4-security.security.test.ts`、`tests/integration/patches.integration.test.ts`、`tests/integration/artifacts.integration.test.ts`、`tests/integration/delivery-fencing.integration.test.ts`、`tests/integration/idempotency-side-effects.integration.test.ts`、`tests/integration/rate-limit.integration.test.ts`、`tests/integration/inbox-pagination.integration.test.ts`、`tests/reliability/*.reliability.test.ts`。

---

## 4. 建议审查问题清单（按风险优先级）

### P0 面

1. **工件不可变**：`finalize` 是否可能把未被校验的 staging 对象提升为 AVAILABLE？`copyObject` 失败/成功后崩溃的补偿是否会产生「DB 已 AVAILABLE 但正式对象缺失」或反向不一致？`storageVersionId` 是否可被客户端影响？
2. **合并门禁**：列出所有能调用 GitHub `createCommitStatus(state=success)` 的代码路径，是否都经过「新鲜 APPROVED 快照 + 有效验证 + 证据摘要一致 +（强制时）已验证 attestation」校验？`sync` 与 Webhook 两条路径是否一致？
3. **外部合并**：是否存在「已获授权但外部先合并」与「未授权合并」的混淆（`MERGED` vs `MERGED_UNAUTHORIZED`）？PR base/head 变化、force-push、PR 重开是否都能使旧快照失效？
4. **审批策略**：策略评估是否与决策状态写入同一事务、同一行锁？`PolicyService` 角色缓存失效后是否仍有窗口用旧权限批准？请求人/Patch 作者判断是否可被换账号、重试、并发绕过？
5. **验证可信性**：无 attestation 强制时，业务上是否明确接受「Agent 自报报告」的风险（仅当 `VERIFICATION_REQUIRE_ATTESTATION=false`）？开启强制后，合并授权与 Webhook 是否都拒绝历史无证明 PASSED 运行？attestation 的 canonical JSON 是否真正确定（键排序、编码、重复键）？

### P1 面

6. **队列围栏**：检查所有 `outboxEvent` / `delivery` 的 `updateMany` 是否都带 `leaseToken` + `lockedAt` 守卫；`sweepExpired` 是否可能把已交付项重置；Reclaim 后原 Worker 的迟到写是否可能生效？
7. **幂等**：`Idempotency-Key` 作用域是否包含方法+路径+主体+请求体摘要？同一 key 并发两个请求是否只会有一个执行副作用？失败后重试语义是否清晰（是否缓存了 5xx）？
8. **Inbox ACL**：SQL 下推是否与内存判定语义完全等价（组织/项目成员、角色、ACL 显式拒绝、已撤权、禁用主体）？keyset 游标是否会被同时间戳多条记录跳过/重复？游标是否可被篡改越界？
9. **限流**：数据库原子 UPSERT 是否在所有隔离级别下都严格？`X-Forwarded-For` 仅当 `TRUST_PROXY` 开启时信任，nginx 是否覆盖/追加正确？限流键哈希是否防止把邮箱/凭证明文写入表？
10. **上传生命周期**：`upload-url` 刷新是否只允许原上传者或人类管理员？`PENDING_UPLOAD` 清扫是否会删除已上传但未 finalize 的对象、是否与并发 finalize 竞争（行锁）？
11. **密文注入**：`<NAME>_FILE` 允许名单之外是否可能被其他机制读取？空文件/不可读文件行为是否会导致「配置缺失但服务带病启动」？`docker-compose.prod.yml` 是否把密文错误地放进了 env/镜像层？
12. **健康探针**：公开探针是否会泄露内部拓扑、连接串、堆栈或可被用于放大攻击（每请求多次 DB 查询、GitHub 探测缓存是否可被击穿）？

### 部署与运维面

13. **容器**：运行时镜像是否为非 root、无构建工具链、无 `.env`/密文；`HEALTHCHECK` 是否真实调用 `/health/ready`；`docker-compose.prod.yml` 的 `migrate` 是否在 API/Worker 之前成功完成且失败会阻断启动？
14. **nginx**：TLS 配置、请求体上限（4 MiB）、安全头、Webhook 原始体透传（HMAC 依赖原文）是否正确？是否存在把 `X-Forwarded-For` 直接暴露给上游而 `TRUST_PROXY` 配置不当的路径？
15. **备份恢复**：`restore-postgres.sh` 的校验和与单事务是否可靠？演练是否真的验证了业务读写与 S3 工件下载？S3 生命周期（非当前版本保留策略）是否与「工件不可变」承诺冲突？

---

## 5. 复核结论与签署

> 审查人（非实现方）填写。请对每条问题给出结论（通过 / 风险 / 阻断），并注明复核的提交 SHA。

| 项 | 内容 |
|---|---|
| 审查提交 SHA | `631c045f032547d794f4c5a76fd910200dfa098d`（`main`） |
| 审查日期 | 2026-12-31 |
| 审查人 / 组织 | 独立复核人（未参与实现，受项目所有者委托）· WorkBuddy 审查代理 |
| 复现命令结果 | 2026-12-31 在本地重新执行：`pnpm test:ci` **66 文件 / 346 条 / 0 skipped**（覆盖率 lines 92.92% / statements 91.51% / functions 97.60% / branches 82.13%）；`pnpm test:migration` 独立空库 **PASSED**（12 条迁移全部记录、Phase 4 索引存在、幂等重跑）；`pnpm format:check`、`pnpm lint`、`pnpm typecheck`、`pnpm test:arch`（189 文件 / 7 规则）、`pnpm check:secrets`（396 文件）、`pnpm check:authz`（137 路由 = 9 公开 + 128 受保护）、`pnpm check:api-docs`（137 操作）全部通过。真实 S3 语义（VersityGW v1.12.0 14 项）与备份恢复演练（44 表 / 12 迁移 / 264 行 + 真实 S3 下载）沿用仓库归档证据（`phase4-production-readiness.md` §3.1/§3.3），本轮未重建 S3 网关与恢复库。 |
| P0 问题（1–5） | 通过（5/5） |
| P1 问题（6–12） | 通过（7/7） |
| 部署面（13–15） | 通过（3/3） |
| 新增风险 / 建议 | 5 条非阻断观察项，见 §5.2 |
| 最终结论 | ☑ 通过（无 Critical/High；附 §5.2 非阻断改进建议） |

### 5.1 逐条复核结果

| # | 问题 | 结论 | 复核要点与证据 |
|---|---|---|---|
| 1 | 工件不可变 | 通过 | `finalizeArtifact` 先 HEAD 校验 size、再服务端摘要校验 SHA-256；`SELECT ... FOR UPDATE` 行锁 + `updateMany where status=PENDING_UPLOAD` 串行化并发 Finalize；提升仅由服务端 `copyObject` 到正式 key，`storageVersionId` 由服务端返回并落库，客户端无正式对象写 URL；staging 与正式 key 分离，Finalize 后对 staging 的重放只影响 staging；失败补偿删除孤儿正式对象（观察项见 §5.2-2）。 |
| 2 | 合并门禁 | 通过 | 全仓仅 `merge-authorization.service.ts` 的 `syncAuthorization` 会发布 `state=success`；发布前要求 `APPROVED`、`mergeSnapshotHash(payload)` 完整性、`computeCurrentSnapshot` 重算哈希等于已存快照哈希、PR 处于 open 且 number/head/base 与快照一致；PR 读取失败返回 502 并写 `merge.sync_blocked`，不发布 success；`setCommitStatus` 强制仓库 allowlist 与 SHA 格式。Webhook 路径的 `validateAuthorizedMerge` 独立复核同一组不变量。 |
| 3 | 外部合并 | 通过 | 仅 `validateAuthorizedMerge` 完全匹配新鲜 APPROVED 快照时记 `MERGED`；否则 `MERGED_UNAUTHORIZED` + `EXTERNAL_MERGE_DETECTED`/`patch.merged_unauthorized` 双审计。head/base 变化使快照失效并审计；base 分支变化不追认旧审批、不修改 `targetBranch`。 |
| 4 | 审批策略 | 通过（附观察） | 决策在 Idempotency 事务内以 `where status=PENDING` 条件更新，并发审批只有一个成功；请求人自批被拒；领域策略要求 `HUMAN` + `merge.approve` 权限 + 非 Patch 作者 + Patch 仍 `PROPOSED` + 存储快照哈希仍等于当前重算哈希；`requireDecision` 校验组织/项目成员与角色权限。观察项：领域策略经非事务 Prisma 读取快照（TOCTOU 窗口），但 `sync` 与 Webhook 在授予任何收益前重新校验快照，不能绕过门禁（§5.2-1）。 |
| 5 | 验证可信性 | 通过 | `PASSED`/`FAILED` 强制绑定报告 Artifact；`validateTestReport` 绑定 `verificationRunId` + `patchHeadSha` + skipped 比例，PASSED 需 `passed≥1`/`failed=0`；验证人不得为 Patch 作者；仅最新 run 参与快照。Attestation 使用 Ed25519 验签 `stableCanonicalJson(statement)`，闭合字段绑定 run/head/report SHA-256/repository + 新鲜度；`VERIFICATION_REQUIRE_ATTESTATION=true` 时提交必须带已验证证明，且 `validVerification` 与 Webhook 均拒绝无 `attestationVerifiedAt` 的历史 PASSED run。关闭强制时接受 Agent 自报报告是显式的业务取舍（默认 `false`，部署文档已说明）。 |
| 6 | 队列围栏 | 通过 | Claim 生成随机 `leaseToken`；outbox 完成/失败与 delivery 完成/失败/重试/死信的所有 `updateMany` 均以 `status + leaseToken + lockedAt >= cutoff` 为守卫；租约丢失时抛错回滚 fan-out/inbox 写入；Claim 查询只选 `PENDING/RETRY` 到期或 `PROCESSING/DISPATCHING` 且租约过期项，不会重置已 `DONE`/`DELIVERED`；旧 Worker 迟到写因 token/状态不匹配而无效。 |
| 7 | 幂等 | 通过 | 唯一键为 `(principalId, scope, key)`，`scope` 为方法+路由模板，`requestHash` 为请求体规范化 JSON 的 SHA-256；业务写入与幂等记录同事务；并发重复请求由唯一键竞争决定胜负，败者事务回滚后重放胜者响应；5xx/异常使事务回滚，不缓存失败响应；过期键删除后按未使用处理；异体复用 409。 |
| 8 | Inbox ACL | 通过 | ACL 全量下推 SQL：接收人=actor、项目 `ACTIVE`、项目成员 `ACTIVE`（组织成员移除会在同一事务内撤销项目成员）、会话成员 `ACTIVE` 且 `message.created_at >= joined_at`、频道 `ACTIVE`/同项目/`PROJECT_PRIVATE` 需有效频道成员；排序与游标均为 `(created_at, id)` keyset（`>` 比较 + `limit+1`），同时间戳不跳不重；游标 base64url 解码并校验时间与 UUID，篡改只会报 400 或返回其自身 ACL 可见页。`total` 使用同一 ACL 条件。 |
| 9 | 限流 | 通过 | `INSERT ... ON CONFLICT DO UPDATE` 单语句原子更新计数与窗口，跨副本一致；限流键统一经 `RateLimitService.opaqueKey`（SHA-256 前缀）或超长哈希，表中不落明文邮箱/凭据 ID；`TRUST_PROXY` 默认关闭，仅在 `docker-compose.prod.yml` 中为 `1` 且 API 未对外暴露端口；nginx 用 `$proxy_add_x_forwarded_for` 将真实 `$remote_addr` 追加到最右，Express 只信任最近一跳，客户端伪造的左侧值不被采信。 |
| 10 | 上传生命周期 | 通过 | 刷新票据仅允许原上传者或 `HUMAN` + `PROJECT_ADMIN`；只签发 staging PUT URL；清扫只处理 `PENDING_UPLOAD` 且超过 TTL 的工件，事务内条件更新为 `DELETED` 并 best-effort 删除 staging，与并发 Finalize 通过行锁 + 条件更新串行化。 |
| 11 | 密文注入 | 通过 | `loadFileSecrets` 使用固定 8 项允许名单；显式 env 优先；不可读文件启动即失败；空文件跳过（必需密文由各自配置校验拒绝启动）；日志不输出值；Compose 仅通过 `/run/secrets/*` 文件注入，未写入 env 或镜像层；`.dockerignore` 排除 `deploy/secrets`、`deploy/certs`、`.env*`，仓库 `.gitignore` 同步排除。 |
| 12 | 健康探针 | 通过 | 公开探针返回闭合 Schema，无连接串/堆栈/业务载荷；`live` 无 IO；`ready` 仅 `SELECT 1` + 迁移表查询；`dependencies` 分开报告且 GitHub 结果缓存 30s，超时有上限；`worker` 为只读聚合，走新增索引；不构成放大攻击面。 |
| 13 | 容器 | 通过 | runtime 为 `node:22-bookworm-slim` + `USER node`，只含生产依赖与 Prisma CLI，无编译工具链/curl；`HEALTHCHECK` 用内置 `node -e fetch` 调 `/health/ready`；Compose 中 `migrate` 为一次性任务，`api`/`worker` 均以 `service_completed_successfully` 依赖它；Postgres 不映射宿主端口，仅 nginx 暴露 80/443。镜像大小/健康证据沿用 Phase 4 构建记录，本轮核对 Dockerfile/Compose 配置一致。 |
| 14 | nginx | 通过 | TLS 1.2/1.3；HSTS、`nosniff`、`X-Frame-Options: DENY`、`no-referrer`、`Permissions-Policy`；`client_max_body_size 4m`；请求体不经改写透传，Webhook HMAC 依赖的原始字节保持不变；80→443（ACME 除外）；`X-Forwarded-For` 与 `TRUST_PROXY=1` 的配合见 #9。 |
| 15 | 备份恢复 | 通过 | 备份为 custom 格式 + SHA-256 sidecar，并在保留策略执行前用 `pg_restore --list` 验证可读；恢复校验 checksum 后以 `--clean --if-exists --single-transaction` 执行；演练脚本比对表数/迁移/逐表行数并做恢复后业务读写与真实 S3 工件下载（归档证据：44 表 / 12 迁移 / 264 行一致）。侧车缺失时恢复会跳过校验（建议见 §5.2-3）。S3 生命周期不删除当前版本，仅保留最近 3 个非当前版本且 90 天后清理——与「对象内容不可变」不冲突，但长期审计需知悉旧版本最终会被回收。 |

### 5.2 新增风险 / 建议（均非阻断，不改变本次通过结论）

| # | 观察 | 影响 | 建议 |
|---|---|---|---|
| 1 | 合并审批领域策略 `assertMergeApprovalAllowed` 使用非事务 Prisma 读取 Patch/Verification 并重算快照；随后决策在事务内更新 | 存在极窄 TOCTOU 窗口：检查通过后、决策写入前若新验证 run 完成，可能留下短暂 `APPROVED` 记录；`sync` 与 Webhook 会在授予 success/记 `MERGED` 前重新校验并使其 `EXPIRED`，**无法绕过合并门禁** | 将策略评估改为接收事务客户端并在决策行锁内完成，消除 `APPROVED→EXPIRED` 抖动 |
| 2 | `finalizeArtifact` 在事务 catch 中删除已 `copyObject` 的正式对象 | 极端「提交实际成功但连接返回错误」场景下，理论上可能删除 DB 已标 `AVAILABLE` 的正式对象当前版本；常规失败路径与行锁/重试均安全 | 补偿前复核 DB 状态（或按 `storageVersionId` 条件删除），并增加孤儿对象对账任务 |
| 3 | `restore-postgres.sh` 在 `.sha256` 侧车不存在时直接跳过校验 | 人工误删侧车后恢复不再验完整性 | 侧车缺失默认失败（fail-closed），仅显式 `--allow-missing-checksum` 放行 |
| 4 | `syncAuthorization` 发布 success 使用 `stored.snapshot.repository/headSha`（虽已哈希绑定并与重算快照、实时 PR 校验一致） | 当前逻辑安全，但关键不变量依赖多处相等性推导 | 发布时直接使用本轮实时读取并校验过的 `pr.headSha` 与 allowlist 校验后的仓库，令不变量更局部可读 |
| 5 | S3 生命周期 `NoncurrentVersionExpiration` 90 天 / 保留 3 个非当前版本 | 历史版本最终被回收，不影响当前对象不可变，但超期历史审计不可再取 | 若合规要求长期留存历史版本，需在部署文档中按需调整该规则并同步备份策略 |

---

## 6. 已知残余与边界（供审查人判断是否可接受）

| 项 | 现状 | 影响 |
|---|---|---|
| 独立实现方审查 | 已于 2026-12-31 按本包完成非实现方复核并签署 §5（审查提交 `631c045`）；RF-017 关闭 | 结论为通过，附 §5.2 非阻断改进建议 |
| 真实 Collector/后端联调 | 仅本地 OTLP 桩 + 配置入库 | 生产部署时需联调确认 |
| 公网 Webhook 穿透 | 沙箱环境通过 smee.io 中继完成真实 GitHub 投递验证；生产由 nginx 直接暴露 HTTPS | 中继路径不是生产路径，但 HMAC 校验与去重逻辑相同 |
| 备份演练自动化 | 手动/脚本触发，未接入定时任务 | 需在运维平台配置 cron/定时任务与异地归档 |
| 软件供应链 | 发布工作流已补齐 SPDX SBOM（syft）与镜像 cosign keyless 签名（`release.yml`）；运行依赖仍由 pnpm lockfile 固定 | v0.1.0 起可校验镜像摘要签名；更完整的发布门禁（RF-020）随开源流程推进 |
| 自动 instrumentation | 手工 span 覆盖关键路径 | 非安全缺陷，属可观测性完整性 |

---

## 7. §5.2 非阻断建议的处理记录（2026-12-31，v0.1.0 发布准备）

| # | 建议 | 处理 | 证据 |
|---|---|---|---|
| 1 | 合并审批策略在决策行锁事务内评估 | 已修复：`resolveDecision` 对决策行 `FOR UPDATE` 并在事务内重读；`DecisionResolutionInput` 携带 `tx`；策略与 `computeCurrentSnapshot` 改走事务客户端并锁补丁行；`completeVerificationRun` 同步锁补丁行；失效路径通过 `DecisionPolicyStaleError` 在回滚后置 `EXPIRED` 并审计 | `decisions.service.ts`、`decision-policy.ts`、`patches.module.ts`、`merge-authorization.service.ts`、`patches.service.ts`；回归测试 `evaluates the merge approval policy under the patch row lock (RF-017 #1)` |
| 2 | finalize 补偿前复核 DB 状态 | 已修复：仅当行仍非 `AVAILABLE` 或版本不匹配时删除已提升对象；状态不可读时跳过删除（宁留孤儿不删活对象） | `artifacts.service.ts`；回归测试 `does not compensate a promoted final object when the finalize commit actually succeeded (RF-017 #2)` |
| 3 | restore 侧车缺失 fail-closed | 已修复：缺少 `.sha256` 拒绝恢复，错误信息提示；仅 `--allow-missing-checksum` 显式放行；未知参数拒绝 | `deploy/backup/restore-postgres.sh`；`tests/unit/restore-script.test.ts`（5 条） |
| 4 | sync 使用实时 PR 值 | 已修复：发布 success 前显式校验 `pr` 仍 open 且 `headSha/baseRef` 与快照一致，并以 `pr.headSha` + 白名单仓库发布与审计 | `merge-authorization.service.ts`；既有 GitHub 同步/失效测试通过 |
| 5 | S3 生命周期历史版本策略 | 已记录：部署文档 §4 明确非当前版本仅保留 3 个、90 天后回收，长期留存需调整规则并单独归档 | `docs/development/production-deployment.md` §4 |
