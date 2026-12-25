# ADR-0014: 部署方式第一阶段采用 Docker Compose

- **状态：** Accepted
- **日期：** 2026-12-26
- **决策者：** RelayForge 架构组（M0 基线）
- **关联文档：** `docs/architecture/04-relayforge-technical-architecture.md` §17、`docs/roadmap/06-implementation-plan-and-engineering-backlog.md` M0-01

## 背景与问题

第一阶段组件为 Backend、Worker/Dispatcher、PostgreSQL、S3 兼容对象存储、Reverse Proxy、Frontend。目标是新环境按文档可启动、安装与构建可重复，不引入 Kubernetes。

## 备选方案

| 方案 | 优点 | 缺点 |
|---|---|---|
| Docker Compose | 一条命令起本地依赖与整套服务；CI 可复用；团队/Agent 上手快 | 单机部署；无自动扩缩容与自愈编排 |
| Kubernetes | 生产级编排 | 第一阶段运维复杂度过高，明确不做 |
| 裸机脚本 | 依赖少 | 环境漂移、复现困难 |

## 决策

- 提供根目录 `docker-compose.yml`：本地开发依赖 `postgres`（16-alpine）与 `minio`；后端/前端先通过 pnpm 脚本本地启动，容器化应用服务在后续需要时以独立 profile 增加。
- 所有运行配置通过环境变量注入（模板 `.env.example`），真实 `.env` 不入库。
- 反向代理与生产编排在部署里程碑补齐；数据卷使用命名卷，本地可用 `docker compose down -v` 清理。
- CI 使用 GitHub Actions 的 service container 运行 PostgreSQL，与 Compose 镜像版本保持一致（`postgres:16-alpine`）。

## 理由

- 满足 M0-01“新环境按文档可启动、安装和构建可重复、不包含真实密钥”。
- 与 PostgreSQL/Outbox 架构匹配，无需额外编排层。

## 代价与风险

- 生产高可用（数据库 HA、Worker Pool 多副本）需后续架构演进，不在第一阶段承诺。
- Compose 版本/环境差异 → 镜像标签与 Node/pnpm 版本固定。

## 重新评估条件

- 进入多机生产部署或需要高可用、自动扩缩容时；
- 客户要求私有化交付编排标准。

## 落地影响

- 根目录 `docker-compose.yml`、`.env.example`、`pnpm db:up` / `db:down`。
- `scripts/migration-test.mjs` 复用 Compose 在隔离项目名下起干净 PostgreSQL。
