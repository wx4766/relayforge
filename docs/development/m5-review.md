# M5 评审记录（Evidence / Artifact）

- **评审对象**：分支 `feat/m5-evidence`（M5-01 / M5-02）
- **评审依据**：`docs/roadmap/06` §8、`docs/architecture/02` §9、`docs/architecture/04` §10、`docs/architecture/05` §9、ADR-0009/0017、`AGENTS.md`
- **结论**：评审发现并修复 2 项 P1 实现问题（预签名上传未绑定 Content-Type、SDK 默认校验和污染预签名 URL）与 2 项 P2 本地运行问题（MinIO 镜像不可用、桶未预建）；1 项 P2 大对象 DoS 风险在实现中以“先 HEAD 后摘要”规避；另有 2 项 P3 修正。最终全量 36 文件 / 203 条通过。

## 发现与修复

| 编号 | 级别 | 问题 | 修复 | 回归验证 |
|---|---|---|---|---|
| R5-01 | P1 | **预签名上传 URL 未绑定 Content-Type**：`getSignedUrl(PutObjectCommand)` 默认 `X-Amz-SignedHeaders=host`，`content-type` 在 SDK 预签名器中被加入 `unsignableHeaders`；客户端可用任意 MIME 上传，与已校验元数据不一致 | 传 `signableHeaders: new Set(['content-type'])`，URL 变为 `X-Amz-SignedHeaders=content-type;host` | `m5-components.test.ts` 断言解码后的 SignedHeaders 含 `content-type;host` 与响应 `headers['Content-Type']` |
| R5-02 | P1 | **新版 AWS SDK 默认校验和进入预签名 URL**：`x-amz-checksum-crc32=AAAAAA==`（空 body 的 CRC32）被写入 PUT URL，客户端上传真实内容时会校验失败（MinIO/S3 均可能 400） | `S3Client` 配置 `requestChecksumCalculation: 'WHEN_REQUIRED'`、`responseChecksumValidation: 'WHEN_REQUIRED'` | 单测断言 URL 不含 `x-amz-checksum-crc32`；真实 s3mock PUT 200 |
| R5-03 | P2（设计评审识别，实现即规避） | **大对象 DoS 面**：若先流式 `digestObject` 再判大小，超大对象会被完整读取后才拒绝 | 实现顺序为 `headObject` 先校验 `sizeBytes > maxBytes` 或与声明不符即拒绝；仅大小一致时再流式计算 SHA-256 | 集成测试：`SIZE_MISMATCH` 路径直接拒绝并删除对象；`HASH_MISMATCH` 路径覆盖流式摘要 |
| R5-04 | P2 | **本地桶未预建导致首上传 404**：签发 URL 成功但 PUT 报 `NoSuchBucket`，本地开箱需手工建桶 | 新增 `S3_AUTO_CREATE_BUCKET`（本地 `.env.example` 默认 `true`），首次签发上传 URL 前 `HeadBucket` → 404 时 `CreateBucket`，结果缓存；生产默认 false | 单测：fake client 验证 `HeadBucket`+`CreateBucket` 各一次、并发调用只触发一次；未启用时不触碰网络 |
| R5-05 | P2 | **本地对象存储镜像不可用**：`minio/minio` 在 Docker Hub 拉取被拒（社区镜像已停止分发），`pnpm db:up` 失败 | `docker-compose.yml` 本地对象存储改为 `adobe/s3mock`（9000→9090）、`db:up` 同步；实现记录偏离说明；ADR-0009 的 S3 兼容结论不变 | 真实 s3mock 容器冒烟：PUT/HEAD/DIGEST/GET/DELETE 全链路通过 |
| R5-06 | P3 | 初版 `finalize` 失败审计把 actor 写死为 `sourcePrincipalId`/`AGENT`，人类管理员代为 finalize 时审计不实 | `recordFinalizeFailure` / `rejectPending` 接收并记录实际 `actor` | 集成测试断言拒绝审计 `outcome: FAILURE`、`resourceId` 与 action；`artifact-foreign-finalize` 的 `artifacts.denied` 断言 `ARTIFACT_OWNER_REQUIRED` |
| R5-07 | P3 | 文件名正则使用 `\u0000-\u001f` 被 ESLint `no-control-regex` 拦截，且未覆盖 C1 控制字符 | 改为 `/^[^\p{Cc}]{1,255}$/u` | `m5-components.test.ts`：控制字符名称被拒、Unicode 名称通过；lint 通过 |
| R5-08 | P3 | 测试夹具中 `executionId` 属于独立的可执行工作项，首版 provenance 测试误用 `tenant.workItemId` 造成 400 | 测试从 `prisma.execution` 读取真实 `workItemId` 再断言派生关系 | `artifacts.integration.test.ts` provenance 用例通过 |

## 已验证并加固的点

- **上传生命周期**：`PENDING_UPLOAD → AVAILABLE` 条件更新（并发 finalize 仅一次生效、不重复审计）；`AVAILABLE` 重复 finalize 幂等；`REJECTED` 终态不可再 finalize/下载；`DELETED` 从元数据读取与列表隐藏。
- **越权路径**：未认证 401、项目外成员 403、同租户 outsider 403、`ack.artifact.read` 资源 ACL DENY 403（读/列表/下载/消息引用全部生效）、ACL 资源必须同项目；跨租户清单 6 个新路由逐条验证并纳入状态零变更快照（`artifacts` 表）。
- **Provenance 不可伪造**：`sourcePrincipalId` 取认证主体；`storageKey`/`sourcePrincipalId` 出现在请求体 → 400；`executionId` + `workItemId` 不匹配 → 400；外来工作项 → 404 + 审计；`supersedes` 版本递增并拒绝已删除资源。
- **消息接入**：`message_artifacts` 外键 + 写入事务校验（可用/同项目/发送者可读）；失败引用不写消息、Outbox 或幂等记录，仅成功消息消耗计数。
- **保留与删除**：成员删除 403；管理员软删 204 + 对象删除 + 审计一次；重复删除无二次审计；未到期保留窗口 409，到期后允许删除。
- **不可信输入**：MIME/类型/SHA-256/名称/大小边界逐项校验；对象内容只做大小与摘要校验，不解析不执行；响应永不返回 `storageKey`。

## 已评估但本次不修改（附理由）

| 事项 | 决定与理由 |
|---|---|
| 已签发下载 URL 在过期前无法撤回 | 预签名 URL 由对象存储直接服务（ADR-0009 固有权衡）；TTL 300s，删除后不可再签发新 URL；不引入代理下载以保持大文件不经过 API 进程（M8 安全评审可再评估） |
| 删除时对象删除失败仅告警 | 元数据已 `DELETED` 且无法再签发下载 URL；孤儿对象记账为后续清理任务，不让对象存储抖动导致删除接口失败 |
| 预签名 URL 暴露对象键路径 | S3 协议固有限制；键由服务端生成、不可由调用者指定，短期签名即访问凭证 |
| 上传 URL 无单次使用/取消能力 | 预签名机制无一次性语义；`finalize` 状态机与哈希/大小校验决定对象是否可用，TTL 900s 后链接失效 |
| 版本链允许分叉 | `version` 表示谱系深度；同祖先多分支属于业务选择，M5 不强制线性 |
| `retentionUntil` 到期不自动删除 | 本轮提供“保护期内不可删”的基础能力；自动清理/归档任务随保留策略后续实现 |
| 列表无分页 | 沿用 M4 已记录限制，M8 规模测试前统一 |
| 对象内容扫描/反病毒/隔离执行 | 属于 M8-01（文件上传攻击、恶意 Artifact）范围；当前明确将内容视为不可信输入，不解析不执行 |
| Connector SDK/CLI Artifact 上传 | M3-03 补全项，可在现有 API 上实现；本轮未做 |
| M5 权限模型扩展 | 属权限模型变更，按 AGENTS.md §9 需人类批准；`feat/m5-evidence` 已完成实现与测试，等待批准后合入 `main`（推进表 D-05） |

## 验证差异说明

- 首轮全量 `pnpm test:ci` 在 12/26 环境通过（36 文件 / 203 条）；12/27 复跑时测试容器随沙箱休眠丢失，重建 PostgreSQL 容器并重新 `migrate deploy` 后全量通过（36/203，0 skipped），覆盖率 lines 92.26% / statements 90.86% / functions 96.96% / branches 80.49%，均满足阈值（含新增 `artifacts/**` 目录阈值 89/86/94/74）。

```
pnpm check（无 DB）                                      PASS（89 passed / 114 skipped）
TEST_DATABASE_URL=… pnpm test:ci                         PASS（36 files / 203 tests / 0 skipped，覆盖率阈值通过）
pnpm test:migration                                      PASS（36 表、39/5/78 种子、FK、触发器、6 条迁移、幂等重跑）
pnpm check:authz / pnpm check:api-docs                   PASS（117 路由 / 117 操作目录）
pnpm build / pnpm check:audit                            PASS
S3 兼容冒烟（s3mock + compiled S3ObjectStorage）          PASS（PUT/HEAD/DIGEST/GET/DELETE）
```
