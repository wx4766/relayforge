# 测试策略

依据 `docs/development/03-agent-native-engineering.md` §8、`docs/architecture/04-relayforge-technical-architecture.md` §18、`docs/roadmap/06-implementation-plan-and-engineering-backlog.md` M0-04。

## 分层与目录

| 层 | 位置 | 命令 | 门禁 |
|---|---|---|---|
| Unit Tests | 各包 `src/**/*.test.ts`、`tests/unit/` | `pnpm test`（含） | 必需 |
| API Contract Tests | `tests/contract/` | `pnpm test:contract` | 必需 |
| Module Integration | 各包/后端模块内或 `tests/integration/` | `pnpm test`（无 DB 自动跳过）| 必需（CI migration job 提供 DB） |
| System Integration | `tests/integration/`（M1+ 扩展） | `pnpm test` | 必需 |
| Migration Tests | `scripts/migration-test.mjs` | `pnpm test:migration` | 必需 |
| E2E Tests | `tests/e2e/`（M2+） | 里程碑内执行 | 里程碑验收 |
| Reliability Tests | `tests/reliability/`（M3+） | 里程碑内执行 | M8 门禁 |
| Security Tests | 模块负向测试 + `tests/security/`（M1-04 跨租户越权基线） | `pnpm test:security`（CI `authorization` job） | 必需 |
| Authorization Coverage | `scripts/check-authz-coverage.mjs` + `tests/security/authorization-manifest.json` | `pnpm check:authz` | 必需 |
| Agent Evaluation | `tests/eval/`（M8） | — | M8 门禁 |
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

## 环境变量

| 变量 | 用途 |
|---|---|
| `TEST_DATABASE_URL` | 集成测试、契约测试与安全测试使用的 PostgreSQL 连接串 |
| `DATABASE_URL` | 后端运行时数据库连接串 |
| `AUTH_JWT_SECRET` | 访问令牌签名密钥（>=32 字符）；`tests/setup.ts` 为测试提供确定性测试密钥 |
| `AUTH_ACCESS_TOKEN_TTL_SECONDS` / `AUTH_REFRESH_TOKEN_TTL_SECONDS` | 令牌有效期覆盖（默认 900 / 2592000 秒） |
| `AUTH_LOGIN_MAX_FAILURES` / `AUTH_LOGIN_LOCK_SECONDS` | 登录失败限流阈值与窗口（默认 5 / 900 秒） |

无 `TEST_DATABASE_URL` 时，`tests/integration`、`tests/contract/m1-api.contract.test.ts` 中的数据库用例显示为 skipped，不视为失败。

## M1 测试基线明细

| 套件 | 位置 | 覆盖 |
|---|---|---|
| 认证集成（19） | `tests/integration/auth.integration.test.ts` | 登录/刷新轮换/顺序与并发重用检测/登出（主体级撤销）/过期/篡改/禁用/限流/校验错误/Agent 凭证与轮换/暂停注册/Agent 不可建组织 |
| 工作区集成（9） | `tests/integration/workspace.integration.test.ts` | 组织/项目/团队 CRUD、禁用、列表作用域、团队与项目成员关系、`project_id` 绑定、Principal 创建 |
| 授权集成（13） | `tests/integration/authorization.integration.test.ts` | 默认拒绝与 reason 码、角色权限正负向、撤权即时生效、角色变更即时生效、最后管理员保护（禁用主体不计入）、ACL 受限/ALLOW/DENY、团队 ACL 全端点一致覆盖、成员移除级联、Principal 管理拒绝码、Agent human-only 边界、审计查询与过滤 |
| 跨租户安全（8） | `tests/security/cross-tenant.security.test.ts` | 清单 37 条受保护路由未认证 401；33 条跨租户端点拒绝并审计；伪造 ID/查询参数/跨租户 Principal 引用；同租户正向对照；租户状态零变更（含团队席位） |
| 契约（12） | `tests/contract/*.contract.test.ts` | OpenAPI 文档与 41 条路由一致；公共/受保护安全声明；成功响应与 400/401/403/404/409/429 错误信封 Schema |
| 单元（23） | `tests/unit/` | `evaluateAcl` 语义、`TokenService`、密码策略与 Argon2id、`FailureTracker` 时间窗口与 key 上限、`loadAuthConfig`（含占位密钥拒绝）、架构边界 |

## 新增受保护端点流程（M1-04 强制）

1. 在控制器实现路由并接入 `PolicyService`（禁止控制器自写授权判断）。
2. 在 `tests/security/authorization-manifest.json` 登记 `method`/`path`/`permission`/`crossTenant`，跨租户路由提供 `body` 模板。
3. 在 `packages/ack-api/openapi/openapi.yaml` 增加路径、响应与错误 Schema。
4. 运行 `pnpm check:authz`、`pnpm test:security`、`pnpm test:contract`；CI `authorization` job 失败阻止合并。
