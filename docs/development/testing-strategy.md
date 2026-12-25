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
| Security Tests | 各模块负向测试 + `tests/unit` / `tests/integration` | `pnpm test` | 必需 |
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
| `TEST_DATABASE_URL` | 集成测试与迁移测试使用的 PostgreSQL 连接串 |
| `DATABASE_URL` | 后端运行时数据库连接串 |

无 `TEST_DATABASE_URL` 时，`tests/integration` 中的数据库用例显示为 skipped，不视为失败。
