# RF-017 独立安全审查包（Review Pack）

> **日期**：2026-12-30
> **依据**：`RelayForge_顶级架构审视与实施路线图_v1.0.md` · Phase 4 / RF-017
> **状态**：🟡 **待非实现方复核**。本文件由实现方整理，仅用于降低审查启动成本，**不构成独立审查结论**。RF-017 关闭条件：未参与实现的审查人按本包完成复核并签署 §5。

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
| 审查提交 SHA | `<sha>` |
| 审查日期 | `<YYYY-MM-DD>` |
| 审查人 / 组织 | `<name>` |
| 复现命令结果 | `<test:ci 文件/用例数；覆盖率；迁移；S3 烟测；恢复演练>` |
| P0 问题（1–5） | 通过 / 风险 / 阻断（逐条） |
| P1 问题（6–12） | 通过 / 风险 / 阻断（逐条） |
| 部署面（13–15） | 通过 / 风险 / 阻断（逐条） |
| 新增风险 / 建议 | `<list>` |
| 最终结论 | ☐ 通过 ☐ 有条件通过（附条件） ☐ 不通过 |

---

## 6. 已知残余与边界（供审查人判断是否可接受）

| 项 | 现状 | 影响 |
|---|---|---|
| 独立实现方审查 | 尚未执行；本包仅做准备 | RF-017 保持 🟡，不宣称已独立认证 |
| 真实 Collector/后端联调 | 仅本地 OTLP 桩 + 配置入库 | 生产部署时需联调确认 |
| 公网 Webhook 穿透 | 沙箱环境通过 smee.io 中继完成真实 GitHub 投递验证；生产由 nginx 直接暴露 HTTPS | 中继路径不是生产路径，但 HMAC 校验与去重逻辑相同 |
| 备份演练自动化 | 手动/脚本触发，未接入定时任务 | 需在运维平台配置 cron/定时任务与异地归档 |
| 软件供应链 | 未做 SBOM/镜像签名；依赖由 pnpm lockfile 固定 | 发布门禁（RF-020）再处理 |
| 自动 instrumentation | 手工 span 覆盖关键路径 | 非安全缺陷，属可观测性完整性 |
