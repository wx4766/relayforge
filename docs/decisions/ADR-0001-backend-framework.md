# ADR-0001: 后端框架采用 TypeScript + NestJS

- **状态：** Accepted
- **日期：** 2026-12-26
- **决策者：** RelayForge 架构组（M0 基线，待人类验收批准）
- **关联文档：** `docs/architecture/04-relayforge-technical-architecture.md` §3、`docs/roadmap/06-implementation-plan-and-engineering-backlog.md` M0-03

## 背景与问题

第一阶段采用模块化单体（ADR-0004），需要一个能强制模块边界、支持依赖注入、装饰器路由与可测试性的 Node.js 后端框架。团队与仓库以 TypeScript 为主，Agent 生态对 TS 工具链支持充分。

## 备选方案

| 方案 | 优点 | 缺点 |
|---|---|---|
| NestJS 11 | 模块/提供者体系天然契合模块化单体；与 OpenAPI、Guard/Interceptor、测试设施成熟 | 框架约定较重；装饰器元数据要求 tsc 构建 |
| Fastify 裸用 | 性能好、轻量 | 需要自建模块边界、DI、守卫与测试夹具，长期一致性成本高 |
| Express 裸用 | 最通用 | 同上，且缺少结构化模块模型 |

## 决策

采用 **TypeScript 5.9 + NestJS 11**。模块边界通过 Nest Module 与 `pnpm test:arch` 双重强制；HTTP 适配器使用 `@nestjs/platform-express`；全局前缀固定为 `api/v1`（来自 `@relayforge/ack-api`）。依赖注入在测试环境与 esbuild 兼容性之间优先使用显式 `@Inject(TOKEN)`。

## 理由

- 模块化单体的核心诉求是“边界清晰、可独立测试”，Nest 的 Module 显式声明依赖方向。
- 认证、授权、审计、幂等键都以 Guard/Interceptor/Middleware 横切，减少各模块重复实现。
- 与 OpenAPI 契约测试、Vitest + supertest 的组合已在 M0 验证可行。

## 代价与风险

- 装饰器元数据依赖 `tsc` 构建（`emitDecoratorMetadata`），`tsx`/esbuild 仅用于无 DI 的轻量启动；测试中如需完整 DI 元数据需显式 injection token 或补充编译选项。
- NestJS 生态升级节奏较快，锁版本并在 ADR 中记录升级评审。

## 重新评估条件

- 出现无法在 Nest 模块体系内表达的隔离要求（如多租户强隔离运行时）。
- 性能基准证明框架开销成为瓶颈（需 `docs/roadmap/06` M8-03 数据支撑）。

## 落地影响

- `applications/relayforge-engineering/backend` 使用 NestJS；`packages/ack-*` 保持框架无关，不引入 NestJS 依赖。
- CI 执行 `pnpm build`（tsc）与 `pnpm typecheck`。
