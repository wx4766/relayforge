# ADR-0010: API 风格采用 REST + OpenAPI（/api/v1）

- **状态：** Accepted
- **日期：** 2026-12-26
- **决策者：** RelayForge 架构组（M0 基线）
- **关联文档：** `docs/architecture/04-relayforge-technical-architecture.md` §12

## 背景与问题

平台需要面向控制台、Connector、SDK 与外部系统提供稳定、可契约测试的接口。第一阶段不引入 GraphQL/gRPC 带来的额外复杂度。

## 备选方案

| 方案 | 优点 | 缺点 |
|---|---|---|
| REST + OpenAPI 3.0（JSON） | 工具链成熟；契约可校验、可生成文档；与 CLI/Connector 易于联调 | 聚合查询需多次请求或专用端点 |
| GraphQL | 前端灵活取数 | 授权与复杂度控制难；第一阶段收益不足 |
| gRPC | 高性能强类型 | 浏览器/调试门槛高，Agent 生态以 HTTP 为主 |

## 决策

- 统一前缀 `/api/v1`，JSON 载荷，统一错误结构 `{ error: { code, message, requestId, details? } }`。
- OpenAPI 契约是单一事实源，位于 `packages/ack-api/openapi/openapi.yaml`；契约测试通过该文档校验真实响应（M0 已对 `/health` 落地）。
- 每个端点必须明确：主体、权限、项目范围、幂等要求、审计要求、是否允许 Agent 调用。
- 所有响应回显 `x-request-id`（中间件生成或校验调用方提供的格式安全值）。
- 变更控制：新增字段为兼容变更；破坏性变更需新路径版本（如 `/api/v2`）或弃用周期，并提交 ADR。
- 幂等：写接口支持 `Idempotency-Key` 请求头（M3 起与 `idempotency_records` 表联动）。

## 理由

- OpenAPI 契约先行与文档 03 §7“代码与契约治理”一致，也便于 Agent 共同开发时冻结接口。
- REST 与 `/api/v1` 前缀是 04 §12 的既有基线。

## 代价与风险

- 契约与实现漂移 → 契约测试纳入 CI 必需门禁。
- 复杂聚合场景可能需要领域专用查询端点，需谨慎设计授权。

## 重新评估条件

- 控制台出现大量高频聚合查询导致接口数量失控；
- 外部合作伙伴要求 gRPC/Streaming 接口。

## 落地影响

- 后端 `app.setGlobalPrefix('api/v1')` 且前缀常量来自 `@relayforge/ack-api`。
- `tests/contract/` 为契约测试目录；`pnpm test:contract` 在 CI 中执行。
