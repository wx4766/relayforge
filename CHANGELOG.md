# Changelog

本项目遵循 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/) 与 [Semantic Versioning](https://semver.org/lang/zh-CN/)。

## [Unreleased]

## [0.1.0] - 2026-12-26

### Added

- **M0 工程基线**
  - pnpm workspace 单仓（`packages/ack-*`、`applications/relayforge-engineering/*`、`tests/*`）
  - TypeScript strict、ESLint 9、Prettier 3、EditorConfig
  - `AGENTS.md` 工程规则与 `.github` PR / Issue 模板、CODEOWNERS、CI 工作流
  - 17 份架构决策记录（`docs/decisions/ADR-0001` – `ADR-0017`）
  - 首批设计文档归档与 6 处文档勘误（`docs/development/doc-errata.md`）
  - 架构边界门禁脚本（6 条规则）与密钥扫描脚本
  - Vitest 单元测试、OpenAPI 契约测试（`/api/v1/health`）、PostgreSQL 集成测试基础设施
  - Prisma baseline migration 与 Docker 迁移测试脚本
  - NestJS 后端骨架（`/api/v1/health`、请求追踪 ID）与 React + Vite 控制台骨架
  - Docker Compose 本地依赖（PostgreSQL 16、MinIO）
