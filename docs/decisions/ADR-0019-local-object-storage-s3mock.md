# ADR-0019: 本地开发对象存储改用 s3mock（修订 ADR-0009 本地落地条款）

- **状态：** Accepted（2026-12-27，按老汪指令执行）
- **日期：** 2026-12-27
- **决策者：** RelayForge 架构组（人类批准：2026-12-27）
- **关联文档：** `docs/decisions/ADR-0009-artifact-storage.md`、`docs/development/m5-implementation-record.md`

## 背景与问题

ADR-0009 决定 Artifact 元数据入库、内容存 S3 兼容对象存储，并写明“本地开发用 MinIO（Docker Compose）”“本地 `docker compose up minio` 提供 S3 端点”。M5 实施期间（2026-12-27）实测 Docker Hub 的 `minio/minio` 镜像已无法拉取（`pull access denied`），`quay.io/minio/minio` 同样未授权；按原条款 `pnpm db:up` 与本地对象存储首传流程无法工作。生产/预发使用 S3 兼容存储的决策本身不受影响。

## 备选方案

| 方案 | 优点 | 缺点 |
|---|---|---|
| A. 本地继续要求 MinIO 镜像（固定旧标签/私有仓库） | 与 ADR-0009 字面一致，数据可持久 | 镜像来源不可靠、不可复现；阻断本地开发 |
| B. 本地改用其他持久 S3 兼容服务（如 SeaweedFS/LocalStack） | 持久 | 镜像体积/启动成本高、引入新组件；本轮未验证 |
| C. 本地改用 `adobe/s3mock`（S3 兼容测试服务，非持久），应用支持首次自动建桶 | 镜像可得、启动快、与真实 S3 API 兼容；M5 已端到端验证预签名 PUT/GET/HEAD/删除 | 本地重启丢对象；不校验 SigV4 签名头，仅用于本地/冒烟 |
| D. 本地改为内存驱动 | 零依赖 | 无法验证 S3 路径与预签名 URL |

**选定：方案 C（本地开发/冒烟）；生产/预发仍为任意 S3 兼容存储。**

## 决策

1. ADR-0009 其余条款保持不变：元数据在 PostgreSQL、内容在 S3 兼容对象存储、预签名上传/下载、Finalize 校验。
2. **仅替代 ADR-0009 的本地开发落地条款**：
   - `docker-compose.yml` 对象存储服务改为 `adobe/s3mock:latest`（服务名 `s3mock`，宿主端口 `${S3_PORT:-9000}` 映射容器 `9090`，数据不持久）。
   - `pnpm db:up` 启动 `postgres` 与 `s3mock`。
   - `.env.example` 默认 `S3_AUTO_CREATE_BUCKET=true`：应用在本地首次签发上传 URL 前通过 `HeadBucket`→404 时 `CreateBucket`（仅本地便利，生产默认关闭，由基础设施预建桶）。
   - 测试默认使用内存驱动（`ARTIFACT_STORAGE_DRIVER=memory`，`NODE_ENV=test` 自动选择），不依赖 Docker/网络。
3. 对象存储访问统一经 `ObjectStorage` 接口；生产部署可无缝切换到 MinIO/AWS S3/云厂商。
4. 本地 S3 真实路径的验证方式：`apps` 单测覆盖签名参数与流式摘要；本地冒烟使用 `s3mock` 跑通预签名 PUT/HEAD/DIGEST/GET/DELETE（记录在 `m5-review.md`）。不把 s3mock 当作生产依赖或签名校验的证明（它不强制校验 SigV4）。

## 理由

在保持“S3 兼容可替换”这一核心决策的前提下，解决本地开发不可复现问题；避免为工具链引入重型组件或不可得镜像。

## 代价与风险

- 本地重启容器后对象丢失（元数据仍在 PostgreSQL）；开发者需重新上传。缓解：文档说明 + `S3_AUTO_CREATE_BUCKET` 自动建桶。
- s3mock 不验证 SigV4；签名绑定由单测断言（`X-Amz-SignedHeaders=content-type;host`）与真实 S3 语义保证。
- CI 的集成测试使用内存驱动，S3 适配器到真实服务的回归依赖周期性冒烟（M8 可加可选 job）。

## 重新评估条件

- 需要本地持久化对象或离线端到端存储测试时；
- 或出现可信、可复现的 MinIO 镜像来源（内部 registry）时，可切回并保留 `ObjectStorage` 接口不变。

## 落地影响

- `docker-compose.yml`、`package.json`（`db:up`）、`.env.example` 已按本 ADR 调整。
- ADR-0009 正文不修改；本 ADR 作为其本地条款的替代与偏离说明。
