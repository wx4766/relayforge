# ADR-0009: Artifact 采用元数据入库 + S3 兼容对象存储

- **状态：** Accepted
- **日期：** 2026-12-26
- **决策者：** RelayForge 架构组（M0 基线）
- **关联文档：** `docs/architecture/02-ack-kernel-architecture.md` §9、`docs/architecture/04-relayforge-technical-architecture.md` §10

## 背景与问题

证据（日志、截图、测试报告、Patch）体积大且不可信，不能内嵌进消息载荷；必须可溯源（Provenance）、可版本化、受权限控制，并支持短期访问地址。

## 备选方案

| 方案 | 优点 | 缺点 |
|---|---|---|
| PostgreSQL 元数据 + S3 兼容对象存储（本地 MinIO） | 大文件不入库；预签名 URL 短期授权；可替换云厂商 | 需保证元数据与对象的一致性（Finalize 校验） |
| 文件直接存数据库（bytea） | 事务一致 | 备份膨胀、大对象性能差、流式传输不便 |
| 本地文件系统 | 简单 | 多实例/容器不共享、权限与生命周期难管理 |

## 决策

- 元数据存于 PostgreSQL `artifacts` 表：ID、`project_id`、类型、大小、SHA-256 Hash、版本、来源 Principal、关联 WorkItem/Execution/Message、时间、访问策略、存储 Key。
- 二进制内容存于 S3 兼容对象存储；本地开发用 MinIO（Docker Compose），生产可替换任意 S3 兼容服务。
- 上传流程：创建上传请求 → 短期预签名上传 URL → Finalize（服务端校验大小与 Hash）→ 标记可用。
- 下载流程：权限校验（资源 ACL + 项目范围）→ 生成短期下载 URL；禁止直接暴露桶或用户可指定任意对象 Key。
- 消息只引用 Artifact ID（`artifact_refs`），不内嵌内容。
- Artifact 内容始终视为不可信输入：服务端不执行上传文件；Domain Pack 校验器仅做格式/元数据/业务完整性检查（05 §9）。
- Provenance 用于追溯来源，不等于内容可信。

## 理由

- 与 ACK “Artifact 独立于 Message” 的边界一致。
- 预签名 URL 避免大文件穿过 API 进程，同时权限仍在服务端判定。

## 代价与风险

- 元数据与对象的一致性：Finalize 校验失败需可清理孤儿对象；删除需软删除/保留策略。
- 对象存储凭证管理（本地 `.env` 示例，生产由环境注入）。

## 重新评估条件

- 需要跨区域复制或合规留存策略；
- 单桶吞吐/成本成为瓶颈。

## 落地影响

- M5-01 元数据与 ACL；M5-02 Object Storage Adapter、上传/下载/校验/预留策略。
- 本地 `docker compose up minio` 提供 S3 端点（`.env.example` 已列出变量）。
