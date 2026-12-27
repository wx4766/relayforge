# M5 Evidence 实施记录（Artifact / 对象存储）

- **分支**：`feat/m5-evidence`（基于 `main` `9290025`）
- **依据**：`docs/roadmap/06` §8（M5-01 / M5-02）、`docs/architecture/04` §10、`docs/decisions/ADR-0009-artifact-storage.md`、`docs/architecture/05` §9
- **状态**：核心薄切完成；**权限模型扩展（3 权限 / 6 角色映射 / ACL 资源类型 `artifact`）待人类批准后合入 `main`**
- **结论**：Artifact 元数据、预签名上传/下载、Finalize 校验、版本/Provenance、资源 ACL、软删除与保留窗口、消息 `artifactRefs` 接入真实 Artifact 已完成；全量 36 文件 / 203 条测试通过，且真实 S3 兼容服务（s3mock）端到端冒烟通过。

## 1. 范围与验收对照

| 规划条目 | 验收点 | 落地 |
|---|---|---|
| M5-01 Artifact Metadata | 元数据、Hash、版本、Provenance、Project 与 Resource ACL | `artifacts` 表 + `ArtifactStatus`；`sha256`/`sizeBytes`/`contentType`/`artifactType`/`version`/`supersedesArtifactId`/`sourcePrincipalId`/`workItemId`/`executionId`；`ack.artifact.*` 权限；`resource_acls.resource_type = 'artifact'` |
| M5-02 Object Storage Adapter | 上传请求、短期上传 URL、Finalize、Hash/Size 校验、短期下载 URL、删除/保留策略基础能力 | `StorageModule`（`OBJECT_STORAGE` token）；`S3ObjectStorage`（AWS SDK v3 presigner）+ `InMemoryObjectStorage`（测试/显式 memory）；`POST /artifacts` 返回上传票据；`POST /artifacts/{id}/finalize`；`POST /artifacts/{id}/download-url`；`DELETE /artifacts/{id}`；`retentionUntil` |
| 验收：未授权不能下载 | 成员/ACL/跨租户边界 | `requireArtifact`（项目权限 + `joinedAt` 之外的资源 ACL `evaluateAcl`）；跨租户清单 102 条含 6 个新路由，逐条 401/403-404 + 审计 + 状态零变更快照（含 `artifacts` 表） |
| 验收：内容与元数据 Hash 一致 | Finalize 服务端重算 | 服务端 `HEAD` 校验大小上限与声明值，再流式计算 SHA-256；任一不一致 → `REJECTED`、删除对象、审计 `artifact.finalize_rejected` |
| 验收：对象 Key 不可被用户任意指定 | Key 服务端生成 | `projects/{projectId}/artifacts/{artifactId}`；API 不接受 `storageKey`（白名单 400）；响应序列化器不返回 `storageKey` |
| 验收：文件按不可信输入处理 | 不解析/不执行、限长限大小、安全响应头 | 内容仅做大小上限（100 MiB）与 SHA-256；MIME 白名单式语法校验；文件名禁止控制字符；下载 `Content-Disposition: attachment` + `filename*`，`X-Content-Type-Options` 由对象存储/代理层承担 |

## 2. 数据模型与迁移

迁移 `20261226050000_m5_evidence`（additive only，forward-fix 回滚；由 `prisma migrate diff` 生成后手工加入种子与注释）：

- 枚举 `ArtifactStatus`：`PENDING_UPLOAD`、`AVAILABLE`、`REJECTED`、`DELETED`。
- 表 `artifacts`（列均为 `NOT NULL`，除可空关联）：`id`、`project_id`、`name`、`artifact_type`（默认 `file`）、`content_type`、`size_bytes`、`sha256`、`version`（默认 1）、`supersedes_artifact_id`、`status`、`storage_key`（唯一）、`source_principal_id`、`work_item_id`、`execution_id`、`retention_until`、`available_at`、`deleted_at`、`created_at`、`updated_at`。
- 外键：`project_id → projects(id) ON DELETE CASCADE`；`source_principal_id → principals(id) RESTRICT`；`supersedes_artifact_id → artifacts(id) SET NULL`；`message_artifacts.artifact_id → artifacts(id) RESTRICT`（原逻辑引用升级为真实外键）。
- 索引：`(project_id, created_at)`、`(project_id, status)`、`(project_id, work_item_id)`、`(project_id, execution_id)`、`storage_key` 唯一。
- 幂等种子：`ack.artifact.read` / `ack.artifact.create` / `ack.artifact.manage`，共 6 条角色映射（PROJECT_ADMIN 3、PROJECT_MEMBER 2、PROJECT_VIEWER 1），累计 **39 权限 / 5 角色 / 78 映射**。
- `pnpm test:migration` 校验：36 张表、39/5/78 种子、`messages_immutable` 触发器、`message_artifacts_artifact_id_fkey`、6 条迁移记录与幂等重跑。

## 3. API 与权限（OpenAPI 117 操作 / 85 path / 88 Schema）

| 方法与路径 | 权限 | 行为 | 审计 |
|---|---|---|---|
| `POST /projects/{projectId}/artifacts` | `ack.artifact.create` | 校验元数据与同项目引用；生成 key；返回 `{ artifact, upload: { url, method: "PUT", headers, expiresAt } }`（900s） | `artifact.upload_requested` |
| `GET /projects/{projectId}/artifacts` | `ack.artifact.read` | 过滤 `artifactType`/`status`/`workItemId`/`executionId`，排除 `DELETED`，按 ACL 过滤 | — |
| `GET /projects/{projectId}/artifacts/{artifactId}` | `ack.artifact.read` | 元数据；`DELETED` 视为 404 | — |
| `POST /projects/{projectId}/artifacts/{artifactId}/finalize` | `ack.artifact.create`（仅上传者或人类 `PROJECT_ADMIN`） | `PENDING_UPLOAD → AVAILABLE`；幂等；对象缺失/大小或哈希不符 → 409 | `artifact.available` / `artifact.finalize_rejected` |
| `POST /projects/{projectId}/artifacts/{artifactId}/download-url` | `ack.artifact.read` | 仅 `AVAILABLE`；返回 300s 预签名 GET（attachment + `filename*`） | `artifact.download_url_issued` |
| `DELETE /projects/{projectId}/artifacts/{artifactId}` | `ack.artifact.manage` | 软删除（204，幂等）；`retentionUntil` 未到 409；尽力删除对象 | `artifact.deleted` |

- 权限/拒绝码/审计常量在 `packages/ack-core` 单一来源：3 权限（均非人类专属 → Agent 可上传/读取）、拒绝原因 `ARTIFACT_OWNER_REQUIRED`、5 个审计动作。
- 资源 ACL：`ACL_RESOURCE_TYPES` 增加 `artifact`；`ack.artifact.read` 加入 `ACL_CONTROLLABLE_PERMISSIONS`（存在 ACL 条目即受限，需显式 ALLOW，DENY 优先）。ACL 管理校验目标 Artifact 同项目且未删除。
- 消息接入：`persistMessage` 在同一事务内校验每个 `artifactRefs` 条目必须存在、同项目、`AVAILABLE`、且发送者经 ACL 可读；否则 400 `VALIDATION_ERROR` 且不产生消息/Outbox/幂等记录。M2 消息用例与契约夹具改为真实 Artifact。

## 4. 对象存储适配

- 接口 `ObjectStorage`：`createUploadUrl`、`createDownloadUrl`、`headObject`、`digestObject`（流式 SHA-256 + 实际字节数）、`deleteObject`。
- `S3ObjectStorage`：AWS SDK v3（`@aws-sdk/client-s3` + `@aws-sdk/s3-request-presigner`），`forcePathStyle` 兼容 MinIO/s3mock。
  - 上传 URL：`PutObjectCommand` + `signableHeaders: new Set(['content-type'])`，使 `X-Amz-SignedHeaders=content-type;host`；客户端 PUT 必须携带声明 MIME。
  - `requestChecksumCalculation` / `responseChecksumValidation` 设为 `WHEN_REQUIRED`，避免 SDK 把空 body 的 `x-amz-checksum-crc32` 写进预签名 URL。
  - 下载 URL：`ResponseContentType` + `ResponseContentDisposition: attachment; filename="..." ; filename*=UTF-8''...`（`contentDispositionFor` 清理 ASCII fallback 并编码 UTF-8 名称）。
  - 缺失对象（`NotFound`/`NoSuchKey`/404）映射为 `null`。
  - `S3_AUTO_CREATE_BUCKET=true` 时首次签发上传 URL 前 `HeadBucket`，404 则 `CreateBucket`（本地开箱；生产默认 false，桶由基础设施预建）。
- 驱动选择：`ARTIFACT_STORAGE_DRIVER=memory|s3`；未设置时 `NODE_ENV=test` → memory，其它 → s3。默认 S3 配置与 `.env.example` 一致（本地开发默认值，非真实密钥）。
- 本地编排偏离：MinIO 社区镜像已无法从 Docker Hub 拉取（`minio/minio` denied），`docker-compose.yml` 的本地对象存储改为 `adobe/s3mock`（服务名 `s3mock`，端口映射 `${S3_PORT:-9000}:9090`，非持久）；`pnpm db:up` 同步改为 `postgres s3mock`。ADR-0009 的“S3 兼容可替换”结论不变；生产仍接 MinIO/云 S3。

## 5. 关键设计决策

| 决策 | 选择 | 理由 |
|---|---|---|
| Finalize 校验顺序 | 先 `HEAD`（对象大小上限 + 声明大小），再流式 `digestObject` | 拒绝超大对象前不读取内容，避免被超大上传拖垮（DoS） |
| 拒绝语义 | 大小/哈希不一致 → `REJECTED` + 删除对象；对象缺失 → 409 保持 `PENDING_UPLOAD` | 不一致是终态（需重建 Artifact）；尚未上传允许重试 finalize |
| 上传票据幂等 | `POST /artifacts` 幂等策略 `none`（每次生成新 Artifact） | 上传请求是一次资源创建；重复调用应得到独立记录，而不是复用密钥 |
| 下载 URL | 每次签发记 `artifact.download_url_issued` | 证据访问可追溯；TTL 300s |
| 删除 | 软删除 + 可空 `retentionUntil`；对象尽力删除 | 与保留策略/审计兼容；对象删除失败仅告警，元数据已不可再签发 URL |
| Provenance | `sourcePrincipalId` 取自认证主体；`workItemId`/`executionId` 必须同项目，未给工作项时由执行派生；不一致 400 | 不可伪造来源；引用越界走统一 404 + 审计 |
| 版本 | `supersedesArtifactId` → `version = 旧版本 + 1`；允许分叉（版本号表示谱系深度） | 最小版本模型；强制单线分支需额外业务规则，不在 M5 |
| 消息引用校验 | 写入事务内校验；失败统一 400 且不泄露跨项目存在性 | 全有或全无；与 Outbox/幂等同事务一致 |

## 6. 验证记录

| 命令 | 结果 |
|---|---|
| `pnpm check`（无 DB） | PASS；17 文件 passed / 19 skipped；89 passed / 114 skipped |
| `TEST_DATABASE_URL=… pnpm test:ci` | PASS；**36 文件 / 203 条 / 0 skipped**；覆盖率 lines 92.26%、statements 90.86%、functions 96.96%、branches 80.49%（阈值含新增 `artifacts/**`：89/86/94/74） |
| `pnpm test:migration` | PASS；36 表、39/5/78 种子、FK、触发器、6 条迁移、幂等重跑 |
| `pnpm build` | PASS |
| `pnpm check:audit` | PASS（无已知漏洞） |
| `pnpm check:authz` / `pnpm check:api-docs` | PASS；117 路由（4 公开 / 113 受保护 / 102 跨租户）、117 操作目录同步 |
| 真实 S3 兼容冒烟（`adobe/s3mock` + 编译后的 `S3ObjectStorage`） | PUT 200；HEAD `{sizeBytes:17, contentType:'text/plain'}`；SHA-256 匹配；GET 200（`content-type: text/plain`、`content-disposition: attachment; filename="Evidence __.txt"; filename*=UTF-8''…`）；DELETE 后 HEAD null。注意：s3mock 不校验 SigV4，错误 Content-Type 的 PUT 仍返回 200；签名绑定由单元测试对 `X-Amz-SignedHeaders=content-type;host` 的断言保证 |

**测试增量**：M5 集成 `tests/integration/artifacts.integration.test.ts`（7 条）、M5 契约 `tests/contract/m5-api.contract.test.ts`（1 条）、M5 单元 `tests/unit/m5-components.test.ts`（13 条）；M2 消息/契约测试改用真实 Artifact；跨租户安全测试扩展 6 条路由与 `artifacts` 快照。

## 7. 未完成 / 后续

- M3-03 补全项：Connector SDK / CLI 的 Artifact 上传（可基于本 API 实现，未在本轮做）。
- 保留策略自动清理任务（`retentionUntil` 到期自动删除/归档）、孤儿对象清理（删除对象失败后的补偿）。
- 列表分页（沿用 M4 记录，M8 规模测试前统一）。
- 恶意内容扫描/隔离执行见 M8（EPIC M8-01 文件上传攻击、恶意 Artifact）。
- 权限模型扩展待老汪批准后合入 `main`（见推进表 D-05）。
