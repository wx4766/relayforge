# RelayForge 里程碑推进表

> **更新日期**：2026-12-26
> **当前分支**：`feat/m3-reliable-delivery`
> **当前阶段**：M2.5 收口完成 → M3 Reliable Delivery 核心闭环完成（补全项待续）
> **维护规则**：每轮迭代结束更新本表；未验证的能力一律不得标 ✅。

## 状态图例

| 符号 | 含义 |
|---|---|
| ✅ | 已完成并有可复现的验证证据（命令输出 / 测试计数） |
| 🟡 | 进行中（有已落地部分，未全部验收） |
| ⬜ | 未开始 |
| ⛔ | 等待人类决策后才能继续 |

## 1. 总览

| 里程碑 | 目标 | 状态 | 可验证证据 | 下一步 |
|---|---|---|---|---|
| **M0 工程基线** | Monorepo、CI、AGENTS.md、ADR-0001~0017、测试/迁移/安全检查设施 | ✅ | `pnpm check`、`pnpm build` | — |
| **M1 ACK Foundation** | 身份认证、组织/项目/团队、成员与 RBAC/ACL、跨租户越权基线 | ✅ | 提交 `696ae87` + `6a39816`；全量 101 条测试（当时） | — |
| **M2 ACK Collaboration** | Agent Registry、会话、频道/公告、消息/线程 | ✅ | 提交 `7f66333` + `8d7074e`；合入 `main` `2dab08d`；全量 141 条测试 | — |
| **M2.5 收口** | 审计发现的契约/文档/门禁缺口 | ✅ | 81 操作 `x-ack-*` 元数据 + 端点目录；授权脚本支持多控制器；权限目录/索引/前端文案修正 | — |
| **M3 Reliable Delivery** | Outbox/Inbox、Delivery/Receipt、重试/DLQ、幂等键、Connector SDK、公告异步 Fan-out | 🟡 | 28 文件 166 条测试；迁移 4 条/28 表；OpenAPI 81 操作；Connector CLI 实跑 | 补全项见 §4，随后准备 M4 |
| **M4 Durable Work** | WorkItem、Execution/Lease/Fencing、Collaboration Session、Workflow/Decision | ⬜ | — | 待 M3 后启动 |
| **M5 Evidence** | Artifact 元数据/ACL/Provenance、对象存储、短期访问 URL | ⬜ | — | 待 M4 后启动 |
| **M6 Engineering Pack** | DefectCase 状态机、证据协作、定性 | ⬜ | 仅 `domain` 常量基线 | — |
| **M7 End-to-End** | Patch、Verification、Git/CI、人类合并审批 | ⬜ | 仅 `integrations` 常量基线 | — |
| **M8 Hardening** | 安全/可靠性/规模测试、Agent Eval、RLS、OTel | ⬜ | — | — |
| **M9 Extraction** | Domain Pack Manifest、Contract Registry、第二领域验证、发布 | ⬜ | — | — |

**全局门禁基线（2026-12-26 M3 提交前实跑）**：`pnpm check` 通过（70 passed / 96 skipped）；全新 PostgreSQL 上 `pnpm test:migration` PASSED（28 表、25/5/46 种子、`messages_immutable` 触发器、4 条迁移记录、幂等重跑）；全量测试 `28 files / 166 tests passed`；`pnpm build`、`pnpm check:audit` 通过。

## 2. 现在盯这一屏（当前迭代清单）

| # | 事项 | 状态 | 验收标准 |
|---|---|---|---|
| A1 | OpenAPI 81 个操作补齐端点治理元数据（主体/权限/范围/幂等/审计/是否允许 Agent） | ✅ | 每个 operation 都有 `x-ack-*` 字段；端点治理契约测试与 `pnpm check:api-docs` 通过 |
| A2 | 授权覆盖脚本支持多控制器解析并验证 | ✅ | 同文件两个 `@Controller` 时正确解析并报缺失；`pnpm check:authz` 81 路由通过 |
| A3 | 文档索引、README、前端 M0 过期文案修正 | ✅ | `docs/README.md` 收录 M1/M2/M3 记录；前端文案改为 Phase 1 |
| A4 | 权限目录变更记录（M2 扩展留痕 + 后续变更需批准） | ✅ | `docs/development/permission-catalog.md` 记录 25 权限/5 角色/46 映射与变更流程 |
| A5 | 待决设计问题收敛（见 §6） | ⛔ | 需要老汪确认的项在 §6 标出 |
| B1 | M3 最小送达闭环（Outbox→Delivery→Inbox→Receipt） | ✅ | 消息与 Outbox 同事务；Dispatcher 租约可恢复；重复/回放事件不重复投递 |
| B2 | Idempotency-Key 幂等键 | ✅ | 消息/公告 5 个写接口支持；顺序/并发重放、请求体冲突 409；其余写接口待扩展 |
| B3 | 公告异步 Fan-out（按 AudienceSnapshot） | ✅ | 请求线程不等待受众；调度时二次校验；撤权主体不产生 Delivery |
| B4 | Reference Connector CLI 与金色路径 E2E | ✅ | 真实 HTTP 下完成 认证→轮询 Inbox→ack→process→发消息→心跳；CLI 子进程验证；离线缓冲与本地重放由 SDK 单测覆盖 |

## 3. M0–M2 已完成清单（验收留痕）

### M0 工程基线 ✅

- [x] pnpm workspace、TS strict、ESLint、Prettier、Docker Compose（PostgreSQL 16 + MinIO）
- [x] 目录：`packages/ack-{core,api,sdk,adapters}`、`applications/relayforge-engineering/{backend,frontend,domain,integrations}`、`tests/*`、`scripts/*`
- [x] `AGENTS.md`、`CONTRIBUTING.md`、`SECURITY.md`、`CODE_OF_CONDUCT.md`、`CODEOWNERS`、Issue/PR 模板、CI 四个 job
- [x] ADR-0001~0017 基线；架构边界 6 条规则、密钥扫描、契约/迁移/授权覆盖门禁

### M1 ACK Foundation ✅

- [x] M1-01 身份：Argon2id、HS256 JWT、刷新令牌轮换/重用检测、`tokenVersion` 即时撤销、Agent 一次性密钥
- [x] M1-02 工作区：Organization / Project / Team、成员关系、禁用、多组织规则
- [x] M1-03 授权：16 权限基线、5 系统角色、RBAC + 资源 ACL（默认拒绝/六步授权链/最后管理员保护）
- [x] M1-04 越权基线：双租户夹具、授权清单、逐路由 401/跨租户拒绝、状态零变更、CI `authorization` job
- [x] 评审 R-01~R-13 全部修复（`docs/development/m1-review.md`）

### M2 ACK Collaboration ✅

- [x] M2-01 Agent Registry：生命周期与 `presence.online` 分离、心跳、暂停/恢复/撤销
- [x] M2-02 Conversation：DIRECT/GROUP、成员管理、`joinedAt` 历史可见性
- [x] M2-03 Channel/Announcement：三种频道、成员与幂等订阅、受众快照冻结、更正重解析
- [x] M2-04 Message/Thread：统一信封、Schema Registry、未知 Schema 策略、append-only 触发器、单层线程、分页
- [x] 权限扩至 25 项 / 46 条映射；OpenAPI 77 操作 / 59 Schema；授权清单 73 受保护路由（65 跨租户）
- [x] 评审 R2-01~R2-10 全部修复（`docs/development/m2-review.md`）

## 4. M3 Reliable Delivery（进行中）

**设计约束**：ADR-0005（PostgreSQL Transactional Outbox、`SKIP LOCKED` Dispatcher、At-least-once、DLQ）、ADR-0006（Outbound-first Connector）、ADR-0010（`Idempotency-Key`）、ADR-0011（轮询必需 / SSE 可选 / WebSocket 延后）、ADR-0016（At-least-once + 幂等）。

**执行方式**：先薄切穿通，再补全。每个子项完成即更新状态。

| EPIC | 能力 | 薄切范围（先做） | 后补（不阻塞闭环） | 状态 |
|---|---|---|---|---|
| M3-01 | Outbox / Inbox / Dispatcher / 幂等 | ✅ 同事务 Outbox、`SKIP LOCKED`、Inbox、5 个消息/公告写接口幂等键；租约回收 | 🟡 其余写接口幂等、幂等记录清理、DLQ 运营重放 | 🟡 |
| M3-02 | Delivery / Receipt | ✅ 每接收方 Delivery、七态状态机、尝试计数、指数退避、DLQ、Delivery 查询与 Inbox 回执 | 更细粒度读取回执 | ✅ |
| M3-03 | Connector SDK | ✅ 认证/401 重认证、轮询、ack/process、发消息/回复（幂等键）、心跳、本地有限缓冲（Linux 验证） | Artifact 上传（M5 依赖）、多语言/打包分发 | 🟡 |
| M3-04 | 公告异步 Fan-out | ✅ 冻结快照异步 Fan-out、分块创建、调度时二次授权校验 | 速率限制、运营重放界面、进度聚合 | 🟡 |
| M3-05 | 参考 Connector CLI | ✅ CLI 真实进程 + 金色路径 E2E（真实 HTTP） | SSE 可选通知（ADR-0011 可选项） | ✅ |

**M3 验收要点**：消息与 Outbox 同事务；Dispatcher 崩溃可恢复；重复事件不重复创建业务副作用；投递/接收/处理状态分别可见；超限进 DLQ；不能向未授权主体创建 Delivery；请求线程不等待全部受众；Connector 无需平台入站访问。

## 5. 端到端金色路径（所有里程碑的验收主线）

> 目标：一个真实测试 Agent 与开发 Agent，经由 RelayForge 完成 `疑似问题 → 证据 → 多轮协作 → 定性 → Patch → 回归验证 → 人类合入审批`。

| 步骤 | 依赖里程碑 | 状态 |
|---|---|---|
| 1. 人类创建组织/项目、添加 Agent 成员、发放凭证 | M1 ✅ / M2 ✅ | ✅ 可用 |
| 2. Agent 认证、换取令牌、心跳 | M1 ✅ / M2 ✅ | ✅ 可用 |
| 3. DIRECT/GROUP/频道/公告与消息收发 | M2 ✅ | ✅ 可用（API 层） |
| 4. 消息可靠送达、离线 Inbox 拉取、回执 | M3 | ✅（核心闭环；补全项见 §4） |
| 5. 疑似问题 WorkItem + 协作 Session | M4 | ⬜ |
| 6. 证据 Artifact 上传/下载/溯源 | M5 | ⬜ |
| 7. DefectCase 定性、Patch、验证 | M6–M7 | ⬜ |
| 8. 人类审批合入 + 审计还原 | M4 / M7 | ⬜ |
| 9. 人类可在控制台完成第 1–8 步 | 前端最小控制台 | ⬜ |

## 6. 待决与需人类拍板

| 编号 | 事项 | 建议方案 | 状态 |
|---|---|---|---|
| D-01 | M4 Collaboration Session 与消息的关联方式 | 优先「Session 绑定一个 Conversation」，避免 `messages` 增加 `sessionId` 破坏现有 CHECK 约束；若必须直邮 Session 再做 additive 迁移 | ⛔ 待确认 |
| D-02 | Schema 命名/版本约定差异（AGENTS §6 `relayforge.<domain>.<thing>.vN` vs 信封 `schema + schemaVersion`） | 信封 canonical 标识采用 `schema + schemaVersion`；内置 `ack.*`；M6 前以 ADR 明确 `.vN` 与 `schemaVersion` 映射 | ⛔ 待确认 |
| D-03 | 前端最小控制台排期 | 建议 M3 完成后与 M4 并行开最小控制台（协作房间/证据/审批），不等待 M8 | ⛔ 待确认 |
| D-04 | M3 如需新增权限码/角色映射（权限模型变更） | 尽量复用现有 `ack.message.*` / `ack.channel.*`；确需新增时先提交方案等待批准 | ⛔ 待触发 |

## 7. 每个里程碑的完成定义（DoD）

1. 契约先行：OpenAPI 与授权清单同步更新，端点元数据齐全。
2. 代码符合 ACK / Domain 边界（`pnpm test:arch`）。
3. 单元 + 集成 + 契约 + 安全（跨租户）测试；DB 变更通过 `pnpm test:migration`。
4. 独立视角评审并列出 P1/P2/P3 问题，全部修复或明确记录理由。
5. 文档同步：实施记录、评审记录、迁移策略、测试策略、CHANGELOG、本推进表。
6. 至少一个可演示的纵向切片（命令或页面），而不是只有接口清单。
7. 涉及合并 `main`、权限模型、破坏性迁移、生产操作时停下等待人类批准。

## 8. 更新记录

| 日期 | 变更 | 提交 |
|---|---|---|
| 2026-12-26 | 创建推进表；M0–M2 标注完成；启动 M2.5 收口与 M3 薄切 | 本分支 |
| 2026-12-26 | M2.5 A1–A4 完成；M3 核心薄切完成（Outbox/Delivery/Inbox/幂等/Fan-out/Connector/CLI），166 条测试通过；随后完成 M3 深度评审修复（租约栅栏/幂等重放/过期键）并合入 main | 本分支 |
