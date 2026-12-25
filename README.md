<div align="center">

# RelayForge

**Governed Human + Agent Collaboration Platform**

连接异构 Agent 与人类成员：受治理的通信、任务协作、证据交接、执行追踪与人类决策。

</div>

## 当前状态

| 里程碑 | 状态 |
|---|---|
| M0 工程基线（Monorepo、CI、AGENTS.md、ADR、测试基础设施） | ✅ 已完成 |
| M1 ACK Foundation（Identity、Project、Membership、Policy） | 待启动 |
| M2–M9 | 见 `docs/roadmap/06-implementation-plan-and-engineering-backlog.md` |

## 架构概览

```text
Experience Layer        applications/relayforge-engineering/frontend
        │
Domain Application      applications/relayforge-engineering/{domain,backend,integrations}
        │                RelayForge Engineering Pack（首发：缺陷协同定性与修复验证）
        │
ACK Kernel              packages/ack-{core,api,sdk,adapters}
        │                Agent Collaboration Kernel（通用协作原语）
        │
Agent Runtime           外部 Test / Developer / QA Agent + Outbound Connector
```

依赖方向单向：Domain Application 依赖 ACK；ACK 不依赖领域应用。边界由 `pnpm test:arch` 强制检查。

## 快速开始

前置要求：Node.js ≥ 22、pnpm ≥ 10、Docker（本地 PostgreSQL / MinIO）。

```bash
pnpm install
cp .env.example .env

# 启动本地依赖（PostgreSQL 16 + MinIO）
pnpm db:up

# 应用数据库迁移
pnpm --filter @relayforge/engineering-backend run prisma:migrate:deploy

# 启动后端（http://localhost:3000/api/v1/health）
pnpm dev:backend

# 启动前端控制台（http://localhost:5173）
pnpm dev:frontend
```

## 质量门禁

```bash
pnpm check          # format + lint + typecheck + architecture + secrets + tests
pnpm build          # 构建全部包与前后端
pnpm test:migration # 在干净 PostgreSQL 容器上验证迁移与幂等重跑
pnpm check:audit    # 依赖漏洞扫描
```

## 仓库结构

```text
docs/        产品、架构、ADR、规格、开发规范与路线图
packages/    ACK 通用内核包（core / api / sdk / adapters）
applications/relayforge-engineering/  RelayForge Engineering Pack（backend / frontend / domain / integrations）
tests/       unit / integration / contract / e2e / reliability / eval
scripts/     门禁脚本（架构检查、密钥扫描、迁移测试）
examples/    示例（后续里程碑补充）
```

## 文档索引

- 产品总体设计与路线图：`docs/vision/01-relayforge-product-overview-and-roadmap.md`
- ACK 内核架构：`docs/architecture/02-ack-kernel-architecture.md`
- Agent-Native 研发体系：`docs/development/03-agent-native-engineering.md`
- 技术架构：`docs/architecture/04-relayforge-technical-architecture.md`
- Domain Pack 扩展规范：`docs/architecture/05-ack-domain-pack-extension-spec.md`
- 实施计划与任务分解：`docs/roadmap/06-implementation-plan-and-engineering-backlog.md`
- 架构决策记录：`docs/decisions/README.md`
- 文档勘误记录：`docs/development/doc-errata.md`

## 参与贡献

请先阅读 `AGENTS.md`、`CONTRIBUTING.md`、`SECURITY.md` 与 `CODE_OF_CONDUCT.md`。

## 许可证

[Apache-2.0](./LICENSE)
