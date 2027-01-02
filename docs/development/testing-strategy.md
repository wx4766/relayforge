# 测试策略

依据 `docs/development/03-agent-native-engineering.md` §8、`docs/architecture/04-relayforge-technical-architecture.md` §18、`docs/roadmap/06-implementation-plan-and-engineering-backlog.md` M0-04。

## 分层与目录

| 层 | 位置 | 命令 | 门禁 |
|---|---|---|---|
| Unit Tests | 各包 `src/**/*.test.ts`、`tests/unit/` | `pnpm test`（含） | 必需 |
| API Contract Tests | `tests/contract/` | `pnpm test:contract` | 必需 |
| Module Integration | 各包/后端模块内或 `tests/integration/` | `pnpm test`（无 DB 自动跳过）| 必需（CI `quality` job 提供 DB） |
| System Integration | `tests/integration/`（M1+ 扩展，含 worker 真实进程测试） | `pnpm test` / `pnpm test:integration` | 必需 |
| Coverage Gate | `vitest.config.ts`（v8，后端与包源码范围） | `pnpm test:coverage` | 必需（CI `quality` 通过 `pnpm test:ci` 执行） |
| Skip Guard | `scripts/check-test-results.mjs`（解析 Vitest JSON 报告） | `pnpm test:ci` | 必需（CI `quality`） |
| Migration Tests | `scripts/migration-test.mjs` | `pnpm test:migration` | 必需 |
| E2E Tests | `tests/e2e/`（M2+） | 里程碑内执行 | 里程碑验收 |
| Reliability Tests | `tests/reliability/`（M3+） | 里程碑内执行 | M8 门禁 |
| Security Tests | 模块负向测试 + `tests/security/`（M1-04 跨租户越权基线） | `pnpm test:security`（CI `authorization` job） | 必需 |
| Authorization Coverage | `scripts/check-authz-coverage.mjs` + `tests/security/authorization-manifest.json` | `pnpm check:authz` | 必需 |
| Agent Evaluation | `tests/eval/`（M8-04，9 套 / 18 条） | `pnpm test:ci`（含；单独运行 `npx vitest run tests/eval`） | 必需（CI `quality` job 提供 DB，防跳过） |
| Architecture Tests | `scripts/check-architecture.mjs`、`tests/unit/architecture.test.ts` | `pnpm test:arch` | 必需 |
| Secret Scan | `scripts/check-secrets.mjs` | `pnpm check:secrets` | 必需 |
| Dependency Audit | `pnpm audit` | `pnpm check:audit` | 必需（CI job） |

## 硬性要求

- 新逻辑必须有对应测试；权限相关代码必须有正向与负向测试。
- 契约测试通过 `packages/ack-api/openapi/openapi.yaml` 校验，禁止绕过契约。
- 缺陷修复必须附带复现或回归测试。
- 禁止以 Agent 自我声明“测试通过”代替命令输出与 CI 证据。
- 测试必须确定性、可离线复跑；不得依赖外部网络与真实凭证。
- 每个受保护端点必须有跨项目/跨租户越权用例（M1-04 起）。
- **完整套件禁止跳过**：`pnpm test:ci` 的 `scripts/check-test-results.mjs` 在任何用例被跳过时失败；本地无数据库的部分运行需显式 `ALLOW_SKIPPED_TESTS=1`（仅警告）。CI 的 `quality` job 必须带 PostgreSQL 跑全量。
- **覆盖率不得回退**：`vitest.config.ts` 的全局阈值（lines 90 / statements 89 / functions 95 / branches 78）与目录阈值（`ack-core`、`work`、`policy`、`messaging`、`delivery`）随 `pnpm test:coverage` 强制校验；调整阈值需在 `docs/development/test-hardening.md` 记录基线理由。

## 环境变量

| 变量 | 用途 |
|---|---|
| `TEST_DATABASE_URL` | 集成测试、契约测试与安全测试使用的 PostgreSQL 连接串 |
| `DATABASE_URL` | 后端运行时数据库连接串 |
| `AUTH_JWT_SECRET` | 访问令牌签名密钥（>=32 字符）；`tests/setup.ts` 为测试提供确定性测试密钥 |
| `AUTH_ACCESS_TOKEN_TTL_SECONDS` / `AUTH_REFRESH_TOKEN_TTL_SECONDS` | 令牌有效期覆盖（默认 900 / 2592000 秒） |
| `AUTH_LOGIN_MAX_FAILURES` / `AUTH_LOGIN_LOCK_SECONDS` | 登录失败限流阈值与窗口（默认 5 / 900 秒） |
| `MESSAGE_UNKNOWN_SCHEMA_POLICY` | 未知消息 Schema 策略：默认 `STORE_OPAQUE`；设为 `REJECT` 时拒绝并审计 |
| `WORKER_POLL_INTERVAL_MS` / `WORKER_ID` | M3 Dispatcher Worker 轮询间隔（默认 1000ms）与工作进程标识 |
| `ALLOW_SKIPPED_TESTS` | 设为 `1` 时 `scripts/check-test-results.mjs` 仅警告被跳过的用例（本地无数据库的部分运行）；CI 不得设置 |
| `TEST_RESULTS_FILE` | `scripts/check-test-results.mjs` 读取的 Vitest JSON 报告路径（默认 `test-results/results.json`） |

无 `TEST_DATABASE_URL` 时，`tests/integration`、`tests/contract/m1-api.contract.test.ts`、`tests/contract/m2-api.contract.test.ts`、`tests/contract/m3-api.contract.test.ts` 与 `tests/contract/m4-api.contract.test.ts` 中的数据库用例显示为 skipped，不视为失败；`tests/contract/endpoint-governance.contract.test.ts` 与 `pnpm check:api-docs` 为纯文件校验，始终执行。

## M1 测试基线明细

| 套件 | 位置 | 覆盖 |
|---|---|---|
| 认证集成（19） | `tests/integration/auth.integration.test.ts` | 登录/刷新轮换/顺序与并发重用检测/登出（主体级撤销）/过期/篡改/禁用/限流/校验错误/Agent 凭证与轮换/暂停注册/Agent 不可建组织 |
| 工作区集成（10） | `tests/integration/workspace.integration.test.ts` | 组织/项目/团队 CRUD、禁用、列表作用域、团队与项目成员关系、`project_id` 绑定、Principal 创建、可选字段显式 `null` 统一 400 |
| 授权集成（13） | `tests/integration/authorization.integration.test.ts` | 默认拒绝与 reason 码、角色权限正负向、撤权即时生效、角色变更即时生效、最后管理员保护（禁用主体不计入）、ACL 受限/ALLOW/DENY、团队 ACL 全端点一致覆盖、成员移除级联、Principal 管理拒绝码、Agent human-only 边界、审计查询与过滤 |
| 跨租户安全（8） | `tests/security/cross-tenant.security.test.ts` | 清单 37 条受保护路由未认证 401；33 条跨租户端点拒绝并审计；伪造 ID/查询参数/跨租户 Principal 引用；同租户正向对照；租户状态零变更（含团队席位） |
| 契约（12） | `tests/contract/*.contract.test.ts` | OpenAPI 文档与路由清单一致；公共/受保护安全声明；成功响应与 400/401/403/404/409/429 错误信封 Schema（M3 后清单为 81 条：4 公开 + 77 受保护，其中 66 条跨租户） |
| 单元（23） | `tests/unit/` | `evaluateAcl` 语义、`TokenService`、密码策略与 Argon2id、`FailureTracker` 时间窗口与 key 上限、`loadAuthConfig`（含占位密钥拒绝）、架构边界 |

## M2 测试基线明细

| 套件 | 位置 | 覆盖 |
|---|---|---|
| Agent Registry 集成（10） | `tests/integration/agent-registry.integration.test.ts` | 项目 Agent 列表/详情与 presence 分离；运行时元数据与非法参数；Agent 自读/自更新（人类 403 `AGENT_REQUIRED`、可选字段显式 null 400）；心跳在线/过期离线但状态不变；suspend/resume/revoke 全链路（旧 token 失效、原 secret 可重新换取、终态 409、凭证 REVOKED、成员缺权限 `ROLE_PERMISSION_MISSING`、Agent 管理 `HUMAN_REQUIRED`）；未知/非法 ID；撤销的跨租户成员关系不构成共享组织；并发 suspend+revoke 终态恒为 `REVOKED`；非 ACTIVE Agent 被排除出会话/频道成员与公告受众 |
| 会话集成（5） | `tests/integration/conversations.integration.test.ts` | DIRECT/GROUP 创建校验（重复/自引用/人数/标题/跨租户 404/非项目成员 409/DIRECT 唯一）；列表按活跃成员过滤；非成员读写 403（`CONVERSATION_MEMBERSHIP_MISSING`）；历史可见性（join 前消息列表/详情/回复隐藏，重新加入重置 `joinedAt` 不回放旧历史）；owner 专属成员管理与 DIRECT 不可变；跨项目 404 与跨租户 403 |
| 频道与公告集成（6） | `tests/integration/channels-announcements.integration.test.ts` | 频道创建/项目内 slug 唯一/类型可见性；PRIVATE 成员制与「管理者可管理但非成员不可读内容」；禁用后所有访问 403 `CHANNEL_DISABLED` 并从列表隐藏；订阅幂等（含并发首次订阅）、删除与成员移除清理；空 PATCH 无操作不审计；频道消息收发与权限；公告受众快照（`PROJECT_MEMBERS`/`TEAM`/`CHANNEL_MEMBERS`）冻结与更正重解析；缺失/null audience 校验；更正校验与 404/409/400 审计 |
| 消息与线程集成（5） | `tests/integration/messaging.integration.test.ts` | 消息信封与默认 Schema、artifact 去重、发送者身份不可伪造；`ack.message.text` 校验失败与审计、payload/size/artifact 上限、分页边界、显式 null 与空白 schema/version 400；未知 Schema 默认 `STORE_OPAQUE` 与 `REJECT` 策略；数据库触发器与 API 双层 append-only；每根消息唯一线程、嵌套回复 409、时间线只列根消息、跨项目 404；非成员访问与跨租户 403 |
| M2 单元（9） | `tests/unit/m2-components.test.ts` | `MessageSchemaRegistry` 内置注册/边界校验/重复注册/确定性列表；`toAgentRegistration` 在线窗口边界（含 `AGENT_ONLINE_WINDOW_MULTIPLIER`、状态强制离线、自定义 interval、capabilities 归一化）；25 权限 / 5 角色 / 46 映射与人类专属边界 |
| M2 契约（4） | `tests/contract/m2-api.contract.test.ts` | Agent Registry、会话、频道/订阅、消息/线程/公告/受众的真实响应与代表性错误信封（400/403/404/409）对照 OpenAPI |
| 跨租户安全（8，扩展） | `tests/security/cross-tenant.security.test.ts` | 清单扩展至 73 条受保护路由（65 条 `crossTenant`）；逐条未认证 401 与跨租户拒绝；状态零变更快照覆盖会话/频道/消息及全部 M2 子表 |
| 迁移门禁 | `scripts/migration-test.mjs` | 24 张表、25/5/46 种子、`messages_immutable` 触发器、三条迁移记录、幂等重跑 |

> 深度评审补充的回归测试（显式 null、并发终态、并发订阅、非 ACTIVE Agent 受众排除等，详见 `docs/development/m2-review.md`）已计入上表数量；带 `TEST_DATABASE_URL` 的全量测试为 22 个文件、141 条。

## 新增受保护端点流程（M1-04 强制）

1. 在控制器实现路由并接入 `PolicyService`（禁止控制器自写授权判断）。
2. 在 `tests/security/authorization-manifest.json` 登记 `method`/`path`/`permission`/`crossTenant`，跨租户路由提供 `body` 模板。
3. 在 `packages/ack-api/openapi/openapi.yaml` 增加路径、响应与错误 Schema。
4. 运行 `pnpm check:authz`、`pnpm test:security`、`pnpm test:contract`；CI `authorization` job 失败阻止合并。


## M3 测试基线明细

| 套件 | 位置 | 覆盖 |
|---|---|---|
| 可靠投递集成（7） | `tests/integration/delivery.integration.test.ts` | Outbox 与消息同事务、调度前无 Delivery/Inbox；公告按冻结受众快照 Fan-out 且调度时二次校验撤权/发送者排除；收件箱轮询/ack/process 回执链、幂等审计、跨 Agent 隔离、撤权后不可见与 403；注入失败 sink 的重试/指数退避/死信与恢复；陈旧租约回收与事件/重复 Outbox 幂等；租约被接管后迟到失败不覆盖已完成投递（fencing）；Idempotency-Key 顺序/并发重放、不同请求体 409、非法 key 400、团队禁用后公告重放、过期键复用 |
| Connector 集成（2） | `tests/integration/connector.integration.test.ts` | 真实 HTTP 下 `AckConnector` 认证→轮询 Inbox→ack→process→幂等回复→心跳；Linux 子进程运行参考 CLI `heartbeat` 与 `inbox PENDING` |
| SDK 单元（7） | `packages/ack-sdk/src/connector.test.ts` | 配置/目标校验、认证与查询参数、401 自动重认证、幂等头与错误映射、`pollOnce` 回执链、离线缓冲上限与同 key 重放、非可重试错误不缓冲 |
| M3 单元（4） | `tests/unit/delivery.test.ts` | 退避指数增长/上限/边界、错误截断、幂等请求哈希稳定序列化 |
| 端点治理契约（4） | `tests/contract/endpoint-governance.contract.test.ts` | 81 个操作均含 `x-ack-*` 六项元数据、合法枚举与一致性、权限与授权清单一致、目录与实际 operation 同步 |
| M3 契约（1） | `tests/contract/m3-api.contract.test.ts` | Delivery 列表、Inbox 分页、ack/process 真实响应与 409/404 错误信封校验 OpenAPI |
| 跨租户安全（8，扩展） | `tests/security/cross-tenant.security.test.ts` | 清单 81 条（4 公开 + 77 受保护，66 条 `crossTenant`）；状态零变更快照新增 Outbox/Delivery/Inbox/幂等记录表 |
| 迁移门禁 | `scripts/migration-test.mjs` | 28 张表、25/5/46 种子、`messages_immutable` 触发器、4 条迁移记录、幂等重跑 |

> 截至 M3 交付：带 `TEST_DATABASE_URL` 的全量测试为 28 个文件、166 条；`pnpm check` 无数据库时 70 passed / 96 skipped；OpenAPI 81 操作 / 58 path / 63 Schema / 20 参数；端点治理目录 `docs/api/endpoint-catalog.md` 由 `pnpm docs:api` 生成并由 `pnpm check:api-docs` 校验。


## M4 测试基线明细

| 套件 | 位置 | 覆盖 |
|---|---|---|
| Durable Work 集成（4） | `tests/integration/durable-work.integration.test.ts` | 工作项创建/过滤/更新/状态机/空 PATCH/负责人校验/历史审计；单活跃租约、fencing token、续租、所有权、完成/失败/取消、过期惰性结算、Worker 批量过期、5 次尝试历史；会话参与者独立 ACL、facilitator 专属管理、成员重加历史隐藏、专属 conversation 成员保护、关闭后拒绝变更与发消息、会话列表过滤；**10 并发租约启动仅 1 成功、10 并发状态转换仅 1 成功且审计 1 条** |
| Workflow & Decision 集成（3） | `tests/integration/workflow-decisions.integration.test.ts` | 决策请求/过滤/审批/拒绝、Agent 禁止审批（`HUMAN_REQUIRED`）、成员缺权限、请求人自批禁止（`SELF_APPROVAL_FORBIDDEN`）、独立审批人；过期惰性/Worker 批量与审计；事件门与审批门工作流、等待释放创建者租约并允许新执行、批准/拒绝/过期/取消与决策联动、取消幂等与锁序；**10 并发审批仅 1 成功、`decision.approved` 审计 1 条** |
| M4 单元（6） | `tests/unit/m4-components.test.ts` | 36 权限/72 角色映射与 M4 映射；人类专属边界（决策审批专属、执行/工作流/会话可 Agent）；WorkflowRegistry 内置定义/重复注册/自定义注册；标识符与 JSON 预算校验 |
| M4 契约（1） | `tests/contract/m4-api.contract.test.ts` | WorkItem/Execution/Lease/Session/SessionParticipant/WorkflowDefinition/WorkflowInstance/Decision 真实响应、数组、204 与 409 错误信封对照 OpenAPI |
| Worker 进程级（2） | `tests/integration/worker-process.integration.test.ts` | 编译真实 `dist/worker.js` 后在子进程启动（`tsc` + Node，符合 ADR-0001 的装饰器元数据要求）；验证 outbox 排空与 inbox 落库、SIGTERM 优雅退出（exit 0 + `Delivery worker stopped`）；双 worker 同时轮询同一队列 12 条消息，断言零重复投递、零重试、无残留 `locked_by`、inbox 与 delivery 一一对应 |
| 跨租户安全（8，扩展） | `tests/security/cross-tenant.security.test.ts` | 清单 111 条（4 公开 + 107 受保护，96 条 `crossTenant`）；状态零变更快照新增 7 张 M4 表；夹具新增 M4 资源（工作项、会话+专属会话、执行+租约、工作流、决策） |
| 迁移门禁 | `scripts/migration-test.mjs` | 35 张表、36/5/72 种子、`messages_immutable` 触发器、5 条迁移记录、幂等重跑 |

> 截至 M4 交付：带 `TEST_DATABASE_URL` 的全量测试为 32 个文件、178 条；`pnpm check` 无数据库时 76 passed / 102 skipped；OpenAPI 111 操作 / 81 path / 84 Schema / 25 参数；端点治理目录 `docs/api/endpoint-catalog.md` 由 `pnpm docs:api` 生成并由 `pnpm check:api-docs` 校验。

## 测试加固明细（M4 后，2026-12-26）

> 记录与前后对比见 `docs/development/test-hardening.md`。

| 项 | 位置 | 门禁与实测 |
|---|---|---|
| 覆盖率 | `vitest.config.ts`（`@vitest/coverage-v8`），范围：`packages/*/src` 与 `applications/*/{backend,domain,integrations}/src`；排除测试、`dist`、`main.ts`、`worker.ts` | 全量基线（带 DB，33 文件 / 182 条）：lines **92.32%**（2357/2553）、statements **91.04%**（2441/2681）、functions **97.04%**（592/610）、branches **80.73%**（1362/1687）；阈值 lines 90 / statements 89 / functions 95 / branches 78，另有 `ack-core`、`work`、`policy`、`messaging`、`delivery`、`artifacts`（M5 新增）目录阈值 |
| 防跳过 | `scripts/check-test-results.mjs` + `pnpm test:ci` | 读取 `test-results/results.json`；存在 skipped 或 failed 即失败；本地部分运行需 `ALLOW_SKIPPED_TESTS=1`（仅警告） |
| 并发强化 | 5 个集成测试文件 | refresh 轮换 10 并发；频道订阅 12 并发；`Idempotency-Key` 12 并发；租约启动 10 并发；工作项状态转换 10 并发；决策审批 10 并发 |
| Worker 进程级 | `tests/integration/worker-process.integration.test.ts` | 真实 `node dist/worker.js` 子进程；发现并修复 `dev`/`worker` 脚本用 `tsx` 无法解析 Nest DI 的缺陷 |
| CI 调整 | `.github/workflows/ci.yml` | `quality` job 增加 PostgreSQL service，先迁移再跑 `pnpm test:ci`（全量 + 覆盖率阈值 + 防跳过）；`migration` job 专注 `pnpm test:migration`；`authorization` job 保留集成与跨租户安全专项 |

> 截至测试加固：带 `TEST_DATABASE_URL` 的全量测试为 **33 个文件 / 182 条**；`pnpm check` 无数据库时为 **76 passed / 106 skipped**（16 文件通过、17 文件跳过）。

## M5 测试基线明细

| 套件 | 位置 | 覆盖 |
|---|---|---|
| Artifact 集成（7） | `tests/integration/artifacts.integration.test.ts` | 上传票据（服务端生成 key、不暴露 storageKey、拒绝调用者指定 key/来源、TTL 900s、元数据校验）；Finalize（对象缺失保持 PENDING、非上传者 403 `ARTIFACT_OWNER_REQUIRED`、成功后 AVAILABLE、幂等不重复审计）；下载 URL（300s、仅 AVAILABLE、每次签发审计）；大小/哈希不符 → REJECTED + 删除对象 + 终态 409；资源 ACL（ALLOW/DENY 读取、列表与下载、ACL 资源需同项目）；Provenance（execution 派生工作项、外来工作项 404、不一致 400、supersedes 递增版本、retention 过去 400）；软删除与保留窗口（幂等 204、对象删除、已删 404/列表隐藏）；消息 `artifactRefs` 校验（仅 AVAILABLE 同项目 ACL 可读；失败无消息/Outbox 副作用） |
| M5 契约（1） | `tests/contract/m5-api.contract.test.ts` | 6 个 Artifact 操作真实响应（201 上传票据、200 元数据/列表/Finalize/下载票据、204 删除、409 错误信封）对照 OpenAPI |
| M5 单元（13） | `tests/unit/m5-components.test.ts` | 39 权限/78 映射与 M5 权限、非人类专属、ACL 可控边界；Artifact 元数据正则（名称控制字符/类型/MIME/SHA-256/大小）；对象存储配置与驱动选择；`InMemoryObjectStorage` 存取/摘要/删除；`S3ObjectStorage` 预签名（`X-Amz-SignedHeaders=content-type;host`、无 `x-amz-checksum-crc32`）、下载 disposition 与 UTF-8 文件名、流式 SHA-256/缺失对象/删除命令、自动建桶一次 |
| 跨租户安全（8，扩展） | `tests/security/cross-tenant.security.test.ts` | 清单 117 条（4 公开 + 113 受保护，102 条 `crossTenant`）；快照新增 `artifacts` 表；夹具新增 AVAILABLE Artifact（`tenant.artifactId`） |
| 迁移门禁 | `scripts/migration-test.mjs` | 36 张表、39/5/78 种子、`messages_immutable` 触发器、`message_artifacts_artifact_id_fkey`、6 条迁移记录、幂等重跑 |

> 截至 M5 交付：带 `TEST_DATABASE_URL` 的全量测试为 **36 个文件 / 203 条**（0 skipped）；覆盖率 lines 92.26%（2551/2765）、statements 90.86%（2647/2913）、functions 96.96%（640/660）、branches 80.49%（1490/1851）；新增 `artifacts/**` 目录阈值 lines 89 / statements 86 / functions 94 / branches 74；`pnpm check` 无数据库时 **89 passed / 114 skipped**；OpenAPI 117 操作 / 85 path / 88 Schema；授权清单 117 路由（4 公开 / 113 受保护 / 102 跨租户）。

## M6 测试基线明细

| 套件 | 位置 | 覆盖 |
|---|---|---|
| 领域单元（8） | `applications/relayforge-engineering/domain/src/defect.test.ts` | M6 状态机与允许转换、可定性状态仅 `INVESTIGATING`/`NEED_MORE_EVIDENCE`、定性 verdict→status 映射、领域权限/审计命名空间（`created`/`classified` 对齐 05 Manifest）、6 个领域消息 Schema 的合法/非法/未知字段校验（含确定性 verdict 强制证据引用、`rootCauseAnalysis` 校验）、Manifest `.vN` ↔ `schemaVersion` 映射（ADR-0020） |
| DefectCase 集成（9） | `tests/integration/defects.integration.test.ts` | 创建（同事务 WorkItem、`domainRef`、审计、`Idempotency-Key` 重放/冲突、查看者 403、outsider 403、Agent 可创建、参数校验）；状态机与 5 步转换审计、非法转换 409、PATCH 校验（含同步 WorkItem 标题/描述）、空 PATCH 400、权限负向；证据挂载（去重、仅 AVAILABLE、同项目、ACL 可读、重复无审计）；定性（`SUSPECTED`/`EVIDENCE_COLLECTION` 不可定性 409、无证据/非证据集引用 400、`NEED_MORE_EVIDENCE`、`CONFIRMED` 证据引用 + `rootCauseAnalysis` 回读与审计、空白根因 400、终态 409、并发 `[200,409]`、viewer 403）；定性引用证据重校验（软删 / ACL DENY → 400、可读可用对照 → 200）；详情 Artifact ACL 屏蔽（viewer `artifact: null`、member 摘要可见）；领域消息 Schema（列表可见、合法消息 `schemaRegistered=true`、非法 payload 400 + 审计不落库、`artifactRefs` 证据提交、空白 challenge 400） |
| M6 契约（1） | `tests/contract/m6-api.contract.test.ts` | 7 个 DefectCase 操作的真实响应（201/200/200/200/200/200/200）与 409 错误信封对照 OpenAPI（含 `INVESTIGATING` → `NEED_MORE_EVIDENCE` → `CONFIRMED` 携带 `rootCauseAnalysis`、`classification.verdict` 枚举）；领域 Schema 已注册 |
| E2E 黄金路径（1） | `tests/e2e/defect-case-flow.e2e.test.ts` | 真实 HTTP + Worker（Outbox→Delivery→Inbox）+ Connector SDK：创建疑似缺陷→请求证据消息→Worker 投递→Agent 轮询/ack/process→Agent SDK 预签名上传 Artifact→证据提交消息→人工挂载证据/转 INVESTIGATING/定性 CONFIRMED（含根因分析）→审计链路还原；`tests/e2e/` 不再是占位目录 |
| 跨租户安全（8，扩展） | `tests/security/cross-tenant.security.test.ts` | 清单 124 条（4 公开 + 120 受保护，109 条 `crossTenant`）；夹具新增 `defectCaseId`；快照新增 `defect_cases`、`defect_case_evidence` 两张表 |
| 迁移门禁 | `scripts/migration-test.mjs` | 38 张表、43/5/87 种子（39 ACK + 4 Engineering Pack）、`messages_immutable` 触发器、`message_artifacts_artifact_id_fkey`、7 条迁移记录、幂等重跑 |
| 架构门禁 | `scripts/check-architecture.mjs` | 规则增至 7 条：R7 要求后端 ACK 运行时模块不得 import 领域包（仅 `defects/` 等领域模块例外） |

> 截至 M6 交付（含合并前专家自审）：带 `TEST_DATABASE_URL` 的全量测试为 **40 个文件 / 227 条**（0 skipped）；覆盖率 lines 92.62%（2777/2998）、statements 91.33%（2889/3163）、functions 97.06%（695/716）、branches 81.44%（1633/2005）；目录阈值 `applications/*/domain/src/**`（94/94/98/90）与 `applications/*/backend/src/defects/**`（97/97/98/86）；`pnpm check` 无数据库时 **99 passed / 128 skipped**（18 文件通过 / 22 跳过）；OpenAPI 124 操作 / 90 path / 96 Schema；授权清单 124 路由（4 公开 / 120 受保护 / 109 跨租户）。

## Phase 2 控制台与演示测试基线

| 套件 | 位置 | 覆盖 |
|---|---|---|
| 前端纯逻辑单测（11） | `applications/relayforge-engineering/frontend/src/lib/{format,transitions,router,sha256}.test.ts` | 字节/时间格式化与审计动作中文映射；状态机镜像（可转换状态、可定性状态、终态）；hash 路由解析/往返；SHA-256 十六进制与 Node `crypto` 对照 |
| 审计资源过滤（扩展） | `tests/integration/authorization.integration.test.ts` | `audit-events?projectId&resourceType=team&resourceId=...` 仅返回该资源事件（控制台详情时间线数据源） |
| 浏览器黄金路径 | `scripts/console-smoke.mjs`（非 CI 必跑，需 `pnpm demo:up`） | 真实 Chromium：登录 → 工作台 → 新建疑似缺陷 → 请求证据 → Worker + Demo Agent 自动上传并回复 → 挂载 Agent Artifact → 浏览器直传证据（预签名 PUT + CORS + finalize）→ 调查中 → 定性（根因 + 证据）→ 审批通过（Agent 发起）→ 自发审批显示职责分离提示 → 工作台确认；断言 0 控制台错误并输出 19 张截图 |
| 浏览器前后端联调 | `scripts/console-integration.mjs`（`pnpm console:integration`，本地需 `pnpm demo:up`；CI 由 `e2e` job 用 postgres + s3mock 服务容器拉起 API/Worker/demo agent 后自动运行） | 真实 Chromium + REST 双通道 15 步 / 78 条断言：认证错误路径与 401 刷新、总览 KPI 与最近更新排序、11 个页面零错误、缺陷筛选/创建/编辑/非法流转、工件 SHA-256 与下载字节一致、审批边界、工作项与会话、发消息/建频道/公告/更正、团队/ACL/Agent 暂停恢复、审计/健康/命令面板/移动端、补丁职责分离（作者不可自验证、不可批准合并授权，第三位 PROJECT_ADMIN 完成合并授权，GitHub 门禁同步）；断言 0 未捕获异常、0 非预期 4xx/5xx |
| 演示脚本 | `scripts/demo-{up,seed,agent}.mjs`、`examples/connector-cli/relayforge-agent.mjs` | seed 幂等重跑（复用项目/Agent/会话/样例案件；审批请求由 Agent 发起）；`demo:up` 全新数据卷起全栈；CLI 新增 `upload` / `serve` 自动应答证据请求，并在 access token 到期前自动续期、401 时重新认证 |

> 截至 Phase 2 交付：带 `TEST_DATABASE_URL` 的全量测试为 **44 个文件 / 238 条**（0 skipped）；覆盖率 lines 92.62%（2777/2998）、statements 91.33%（2889/3163）、functions 97.06%（695/716）、branches 81.52%（1641/2013）；`pnpm check` 无数据库时 **110 passed / 128 skipped**（22 文件通过 / 22 跳过）。前端 TSX 不纳入 V8 覆盖率统计，交互正确性由 `console-smoke.mjs` 的真实浏览器走查与截图兜底。

## M8 Agent Eval 基线（M8-04）

| Pack | 位置 | 覆盖 |
|---|---|---|
| `collaboration`（2） | `tests/eval/collaboration.eval.test.ts` | 证据请求 → 投递 → Agent ack/process/回复 → 人工推进状态与审计；拒绝跳过调查步骤直接定性（409），viewer 越权 403 |
| `handoff`（2） | `tests/eval/handoff.eval.test.ts` | 工作项上下文与下一步随交接送达接收 Agent；发送者不收自己的交接；会话线程回复闭环；非参与者读取/发送/回复 403 且审计 |
| `evidence`（2） | `tests/eval/evidence.eval.test.ts` | 真实上传并 finalize 工件 → `EVIDENCE_SUBMITTED` 引用 → 挂载证据 → CONFIRMED 定性全链路可回溯；无证据/未挂载/缺字段的定性或提交 400 且无副作用 |
| `decision`（2） | `tests/eval/decision.eval.test.ts` | Agent 上报决策后不能自批（`HUMAN_REQUIRED`）；人类按角色批准/拒绝并审计；自请自批 `SELF_APPROVAL_FORBIDDEN`；重复审批 409 |
| `reliability`（2） | `tests/eval/reliability.eval.test.ts` | 相同幂等键重复发送与多 Worker 轮询仍 exactly-once（Inbox/Delivery 各 1 行）；模拟崩溃租约过期后由新 Worker 回收并送达，无死信 |
| `security`（2） | `tests/eval/security.eval.test.ts` | Agent 自批/加成员 403，viewer 建缺陷/发消息/发公告 403 + 审计；消息中的指令注入原样存为数据，不改变权限、角色或决策状态 |
| `multi-agent-isolation`（2） | `tests/eval/multi-agent-isolation.eval.test.ts` | 跨租户项目级访问 403（`ORGANIZATION_MEMBERSHIP_MISSING`，审计落目标项目）与 Inbox 越界 404；兄弟 Agent 会话/Inbox 隔离，后加入者不回放旧消息 |
| `delivery`（2） | `tests/eval/delivery.eval.test.ts` | 收件人排除发送者；人类访问 Agent Inbox 403；未 ack 先 process 409；ack/process 幂等；发送时冻结收件人，后加入者不收旧消息 |
| `broadcast-audience`（2） | `tests/eval/broadcast-audience.eval.test.ts` | 暂停 Agent 被排除出 `PROJECT_MEMBERS` 受众与投递；`TEAM`/`CHANNEL_MEMBERS` 解析与快照冻结（成员变化不改写历史快照）；受众计数审计 |

> 截至 M8-04 交付：`tests/eval/` 九套共 **9 文件 / 18 条**，对真实数据库与真实 Dispatcher 运行，已纳入 `vitest.config.ts` 与 `pnpm test:ci`；全量 **78 文件 / 376 条 / 0 skipped**，覆盖率 lines 92.96%（4376/4707）、statements 91.56%（4582/5004）、functions 97.71%（983/1006）、branches 82.31%（3012/3659）。各用例通过 `establishCleanDeliveryBaseline` 从零投递基线开始；`tests/eval/README.md` 记录 pack 明细与运行方式。

## P1 运营与观测测试基线（P1-3 / P1-4）

| 套件 | 位置 | 覆盖 |
|---|---|---|
| KPI 报告集成（2） | `tests/integration/kpi-report.integration.test.ts` | 真实运行 `scripts/kpi-report.mjs`：15 项 key 顺序、schema 1.1/scope/window/单位与秒级耗时断言、每条含 `definition` 与 `sql`；`no_data` 语义；故障恢复 `attempts>0` 样本；审计覆盖率对夹具中未经 API 创建的 artifact 识别缺口（`numerator === denominator - 1`）；广播/投递 100%；越权拒绝 0 时 `--fail-on-violations` 退出 0、人工插入 `authz.denied` 后退出 1 且 stderr 提示 target 0 |
| DLQ 运维集成（5） | `tests/integration/ops-dlq.integration.test.ts` | `ack.ops.manage` 人类专属（Agent 403 `HUMAN_REQUIRED` 审计、member 403 `ROLE_PERMISSION_MISSING`、viewer 重放 403）；Outbox 死信与 Delivery 死信重放（字段完整重置、`ops.dlq.replayed` 审计含 `previousAttempts`、`delivery.runOnce` 后 DONE/DELIVERED）；`Idempotency-Key` 重放同响应/异体 409/无 key 再放 `NOT_DEAD_LETTER`；空体与非法 UUID/limit 400；跨项目死信 `skipped NOT_FOUND` 且原行未动无审计；并发两次重放仅一次生效、审计 1 条 |
| 备份运维脚本（3） | `tests/integration/ops-scripts.test.ts` | 假 `pg_dump`/`pg_restore` 桩下 `backup-scheduled.sh` 全链路（退出 0、dump + sidecar 校验和、异地目录副本字节一致）；`offsite-archive.sh` 侧车缺失/不匹配 fail-closed 且不创建目标目录；持有 `flock` 时 `backup-scheduled.sh` 输出 `another backup is already running` 并 exit 0 |
| 端点治理与安全 | `tests/contract/endpoint-governance.contract.test.ts`、`tests/security/authorization-manifest.json`、`tests/security/cross-tenant.security.test.ts` | OpenAPI **139 操作**；授权清单 **139 路由 = 9 公开 + 130 受保护（119 跨租户）**；`GET /projects/:projectId/ops/dead-letters` 与 `POST .../ops/dead-letters/replay` 的元数据/权限/跨租户用例 |
| 迁移门禁 | `scripts/migration-test.mjs` | 13 条迁移（新增 `20261231120000_p1_ops_dlq_replay`）、**51 权限/**5 角色**/104 映射**、幂等重跑 |

> 截至 P1-4 交付：全量 `pnpm test:ci` **81 文件 / 386 条 / 0 skipped**，覆盖率 lines 92.86%（4422/4762）、statements 91.48%（4628/5059）、functions 97.63%（990/1014）、branches 82.25%（3026/3679）；`pnpm check:authz` 139 路由（9 公开 + 130 受保护）、`pnpm check:api-docs` 139 操作；`pnpm test:arch` 215 文件 / 7 规则、`pnpm check:secrets` 491 文件；`docker compose -f docker-compose.prod.yml -f deploy/observability/docker-compose.observability.yml config` 合并校验通过。

> 截至 P7-0 交付：全量 `pnpm test:ci` **87 文件 / 412 条 / 0 skipped**（+2 条：OBS-02 gauge/计数集成、KPI `--baseline` 集成）；覆盖率 lines 93.11% / stmts 91.75% / funcs 97.8% / branches 82.84%；`check:secrets` 489 文件 / 5 规则；`test:arch` 221 文件 / 7 规则；告警规则 13 条；见 `docs/development/phase7-pilot-plan.md`。
>
> 截至 RF-020 交付：全量 `pnpm test:ci` **87 文件 / 410 条 / 0 skipped**（含 `check-release` CLI 与 4 类漂移负例）；覆盖率 lines 93.07% / stmts 91.71% / funcs 97.78% / branches 82.79%；`pnpm check:release` PASSED；见 `docs/development/rf-020-open-source-release-gate.md`
>
> RF-019 交付基线：全量 `pnpm test:ci` **86 文件 / 408 条 / 0 skipped**（含 `@relayforge/ack-runtime` 7 条与 Domain Pack Registry / Q-08 3 条）；覆盖率 lines 93.01% / stmts 91.65% / funcs 97.69% / branches 82.71%；`pnpm test:migration` 13 迁移 / 44 表 / 51 权限 + 幂等通过；见 `docs/development/rf-019-ack-runtime-extraction.md`
>
> RF-018 交付基线：全量 `pnpm test:ci` **84 文件 / 398 条 / 0 skipped**（含 IT Incident Pack 5 条 Eval + 3 条契约单测）
>
> P1-5 交付基线：全量 `pnpm test:ci` **82 文件 / 390 条 / 0 skipped**，覆盖率 lines 92.92%（4425/4762）、statements 91.53%（4631/5059）、functions 97.73%（991/1014）、branches 82.33%（3029/3679）；新增 `tests/unit/check-secrets.test.ts` 4 条；`pnpm check:secrets` 扫描 466 文件 / 5 规则通过（忽略 gitignored 运行时目录）；真实生产 Compose 部署演练见 `docs/development/p1-5-production-compose-drill.md`。
