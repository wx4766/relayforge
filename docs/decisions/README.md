# 架构决策记录（ADR）索引

> 依据 `docs/architecture/04-relayforge-technical-architecture.md` §19 建立。每份 ADR 记录背景、问题、备选、决策、理由、代价与重新评估条件。
> 状态为 `Accepted` 的 M0 基线决策需人类在 M0 验收时批准；后续变更必须新增 ADR，不得静默覆盖。

| 编号 | 标题 | 状态 | 文件 |
|---|---|---|---|
| ADR-0000 | ADR 模板 | Template | `ADR-0000-template.md` |
| ADR-0001 | 后端框架采用 TypeScript + NestJS | Accepted | `ADR-0001-backend-framework.md` |
| ADR-0002 | 主数据库采用 PostgreSQL | Accepted | `ADR-0002-database.md` |
| ADR-0003 | ORM 采用 Prisma | Accepted | `ADR-0003-orm.md` |
| ADR-0004 | 第一阶段采用模块化单体 | Accepted | `ADR-0004-modular-monolith.md` |
| ADR-0005 | 可靠消息投递采用 PostgreSQL Transactional Outbox | Accepted | `ADR-0005-transactional-outbox.md` |
| ADR-0006 | Agent 接入采用 Outbound-first Connector | Accepted | `ADR-0006-connector-access.md` |
| ADR-0007 | 身份认证与凭证模型 | Accepted | `ADR-0007-identity-authentication.md` |
| ADR-0008 | 授权模型采用 RBAC + Resource ACL（默认拒绝） | Accepted | `ADR-0008-rbac-acl.md` |
| ADR-0009 | Artifact 采用元数据入库 + S3 兼容对象存储 | Accepted | `ADR-0009-artifact-storage.md` |
| ADR-0010 | API 风格采用 REST + OpenAPI（/api/v1） | Accepted | `ADR-0010-rest-openapi.md` |
| ADR-0011 | 实时通知以轮询为基础，SSE 可选，WebSocket 延后 | Accepted | `ADR-0011-realtime-sse-websocket.md` |
| ADR-0012 | Workflow 执行采用数据库持久化状态机 | Accepted | `ADR-0012-workflow-execution.md` |
| ADR-0013 | 可观测性采用 OpenTelemetry 语义与关联标识 | Accepted | `ADR-0013-opentelemetry.md` |
| ADR-0014 | 部署方式第一阶段采用 Docker Compose | Accepted | `ADR-0014-deployment.md` |
| ADR-0015 | 通信治理采用 ACK 中介式模型 | Accepted | `ADR-0015-communication-governance.md` |
| ADR-0016 | 投递语义采用 At-least-once + 幂等 | Accepted | `ADR-0016-at-least-once-idempotency.md` |
| ADR-0017 | 数据隔离以 project_id + 服务端授权为主，RLS 纵深防御 | Accepted | `ADR-0017-data-isolation.md` |
| ADR-0018 | ACK 运行时代码位置：契约包 + 单体内核模块（Phase 1–4） | Accepted | `ADR-0018-ack-runtime-location.md` |
| ADR-0019 | 本地开发对象存储改用 s3mock（修订 ADR-0009 本地条款） | Accepted | `ADR-0019-local-object-storage-s3mock.md` |
| ADR-0020 | Schema 与版本命名约定（D-02 裁决） | Accepted | `ADR-0020-schema-version-naming.md` |
| ADR-0021 | GitHub 集成认证采用单租户 PAT（v0.1），GitHub App 留待 v0.2 | Accepted | `ADR-0021-github-integration-authentication.md` |
| ADR-0022 | ACK 通用运行时抽取范围与独立 Host 边界（M9 / E1） | Proposed | `ADR-0022-ack-server-extraction-scope.md` |

## 变更流程

1. 复制 `ADR-0000-template.md` 新建编号。
2. 写清背景、备选、决策、后果与重新评估条件。
3. 涉及架构基线、权限模型、安全策略的 ADR 需人类批准后生效。
4. 合并后更新本索引。
