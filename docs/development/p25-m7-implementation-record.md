# P2.5 可用性补丁 + M7 Patch / Verification / Merge Authorization 实施记录

- **日期**：2026-12-28
- **分支**：`feat/m7-e2e-closure`
- **状态**：P2.5 ✅；M7 核心闭环 ✅（自动化验证 + 云端 CI + 真实 GitHub 仓库 dogfood 完成）
- **前置**：`main` `be4cb82`（Phase 2 控制台 + P1-01 云端 CI 已通过）
- **许可批准（D-07）**：用户于 2026-12-28 指示“按你推荐执行，高质量的完成这些任务”，视为批准 M7 领域权限扩展（7 项权限 + 16 条角色映射）。

## 1. P2.5 可用性与可追踪性补丁

| 交付 | 实现 | 验证 |
|---|---|---|
| 组织与成员入口 | 新控制台页 `#/setup`（`SetupPage`）：新建项目、创建人类成员、将组织成员加入项目并赋角色、查看组织/项目成员；空项目状态给出入口 | 现有 M1 API 集成测试；控制台类型检查 + 构建；`console-smoke` 回归通过（待本地全量） |
| 第二个人类审批 | 通过 `POST /organizations/:id/principals` 创建人类 + `POST /projects/:id/members` 加入为 `PROJECT_ADMIN`/`PROJECT_MEMBER`，解决 M7 合并审批必须“另一位人类”的前置条件 | 现有 M1 集成测试覆盖主体与成员管理 |
| 自动刷新 | DefectCase 详情、审批中心每 5 秒静默刷新（页面可见时），降低 dogfood #3 的手动刷新摩擦 | 前端类型检查；轮询不影响进行中的表单状态 |
| 结构化审计时间线 | 详情页审计事件 metadata 改为逐键 `<dl>` 键值展示（替代单行 JSON 摘要） | 前端类型检查 + 构建 |
| 描述可清空 | `PATCH /defect-cases/:id` 与 `PATCH /work-items/:id` 的 `description` 支持显式 `null` 清空（省略不变、空白仍 400）；控制台留空保存即清空；同步到关联 WorkItem | `tests/integration/p25-observability.integration.test.ts` |
| 审批列表信息 | 列表项显示发起人短 ID + 缺陷标题/补丁摘要（按 `resourceType` 映射），不再只有资源类型与短 ID | 前端类型检查 |
| OBS-01a 追踪透传 | `requestIdMiddleware` 接受/生成 `x-request-id` 与 `x-trace-id`（格式校验，非法回退 requestId），响应回显；`AsyncLocalStorage` 绑定请求上下文；审计 metadata 自动补 `traceId`（仅对象 metadata，不写载荷/凭证）；Outbox `message.dispatch` 载荷写入 Enqueue 时 `traceId`，Delivery 解析保留 | `p25-observability` 集成测试断言响应头、审计 metadata.traceId、Outbox payload.traceId |

## 2. M7 领域设计

### 2.1 聚合与不变式

- **DefectCase 终态不可变**：不在 `CONFIRMED` 上扩展生命周期；修复流程作为独立聚合 `PatchProposal → VerificationRun → 合并审批 Decision`，通过 `defectCaseId` / `workItemId` 关联。
- **PatchProposal**：仅可挂在 `CONFIRMED` 的 DefectCase；`patchArtifactId` 必须是同项目 `AVAILABLE`、调用者可读（`ack.artifact.read`）且 `artifactType = relayforge.engineering.patch` 的 Artifact；`repository` 为 `owner/name`、提交为 7–64 位小写十六进制 SHA、目标分支受限字符集；支持 `Idempotency-Key` 与 `supersedesPatchId`（替代时将旧提案置 `SUPERSEDED`、过期其 PENDING/APPROVED 授权、并在 GitHub 已启用时向旧 SHA 发布 `failure` 状态）。
- **VerificationRun**：`PENDING → PASSED / FAILED / ERROR`；验证者不能是补丁作者（创建与完成双重拒绝，`SELF_APPROVAL_FORBIDDEN`）；只有发起该验证运行的验证者本人可记录结果；完成时绑定 `headSha = patch.headSha`。
- **结构化测试报告（防自述通过）**：`PASSED` / `FAILED` 必须提供同项目 `AVAILABLE`、调用者可读、`artifactType = relayforge.engineering.test-report`、`contentType` 为 JSON、≤ 1 MiB 的 Artifact。服务端通过对象存储读取（有界缓冲）并严格校验闭合 JSON Schema：`schema=relayforge.engineering.test-report`、`schemaVersion=1.0`、`patchHeadSha == patch.headSha`、`status` 与声称结果一致、`tests` 四项为非负整数且和等于 total、`passed` 时 failed=0、`failed` 时 failed≥1、`environment.os/runtime` 非空 ≤100 字符、拒绝未知字段。`ERROR` 可无报告。`(createdAt,id)` 最新一条验证决定合并资格：若最新验证非 `PASSED` 或 `headSha != patch.headSha`，合并授权申请返回 409（失败回流/头部推进后必须重新验证）。
- **合并授权快照**：`MergeSnapshot` 绑定 `projectId/defectCaseId/patchProposalId/authorPrincipalId/repository/pullRequestNumber/targetBranch/baseCommit/headSha/patchArtifactId/patchArtifactSha256/verification{id,verifierPrincipalId,reportArtifactId,reportSha256,completedAt}`，`snapshotHash = SHA-256(stableCanonicalJson(snapshot))`。快照作为 ACK `Decision.payload = { snapshot, snapshotHash }` 持久化；`decisionType = relayforge.engineering.merge-authorization`、`resourceType = patch_proposal`、`action = relayforge.engineering.merge.execute`。默认有效期 3600s（DTO 60–86400s）。
- **审批职责分离**：审批仍走通用 `POST /decisions/:id/approve|reject`，复用人类专属 `ack.decision.decide` 与“发起人不可自批”；`merge.approve` 域权限授予 `PROJECT_ADMIN` 仅作展示/策略位，Agent 始终无法审批。提交人在审批前不可修改快照（无 PATCH 接口）。

### 2.2 GitHub 门禁（最小权限）

- 采用**绑定精确 SHA 的 required commit status** 方案：上下文 `relayforge/merge-authorization`。平台**不持有合并写权限**；分支保护要求该检查为 `success` 才允许合并，因此未批准时 GitHub 直接阻止合并；PR 新 commit 天然没有该状态，旧的批准自动失效（同时本平台在 `sync` / `webhook` 时过期旧 Decision 并向旧 SHA 发 `failure`）。
- `GITHUB_TOKEN` 存在且 `GITHUB_ALLOWED_REPOSITORIES` 非空时启用；仓库必须命中白名单（大小写不敏感），否则 403/不调用 GitHub；未配置时门禁为 no-op（`github.status=skipped`），本地/离线流程仍可跑通审批与快照失效逻辑。
- 申请合并授权时（启用 GitHub 且存在 PR 号）：读取 `GET /repos/{owner}/{repo}/pulls/{n}`，要求 PR `open`、未合并、`head.sha == patch.headSha` 且 `base.ref == targetBranch`，否则 409（不更新记录，提交新补丁/同步后再申请）。
- `sync` 端点：拉取 PR 当前 head；若变化则更新 `patch.headSha` 并审计 `patch.head_updated`，随后重算快照；`APPROVED` 且快照不匹配/过期/PR 不再开放 → Decision 置 `EXPIRED`、审计 `merge.authorization_invalidated`、向旧快照 SHA 发 `failure`；`APPROVED` 且匹配 → 向精确 SHA 发 `success` 并审计 `merge.authorization_synced`；`PENDING` 且已过期 → 置 `EXPIRED`；其他状态只返回评估结果不写 GitHub。
- Webhook `POST /api/v1/integrations/github/webhook`（公开端点）：强制 `X-Hub-Signature-256` HMAC-SHA256 常量时间校验（未配置 secret 时 503，签名错误 401）；`X-GitHub-Delivery` 在 `github_webhook_deliveries` 去重（事务内 `FOR UPDATE` + 唯一键，重放返回 `duplicate`）；`pull_request`：
  - `opened/reopened/synchronize/edited` → 更新 `headSha`、审计、过期该补丁全部 PENDING/APPROVED 合并授权；
  - `closed` + `merged` → 补丁 `MERGED`、记录 `mergedAt`、审计（含 merge commit SHA 与最近的 approved decision）；`closed` 未合并 → `WITHDRAWN`。
  - 事件处理与 delivery 记录在同一事务，失败回滚后 GitHub 可重试。

### 2.3 领域消息 Schema（`@relayforge/engineering-domain`，信封 `schema@1.0`）

`relayforge.engineering.patch.proposed`、`.verification.requested`、`.verification.submitted`、`.merge.authorized`（`ENGINEERING_PATCH_MESSAGE_SCHEMAS`，启动时由 `EngineeringPatchSchemaRegistrar` 注册；字段白名单、UUID/长度/仓库/提交模式校验）。

### 2.4 权限与迁移

- 新增权限 7 项：`patch.read` / `patch.manage` / `verification.read` / `verification.manage` / `merge.read` / `merge.request` / `merge.approve`。
- 角色映射 16 条：`PROJECT_ADMIN` 7、`PROJECT_MEMBER` 6（不含 `merge.approve`）、`PROJECT_VIEWER` 3（仅 read）。
- 迁移 `20261228090000_m7_patch_verification_merge`：`patch_proposals`、`verification_runs`、`github_webhook_deliveries` 三张领域表 + 2 枚举 + 索引/外键 + 权限/映射种子。累计 **41 表 / 50 权限 / 5 角色 / 103 映射 / 8 迁移**。
- R7 架构门禁白名单新增 `backend/src/patches/`（ADR-0018 的领域所属模块）。

### 2.5 API 契约

新增 8 个操作（OpenAPI 累计 **132 操作 / 97 path / 107 Schema**；授权清单 132 路由 = 5 公开 + 127 受保护，116 跨租户）：

| 方法与路径 | 权限 | 幂等 | 审计动作 |
|---|---|---|---|
| `GET /projects/{projectId}/patch-proposals` | `patch.read` | read-only | — |
| `POST /projects/{projectId}/patch-proposals` | `patch.manage` | `Idempotency-Key` | `patch.proposed` / `patch.superseded` |
| `GET /projects/{projectId}/patch-proposals/{patchProposalId}` | `patch.read` | read-only | — |
| `POST .../{patchProposalId}/verifications` | `verification.manage` | none | `verification.requested` |
| `POST .../{patchProposalId}/verifications/{verificationId}/complete` | `verification.manage` | none | `verification.completed` |
| `POST .../{patchProposalId}/merge-authorizations` | `merge.request` | `Idempotency-Key` | `merge.requested` |
| `POST .../{patchProposalId}/merge-authorizations/{decisionId}/sync` | `merge.request` | natural | `merge.authorization_synced` / `merge.authorization_invalidated` / `patch.head_updated` |
| `POST /integrations/github/webhook` | public（HMAC） | natural (delivery id) | webhook / head / merged / withdrawn |

## 3. 配置

见 `.env.example`：`GITHUB_TOKEN`、`GITHUB_ALLOWED_REPOSITORIES`（必填白名单，逗号分隔）、`GITHUB_API_BASE_URL`（默认 `https://api.github.com`）、`GITHUB_WEBHOOK_SECRET`、`GITHUB_MERGE_STATUS_CONTEXT`（默认 `relayforge/merge-authorization`）、`CONSOLE_BASE_URL`（target_url 与跳转）、`GITHUB_HTTP_TIMEOUT_MS`。Token 不落库、不进日志/审计/仓库。

## 4. 验证

| 项 | 结果 |
|---|---|
| 领域单元测试 | `domain/src/patch.test.ts`：14 条（常量/消息 Schema/报告校验/快照哈希稳定性） |
| M7 集成测试 | `tests/integration/patches.integration.test.ts`：6 条，覆盖创建权限/不可变定性、独立验证与报告服务端校验、快照哈希+自批禁止+同步+头部推进失效+重新验证、替代与旧状态撤销、Webhook HMAC/去重/head/merge/close、权限种子；GitHub 通过本地 HTTP 桩验证真实 `fetch` 路径、Bearer、JSON 载荷 |
| P2.5 集成测试 | `tests/integration/p25-observability.integration.test.ts`：2 条（trace 透传、描述清空） |
| 契约/安全 | `endpoint-governance` 132 操作元数据；`check:authz` 132 路由；跨租户安全测试覆盖 127 受保护/116 跨租户；OpenAPI 契约测试更新 |
| 覆盖率 | `pnpm test:ci`：**47 文件 / 263 条 / 0 skipped**；lines 91.84% / statements 90.16% / functions 96.79% / branches 80.45%；目录阈值（domain/artifacts/work/policy 等）全部通过 |
| 真实 GitHub dogfood | `wx4766/relayforge-dogfood` PR #1（public 沙箱，分支保护要求 `relayforge/merge-authorization`）：审批前 `mergeable_state=blocked`、merge API HTTP 405；管理员批准 + sync 后 commit status `success`；GitHub merge API 200（merge commit `7060ba9b`）；签名 webhook 投递后补丁 `MERGED`；详见 `dogfood-notes.md` Round 2 |
| 迁移/构建 | `pnpm test:migration` PASSED（41 表 / 50 权限 / 5 角色 / 103 映射 / 8 迁移，幂等重跑）；`pnpm build`、`pnpm format:check`、`pnpm lint`、`pnpm test:arch`、`pnpm check:secrets`、`pnpm check:authz`（132 路由）、`pnpm check:api-docs`（132 操作）通过 |

## 5. 已知限制与后续

- 真实 GitHub 仓库 dogfood 已完成（`wx4766/relayforge-dogfood` PR #1，见 `dogfood-notes.md` Round 2）；公网 Webhook 回调仍需公网可达地址，当前以 `sync` 拉取真实 PR + 对真实 merge 事实签名投递覆盖；生产建议 GitHub App / fine-grained PAT 与真实 S3。GitHub 免费账号私有仓库无法启用分支保护，dogfood 沙箱因此设为 public。
- 控制台当前通过人工上传结构化测试报告 JSON 完成验证（后端仍强制校验报告内容与 head SHA）；测试 Agent 可用 Connector SDK/CLI 调同样 API 自动提交。
- `merge.approve` 目前是域策略位与角色映射；实际审批人校验依赖通用 Decision 的人类专属 `ack.decision.decide` 与自批禁止。若后续要按域权限进一步限制审批角色，可在 M8 扩展 Decision 审批前钩子。
- M8/M9（生产化、可靠性矩阵、otlp 导出、ACK 抽取与第二领域验证）尚未开始。
