# 设计文档勘误记录（M0）

状态：已修订并归档到本仓库 `docs/`。原始上传件保留在只读目录，不原地修改。

| # | 文档 | 问题 | 修订 |
|---|---|---|---|
| 1 | 01 产品总体设计与路线图 | 页眉版本为 V0.4，文末“版本说明”仍写“V0.3 将……” | 版本说明更新为 V0.4 内容并保留 V0.3 历史说明 |
| 2 | 02 ACK 内核架构 | 页眉版本为 V0.3，文末“版本说明”仍写“V0.2 将……” | 版本说明对齐为 V0.3 |
| 3 | 05 Domain Pack 扩展规范 | 3 处出现重复词 `RelayForge Engineering Pack Pack` | 统一改为 `RelayForge Engineering Pack` |
| 4 | 06 实施计划与任务分解 | §18 首批任务列出 `M1-04 跨项目越权测试基线`，但 §4 没有 EPIC M1-04 定义 | §4 新增 EPIC M1-04（范围、验收）；§18 明确为两批：M0 四项先创建，M0 验收通过后创建 M1 四项 |
| 5 | 05 Domain Pack 扩展规范 | §4.1 Manifest 示例与正文不一致：`eventSchemas` 带 `.v1` 后缀而正文事件类型不带；缺少正文提到的质疑/澄清消息 Schema；目录有 `policies/`、`migrations/` 但 Manifest 无对应声明 | Manifest 示例补充 `relayforge.engineering.defect.challenge.v1`、`clarification.v1`，事件名去掉 `.v1`，新增 `policies` 与 `migrations` 段；§6 补充事件命名与版本约定说明 |
| 6 | 04 / 05 领域表归属 | 未明确 ACK 30 张表之外领域表由谁创建与管理 | 05 新增 §3.4“领域数据表归属”：ACK Migration 只管通用表；Domain Pack 拥有领域表，通过 Manifest `migrations.namespace` 声明，ACK 通过 Domain Reference 引用且不建外键 |

## 一致性核对（修订后）

- 01 §5 能力地图、02 §15 第一阶段必须实现、04 §6 表清单、06 M0–M9 里程碑四者范围一致。
- 05 §17 验收标准与 06 M9-01/M9-02 对应。
- 状态机 `SUSPECTED → … → MERGED` 仅在 04 §11（Engineering Pack 状态机）出现，未进入 02 ACK 枚举。

---

## M5 后复盘增补（2026-12-27，按“目标偏移与质量复盘”裁决）

> 更正：上文“一致性核对”中“01 §5、02 §15、04 §6、06 M0–M9 范围一致”的表述过于乐观。M5 交付后复核发现以下文档间不一致，逐项裁决如下（原始文档正文不改，裁决与豁免以 ADR/本记录为准）。

| # | 文档 | 问题 | 裁决 / 状态 |
|---|---|---|---|
| 7 | 05 §16 vs 06 | 05 §16 写“第一阶段必须实现”Domain Pack Manifest、Schema Registry、Workflow/Decision/Artifact Type 声明、权限声明、Contract Test 规范；06 将 Domain Pack Manifest / Contract Registry（M9-01/02）排到 M9 | **以 06 的里程碑顺序为准**：M6 仅落地领域运行时所需的最小领域 Schema 注册、领域权限种子与 Artifact Type 字符串约束；Manifest 规范、Contract Registry、Contract Test 规范、Domain Pack 安装/升级/禁用审计顺延至 M9；05 §16 的阶段口径待 M9 前由人类决定是否修订 |
| 8 | 01 §5 / 04 §15 / ADR-0013 vs 06 | 01 将 Trace、Metrics 列为“基础版必须”，ADR-0013 已接受 OTel，但 06 的 M0–M9 没有任何 epic 负责可观测性；当前只有 audit_events + requestId（无 trace 透传、无 metrics） | 新增 **OBS-01 / OBS-02** 工作项（见推进表 §4.4），排在 M8 前置；Phase 1 交付视为已知缺口（不追认已满足） |
| 9 | 01 §9 / 04 §16 vs 06 | 产品文档列 10–11 个核心页面，但 06 没有任何前端/控制台任务，D-03 长期悬空；当前前端仅脚手架 | **D-03 裁决（2026-12-27）**：与 M6/M7 并行交付 3 页面最小控制台（项目工作台、DefectCase 详情与证据时间线、人工审批中心）；其余页面 M8 后再排 |
| 10 | AGENTS §1/§2 vs 02 §18 与实际结构 | AGENTS 称 ACK 位于 `packages/ack-*`，实际 ACK 运行时（约 1.46 万行）在 RelayForge backend 的领域无关模块中，`packages/ack-*` 为契约/常量/SDK/适配契约（约 1,178 行） | **ADR-0018** 记录 Phase 1–4“契约包 + 单体内核模块”形态与 M9 抽取准入；新增架构门禁 R7 保证内核模块不得引入领域包；AGENTS.md 正文暂不改，M9 抽取后由人类决定是否更新 |
| 11 | ADR-0009 本地条款 vs 实际 `docker-compose.yml` | ADR-0009 约定本地用 MinIO；MinIO 社区镜像已无法从 Docker Hub/Quay 拉取，M5 改为 `adobe/s3mock` | **ADR-0019** 正式替代 ADR-0009 的本地落地条款（生产仍为任意 S3 兼容存储）；已在 `.env.example` 注明 `S3_AUTO_CREATE_BUCKET` 本地便利开关 |
| 12 | M3 原始范围未闭合 | M3-03 范围含 SDK 上传 Artifact；M3-04 含速率限制；M3-01 幂等仅覆盖消息/公告 5 个写接口；Inbox 分页为内存实现 | SDK Artifact 上传与创建类写接口（6 个）`Idempotency-Key` 已在 M3 收口分支补齐；公告速率限制、Inbox 数据库侧分页、其余状态迁移写接口幂等保留为 M8 前待办（推进表 §4.4）；原始范围不追认 |

| 13 | 05 §3.4 / AGENTS §5 vs 迁移目录 | 领域表应与 ACK 通用表分目录管理；M6 的 `defect_cases` / `defect_case_evidence` 暂与 ACK 表共用 `prisma/migrations` 目录（以迁移名前缀与文件头标注归属） | 记录为已知偏离 Q-08；M9 抽取 Domain Pack 时按命名空间拆分并迁移历史迁移簿；`pnpm test:migration` 已校验 43/5/87 种子与 38 张表 |

---

## v0.1.0 tag 与 main 差异勘误（H3，2027-01-02）

> 口径：`v0.1.0` tag（`2c6d236`）对应的镜像、SBOM 与 cosign 签名是该发布快照的权威产物；`main` 在其之上的演进尚未切新 tag，**不得把 `main` 的新增能力写成 `v0.1.0` 已发布内容**。

| # | 差异面 | 问题 | 裁决 / 现状 |
|---|---|---|---|
| 14 | `v0.1.0` tag vs `main` | `package.json` 版本仍为 `0.1.0`，但 `main` 已包含 Sprint 1–4（G1–G4/B1–B5/C1–C4/D1/D2）、E1–E4（ACK 运行时抽取与最小独立 Host）、H1（API/SDK 导出面门禁）、F3（Capability Schema 最小版）、H2（前端 a11y/权限态测试）、H3（依赖漏洞清零）等数十个提交，与 tag 快照显著不同 | 以 `docs/releases/v0.1.0.md`「v0.1.0 之后的 main 演进基线」与 `CHANGELOG.md [Unreleased]` 为准；已发布产物仍以 `v0.1.0` tag 的签名 digest 为准。待下一版本 tag（如 `v0.1.1` / `v0.2.0`）时按 `pnpm check:release` 重跑发布门禁并签名，不追认到 `v0.1.0` |
| 15 | 依赖审计口径 | 历史记录“3 个 moderate 位于 devDependency 链、风险接受”已过期 | H3 在 `pnpm-workspace.yaml` 增加精确 overrides（`@typescript-eslint/typescript-estree>minimatch`、`minimatch>@isaacs/nonrecursive-glob-match`），`pnpm check:audit` 现为 **0 漏洞**；该覆盖仅作用于 lint 开发链，不影响生产镜像 |
