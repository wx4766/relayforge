<div align="center">

# RelayForge

**Governed Human + Agent Collaboration Platform**

连接异构 Agent 与人类成员：受治理的通信、任务协作、证据交接、执行追踪与人类决策。

</div>

## 当前状态

| 里程碑 | 状态 |
|---|---|
| M0 工程基线（Monorepo、CI、AGENTS.md、ADR、测试基础设施） | ✅ 已完成 |
| M1 ACK Foundation（Identity、Organization/Project/Team、Membership/RBAC/ACL、跨租户越权基线） | ✅ 已完成（M1-01 – M1-04） |
| M2 ACK Collaboration（Agent Registry、Conversation、Channel/Announcement、Message/Thread） | ✅ 已完成（M2-01 – M2-04） |
| M2.5 收口（契约元数据、文档与门禁缺口） | ✅ 已完成（A1–A4；待决设计事项见推进表 §6） |
| M3 Reliable Delivery（Outbox/Inbox、Delivery/Receipt、Connector SDK、公告异步 Fan-out） | ✅ 核心薄切完成（补全项见推进表） |
| M4 Durable Work（WorkItem、Execution/Lease/Fencing、Collaboration Session、Workflow/Decision） | ✅ 已完成并合入 `main` |
| 测试加固（覆盖率门禁、防跳过、worker 进程级、并发强化） | ✅ 已完成并合入 `main` |
| M5 Evidence（Artifact 元数据/ACL/Provenance、对象存储、短期访问 URL） | ✅ 已完成并合入 `main` |
| M6 Engineering Pack — DefectCase（状态机、证据协作、定性、根因分析、领域消息 Schema） | ✅ 已完成并合入 `main` |
| Phase 2 最小控制台与演示（D-03：工作台 / DefectCase 详情与证据时间线 / 人工审批中心、`pnpm demo:up`、浏览器黄金路径） | ✅ 已完成（`docs/development/console-demo-plan.md`） |
| 前端行业级重构（设计系统与双主题、组件库、命令面板、错误边界、响应式、§16 全部治理页面、可读主体名） | ✅ 已完成（15 页面 / 19 张 Playwright 截图零控制台错误；`pnpm demo:smoke`） |
| P2.5 可用性补丁（组织/成员入口、轮询刷新、结构化审计、描述清空、trace 透传） | ✅ 已完成 |
| M7 Patch / Verification / Merge Authorization（补丁提案、独立验证与报告校验、快照绑定审批、GitHub required status + Webhook） | ✅ 核心闭环 + 真实 GitHub 沙箱 dogfood 通过（`docs/development/p25-m7-implementation-record.md`、`docs/development/dogfood-notes.md` Round 2/3） |
| 安全加固 Round 1（架构师审视 P0/P1：证据不可变、PR 快照绑定、未授权合并分离、报告语义、租约令牌围栏、双权限审批、关键命令幂等、Inbox SQL 游标、分布式限流、工程 CLI） | ✅ P0 全部 + P1 核心（52 文件 / 289 条测试；10 迁移/42 表；`docs/development/security-hardening-implementation-record.md`） |
| 安全加固 Round 2（RF-008 收尾：Session/Workflow 幂等；RF-011 `@relayforge/engineering-sdk`；RF-012 ACK SQLite Outbox；RF-013 Trusted Runner Attestation） | ✅（54 文件 / 303 条测试；11 迁移/42 表；`docs/development/security-hardening-round2.md`） |
| RF-014 OpenTelemetry traces & metrics（Span/指标/API↔Worker↔Agent 关联、Collector 与告警规则） | ✅（57 文件 / 319 条测试；11 迁移/42 表不变；`docs/development/rf-014-opentelemetry.md`） |
| Phase 4 生产就绪（RF-015/016/017 + 部署打包：真实 S3/公网 Webhook、健康探针、工件生命周期、备份恢复与故障注入、Docker/Compose/TLS/密文） | ✅ RF-015/016 + 部署包完成；**RF-017 已由非实现方独立复核并签署（2026-12-31，审查提交 `631c045`，15/15 通过，附 5 条非阻断建议）**；详见 `docs/development/rf-017-review-pack.md`、`phase4-production-readiness.md` 与 `production-deployment.md` |
| 前后端联调与 BUG 修复（真实 Chromium + REST 15 步 / 78 条断言） | ✅ 修复 10 类真实 BUG（枚举错位、ACL 字段、公告 schema、审计 403 拖垮页面、职责分离提示、总览排序、Agent token 过期、合并审批角色/作者限制等）；`docs/development/testing-strategy.md` |
| v0.1.0 发布准备（P0） | ✅ 端到端联调纳入 CI（`e2e` job）与镜像构建校验（`image` job）；RF-017 五条尾项全部关闭并配回归测试；可信 Runner `scripts/trusted-runner.mjs` + 生产默认强制 Attestation；ADR-0021；发布工作流（ghcr 镜像 + SBOM + cosign 签名 + Release）；**`v0.1.0` 已发布**：<https://github.com/wx4766/relayforge/releases/tag/v0.1.0>（镜像 digest `sha256:ccd2774e…`，cosign 验签通过）；见 `docs/releases/v0.1.0.md` |
| 规模基准（M8-03） | ✅ 100 Agents 实测：17/17 正确性检查通过；12,200 投递 0 死信；排空瓶颈在单 Worker（~137 deliveries/s，10,000 条群 fan-out 73s）；读路径/鉴权/连接池均有富余；见 `docs/development/scale-benchmark.md` 与 `docs/development/scale-benchmark-results/` |
| Agent Eval 九套（M8-04） | ✅ 9 文件 / 18 条全绿：`collaboration` / `handoff` / `evidence` / `decision` / `reliability` / `security` / `multi-agent-isolation` / `delivery` / `broadcast-audience`，对真实 Nest 应用 + PostgreSQL + Dispatcher 运行；已纳入 `pnpm test:ci`（78 文件 / 376 条 / 0 skipped）；见 `tests/eval/README.md` |
| KPI 指标报告（P1-3） | ✅ `scripts/kpi-report.mjs` 只读 SQL 计算愿景 §11 的 15 项 KPI（schema 1.1：秒级耗时、完成/取消/确认/合入拆分、投递/处理/交接分离；分子/分母/`no_data` 语义/JSON 含实际 SQL）；集成测试 4 条纳入 `pnpm test:ci`；基线报告归档 `docs/development/kpi-baseline/`；口径见 `docs/development/kpi-metrics.md`（2027-01-02 G3 口径修正） |
| **Phase 7 试点就绪（P7-0）** | ✅ OBS-02 收口（在线 Agent / WorkItem / Execution 指标 + 3 条告警）；`kpi:report --baseline` 价值度量基线对比；`docs/development/phase7-pilot-plan.md` 试点计划（范围 / 外部条件 E1–E7 / 10 步场景 / 成功与终止标准）；全量 87 文件 / 412 条，lines 93.11%；见 `docs/development/phase7-pilot-plan.md` |
| **RF-020 开源 v0.1 发布门禁（Phase 6）** | ✅ `docs/releases/v0.1.0-manifest.json` + `pnpm check:release`（社区文件 / SBOM+cosign 工作流 / Manifest 与分目录迁移一致性），CI 与 `check` 链强制；release.yml 增加 `cosign verify` 自检与清单附件；全量 87 文件 / 410 条，lines 93.07%；见 `docs/development/rf-020-open-source-release-gate.md` |
| **RF-019 ACK Runtime 抽取（Phase 6 / Q-08）** | ✅ `@relayforge/ack-runtime` 独立可复用运行时（SchemaRegistry / 策略纯函数 / 退避租约 / Domain Pack Manifest & Registry / 迁移计划），宿主 3 处真实消费；13 迁移物理拆为核心 10 + 工程领域 3，`scripts/migrate-all.mjs` 边界校验 + 全局时间序；全量 86 文件 / 408 条；见 `docs/development/rf-019-ack-runtime-extraction.md` |
| **RF-018 IT Incident Pack（Phase 5）** | ✅ 第二个非工程领域验证 ACK 通用性：`domain-packs/it-incident/` 仅声明 Manifest + 4 个版本化消息 Schema + 3 个 Artifact 类型，零 ACK/后端代码改动、零新增表，5 条真实事故 Eval + 3 条边界单测通过；见 `docs/development/rf-018-incident-pack.md` |
| 真实生产 Compose 部署演练（P1-5） | ✅ 自建生产镜像（552 MB）起完整栈（postgres / 一次性 migrate / api / worker / TLS nginx / Docker secrets）：TLS 1.2/1.3 与 1.1 拒绝、安全头、健康探针、TLS 下 dogfood 种子与浏览器黄金路径（20 张截图、0 控制台错误）、DLQ 端点、备份→恢复→工件下载 `DRILL PASSED`（44 表 / 13 迁移 / 261 行，dump 173,615 字节）、异地归档校验；演练发现并修复密文属主/权限（容器 uid 1000）、Worker 继承 API 健康检查与密钥扫描脚本死循环 OOM 三处缺陷；全量 `pnpm test:ci` 82 文件 / 390 条；见 `docs/development/p1-5-production-compose-drill.md` |
| 运维闭环（P1-4） | ✅ DLQ 列表/重放 API（人类专属 `ack.ops.manage`、`Idempotency-Key`、逐条 `ops.dlq.replayed` 审计、迁移 `20261231120000_p1_ops_dlq_replay`，集成测试 5 条）；定时备份 + 异地归档脚本与 cron（`backup-scheduled.sh` / `offsite-archive.sh` / `relayforge-backup.cron`，脚本测试 3 条）；Collector + Prometheus 生产 overlay 与 `prometheus.yml`；运维手册 `docs/development/ops-runbook.md`；全量 `pnpm test:ci` 81 文件 / 386 条 |
| v0.1 架构复审落实（2027-01-02） | ✅ **L1 工程门槛全部关闭**（Sprint 1–4：G1–G4/D2/C4、B1–B5/D1、C1–C3）；**S5 长线 E1–E4 已闭环**（ADR-0022、`packages/ack-server` 抽取、`examples/ack-host-minimal` 最小独立 Host + IT Incident Pack、`ack-host-validation-report.md`）；**工程补强与 F3 已闭环**（H1 API/SDK 导出面门禁 6 包 276 导出、F3 Capability Schema 最小版与人类专属选择端点 140 路由、H2 前端 a11y/权限态 10 条 + 浏览器 axe-core 断言、H3 依赖漏洞清零 0 漏洞、F1 异构 Runtime 选型清单）；**#48/#49/#50 收口**（告警首次增量实测、故障恢复率 100% 1/1、`intranet-pilot-start-standard.md` + `pilot-execution-handbook.md`、preflight intranet profile 演练 7/7）；**独立安全复核已按当前基线重签**（Critical/High 0，含 F3/ACK Host 新增面）；全量 **104 文件 / 481 条 / 0 skipped**（lines 93.52%）；剩余 F2（需真实凭据与出网授权）、现场 S1–S6 / E1–E7（待内网责任人执行）、E2-B 条件触发项；仍不宣称 ACK 全面独立可复用（§12.1 兼容矩阵/接入成本部分满足）或异构互操作（§12.2）；见 `docs/development/v0.1-review-action-plan.md`、`intranet-pilot-start-standard.md`、`security-regression-report.md`、`ack-server-extraction-report.md`、`ack-host-validation-report.md`、`capability-schema.md`、`api-sdk-compatibility-policy.md`、`agent-runtime-selection.md` |
| M8 生产化 / M9 | M8 主体完成（Phase 4 交付就绪 + 规模基准 + Agent Eval 九套 + KPI 报告 + 运维闭环 + P1-5 真实生产 Compose 部署演练）；RF-018 IT Incident Pack 完成；RF-020 开源门禁完成；RF-001–RF-020 全部关闭；M9 完成（RF-018/019/020）；Phase 7 试点就绪（P7-0）；见 `docs/development/milestone-tracker.md` |

**远端仓库**：<https://github.com/wx4766/relayforge>（public）。CI（`.github/workflows/ci.yml`）在 GitHub Actions 真实运行，共 6 个 job：`quality`（格式/Lint/类型/架构/密钥/授权/OpenAPI/构建/全量测试+覆盖率+防跳过）、`migration`、`authorization`（集成 + 跨租户安全）、`e2e`（postgres + s3mock + API/Worker/demo agent + 无头 Chromium 跑 78 条联调断言）、`image`（生产镜像构建校验）、`audit`（依赖漏洞扫描）。tag `v*` 由 `.github/workflows/release.yml` 构建并签名发布镜像。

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

# 启动本地依赖（PostgreSQL 16 + S3 兼容对象存储 s3mock）
pnpm db:up

# 应用数据库迁移
pnpm --filter @relayforge/engineering-backend run prisma:migrate:deploy

# 初始化首个管理员与组织（M1 引导，密码策略：>=12 位且含字母和数字）
pnpm bootstrap:admin -- \
  --email admin@example.com --password 'RelayForge-Admin-2026' \
  --org-name 'RelayForge' --org-slug relayforge

# 启动后端（http://localhost:3000/api/v1/health）
# 注：dev / worker 会先用 tsc 编译再启动（Nest 依赖注入需要装饰器元数据，见 ADR-0001），修改源码后需重新执行
pnpm dev:backend

# 另开终端启动 Outbox Dispatcher / Delivery Worker（M3）
pnpm dev:worker

# 启动前端控制台（http://localhost:5173）
pnpm dev:frontend
```

后端在启动时强制要求 `AUTH_JWT_SECRET`（至少 32 个字符），缺失或过弱会立即失败退出。
认证、授权与协作接口见 `packages/ack-api/openapi/openapi.yaml`（M6：124 条操作，含 Agent Registry、会话、频道/公告、消息/线程、Delivery/Inbox/回执、工作项、执行/租约、协作会话、工作流与决策、Artifact/Evidence、DefectCase）；登录 `POST /api/v1/auth/login` 获取访问令牌与刷新令牌；参考 Agent 连接器见 `examples/connector-cli/`。

## 一键演示（Phase 2 · 最小控制台）

```bash
pnpm install
# 起 Postgres + s3mock → 迁移 → 构建 → backend（同源托管控制台）→ seed → worker + Demo Agent
pnpm demo:up
```

打开 <http://localhost:3000>，使用演示账号 `demo@relayforge.local` / `RelayForge-demo-2026` 登录。Ctrl+C 停止应用进程（数据容器保留，`pnpm demo:down` 停止）。

**演示剧本（约 3 分钟）**

1. 项目工作台查看示例 DefectCase、在线 Agent 与待决审批；
2. 新建疑似缺陷 → 推进到「收集证据」；
3. 在协作消息里发送证据请求（领域消息 `relayforge.engineering.defect.evidence.request`）→ Demo Agent 轮询收件箱后自动上传日志 Artifact 并回复 `evidence.submitted`（点「刷新消息」查看）；
4. 挂载 Agent 上传的 Artifact，或直接上传本地证据（浏览器预签名直传 S3 + SHA-256 校验）；
5. 推进到「调查中」→ 填写依据/根因并勾选证据 → 提交定性；
6. 在「人工审批」通过/拒绝待决 Decision（发起人不能自审：`SELF_APPROVAL_FORBIDDEN`）；审计时间线还原全过程。

| 工作台 | DefectCase 详情 | 人工审批中心 |
|---|---|---|
| ![工作台](docs/assets/console/workspace.png) | ![详情](docs/assets/console/defect-detail.png) | ![审批](docs/assets/console/approvals.png) |

- 脚本：`pnpm demo:up`（全栈 + seed）、`pnpm demo:seed`（仅种子，可重复执行）、`pnpm demo:agent`（单独启动 Demo Agent）、`pnpm demo:down`。
- 浏览器冒烟：`pnpm demo:smoke`（等价 `node scripts/console-smoke.mjs`；需先 `demo:up`，需要 Playwright/Chromium；走完黄金路径并断言 0 控制台错误，输出 19 张截图到 `.demo/screenshots/`，覆盖登录、总览、缺陷协作、审批、Agent/权限/审计/公告/健康治理页、亮色主题、命令面板与 390px 移动端）。
- 前后端联调：`pnpm console:integration`（等价 `node scripts/console-integration.mjs`；本地需先 `demo:up`，CI 由 `e2e` job 自动运行；15 步 / 78 条断言，真实 Chromium + REST 双通道覆盖全部页面、关键写路径、RBAC 与权限拒绝、补丁职责分离与合并授权同步，最后断言 0 未捕获异常、0 非预期 4xx/5xx）。
- 可信验证 Runner：`node scripts/trusted-runner.mjs keygen|sign|run` 生成 Ed25519 密钥、执行测试、产出 Schema 1.1 报告并签名/提交验证；生产 Compose 默认 `VERIFICATION_REQUIRE_ATTESTATION=true`。用法见 `docs/development/trusted-runner.md`。
- 规模基准（M8-03）：`pnpm bench:scale --agents 100`（等价 `node scripts/scale-benchmark.mjs`；需按 `docs/development/scale-benchmark.md` §3 准备独立基准库与 API/Worker）输出 Markdown + JSON 报告到 `.demo/benchmarks/`，覆盖并发心跳、消息发送与 fan-out 排空、Inbox 游标翻页、多会话分页、公告受众与权限开销，并执行 17 项正确性断言。
- Agent Eval（M8-04）：`TEST_DATABASE_URL=… npx vitest run tests/eval` 单独跑九套 pack（也可随 `pnpm test:ci` 全量执行）；覆盖协作、交接、证据、决策、可靠性、安全、多 Agent 隔离、投递与公告受众；详见 `tests/eval/README.md`。
- KPI 报告（P1-3）：`KPI_DATABASE_URL=… pnpm kpi:report -- --since 2026-12-01T00:00:00Z --until 2027-01-01T00:00:00Z [--project <uuid>] [--fail-on-violations]` 以只读 SQL 计算 11 项产品指标，输出 Markdown + JSON 到 `.demo/kpi/`；分母为 0 时给 `no_data` 不虚构数值；口径与基线见 `docs/development/kpi-metrics.md`。
- 运维闭环（P1-4）：死信排查与重放（`GET/POST /api/v1/projects/{projectId}/ops/dead-letters[/replay]`，人类 `PROJECT_ADMIN` + `ack.ops.manage`）、定时备份 + 异地归档（`deploy/backup/{backup-scheduled.sh,offsite-archive.sh,relayforge-backup.cron}`，校验 `OFFSITE_VERIFY=1` 失败即非 0）、Collector + Prometheus overlay（`docker compose -f docker-compose.prod.yml -f deploy/observability/docker-compose.observability.yml up -d`）；告警→诊断→处置步骤见 `docs/development/ops-runbook.md`。
- 前端架构：`src/styles/`（tokens / base / components / layout，亮暗双主题 + 响应式）、`src/components/ui/`（基础组件库）、`src/components/{AppShell,CommandPalette,ErrorBoundary,PageHeader,PatchPanel}.tsx`、`src/lib/{query,theme,toast,directory,router,api}.ts`；`useAsyncData` 提供可见性感知轮询与缓存，`usePrincipalDirectory` 将主体 ID 解析为可读名称。
- 远程 / NAS 部署要点：`pnpm build` 后运行 `node applications/relayforge-engineering/backend/dist/main.js`，设置 `DATABASE_URL`、`AUTH_JWT_SECRET`、`FRONTEND_DIST_DIR=applications/relayforge-engineering/frontend/dist`、`S3_ENDPOINT=http://<NAS-IP>:9000`（**必须是浏览器可达地址**，否则预签名上传/下载失败）；s3mock 重启即丢对象数据，仅用于演示，长期使用请换持久化 S3 兼容存储。详见 `docs/development/console-demo-plan.md`。
- 仅启动前端开发服务器：`pnpm dev:frontend`（Vite 5173，代理 `/api` 到 3000）。

## 质量门禁

```bash
pnpm check          # format + lint + typecheck + architecture + secrets + authz coverage + tests
pnpm build          # 构建全部包与前后端
pnpm check:authz    # 授权清单与控制器路由双向覆盖检查（139 条路由）
pnpm check:api-docs # OpenAPI 端点治理目录与契约元数据同步检查（139 个操作）
pnpm test:migration # 在干净 PostgreSQL 容器上验证迁移与幂等重跑
pnpm test:integration # 认证 / 组织 / 授权 / 协作（Agent Registry、会话、频道、消息）集成测试（需 TEST_DATABASE_URL）
pnpm test:contract  # OpenAPI 契约测试（M1–M7，需 TEST_DATABASE_URL）
pnpm test:security  # 跨租户越权测试基线（139 条路由清单，需 TEST_DATABASE_URL，CI 必需门禁）
pnpm test:coverage  # 全量覆盖率报告并校验阈值（需 TEST_DATABASE_URL）
pnpm test:ci        # 全量测试 + 覆盖率阈值 + 防跳过门禁（CI quality job 使用，禁止 skipped）
pnpm check:audit    # 依赖漏洞扫描
```

## 仓库结构

```text
docs/        产品、架构、ADR、规格、开发规范与路线图
packages/    ACK 通用内核包（core / api / sdk / adapters / engineering-sdk）
applications/relayforge-engineering/  RelayForge Engineering Pack（backend / frontend / domain / integrations）
deploy/      生产部署与可观测性（nginx / secrets / s3 / backup / observability）
tests/       unit / integration / contract / e2e / reliability / security / eval
scripts/     门禁脚本（架构检查、密钥扫描、迁移测试）+ 演示与冒烟 + s3-real-smoke / backup-restore-drill / trusted-runner / scale-benchmark
examples/    参考 Agent Connector CLI（含 upload / serve 演示 Agent）
```

可观测性：默认关闭；设置 `OTEL_ENABLED=true` 后 API/Worker 通过 OTLP/HTTP 推送 traces+metrics+logs（可选 `OTEL_METRICS_PROMETHEUS_PORT` 暴露 `/metrics`），采集与告警配置见 `deploy/observability/`（含生产 `docker-compose.observability.yml` overlay），详见 `docs/development/rf-014-opentelemetry.md`。生产部署见 `docs/development/production-deployment.md`，日常运维见 `docs/development/ops-runbook.md`。

## 文档索引

- 产品总体设计与路线图：`docs/vision/01-relayforge-product-overview-and-roadmap.md`
- ACK 内核架构：`docs/architecture/02-ack-kernel-architecture.md`
- Agent-Native 研发体系：`docs/development/03-agent-native-engineering.md`
- 技术架构：`docs/architecture/04-relayforge-technical-architecture.md`
- Domain Pack 扩展规范：`docs/architecture/05-ack-domain-pack-extension-spec.md`
- 实施计划与任务分解：`docs/roadmap/06-implementation-plan-and-engineering-backlog.md`
- 架构决策记录：`docs/decisions/README.md`
- 文档勘误记录：`docs/development/doc-errata.md`
- 文档索引：`docs/README.md`
- 里程碑推进表：`docs/development/milestone-tracker.md`
- 权限目录：`docs/development/permission-catalog.md`
- 端点治理目录：`docs/api/endpoint-catalog.md`
- 测试策略：`docs/development/testing-strategy.md`
- KPI 指标口径与报告：`docs/development/kpi-metrics.md`
- 运维手册（DLQ 重放 / 定时备份 / Collector / KPI 巡检）：`docs/development/ops-runbook.md`
- 迁移策略：`docs/development/migration-policy.md`
- M1 实施记录：`docs/development/m1-implementation-record.md`
- M1 评审记录：`docs/development/m1-review.md`
- M2 实施记录：`docs/development/m2-implementation-record.md`
- M2 评审记录：`docs/development/m2-review.md`
- M3 实施记录：`docs/development/m3-implementation-record.md`
- M3 评审记录：`docs/development/m3-review.md`
- M4 实施记录：`docs/development/m4-implementation-record.md`
- M4 评审记录：`docs/development/m4-review.md`
- M5 实施记录：`docs/development/m5-implementation-record.md`
- M5 评审记录：`docs/development/m5-review.md`
- M6 实施记录：`docs/development/m6-implementation-record.md`
- M6 评审记录：`docs/development/m6-review.md`
- Phase 2 控制台与演示计划：`docs/development/console-demo-plan.md`
- Dogfood 记录：`docs/development/dogfood-notes.md`
- 可观测性（RF-014）：`docs/development/rf-014-opentelemetry.md`
- Phase 4 生产就绪实施记录：`docs/development/phase4-production-readiness.md`
- 生产部署与运维手册：`docs/development/production-deployment.md`
- P1-5 生产 Compose 部署演练记录（TLS / dogfood / 备份恢复留证与两处部署缺陷修复）：`docs/development/p1-5-production-compose-drill.md`
- RF-018 IT Incident Pack 通用性验证记录（Manifest / 4 个领域消息 Schema / 5 条事故 Eval / 零核心改动）：`docs/development/rf-018-incident-pack.md`
- RF-019 ACK Runtime 抽取与 Q-08 迁移分目录记录：`docs/development/rf-019-ack-runtime-extraction.md`
- RF-020 开源 v0.1 发布门禁记录：`docs/development/rf-020-open-source-release-gate.md`（发布清单 `docs/releases/v0.1.0-manifest.json`）
- Phase 7 试点就绪与计划（OBS-02 收口、KPI `--baseline`、外部条件 E1–E7、成功/终止标准与报告模板）：`docs/development/phase7-pilot-plan.md`
- Phase 7 本地替代试点 Pilot-D（方案与执行报告）：`docs/development/pilot-test-plan.md`、`docs/development/pilot/pilot-report-local.md`
- v0.1 架构复审落实计划（事实校准、A–H 工作流、门槛与 NAS 部署演练任务书）：`docs/development/v0.1-review-action-plan.md`
- v0.1 基线复测报告（P0-01：全量门禁/测试/覆盖率/迁移/镜像构建）：`docs/development/audit-baseline-report.md`
- NAS 隔离生产 Compose 部署验证报告（D3：四探针/TLS/S3 over TLS/console-smoke/备份恢复/清理留存）：`docs/development/nas-deployment-smoke-report.md`
- v0.1 剩余任务总览与执行计划（整体复审、Sprint 排期、两条完成线、外部依赖）：`docs/development/v0.1-remaining-tasks-plan.md`
- 可观测性闭环与告警验证报告（G1/G2：支持矩阵、Collector logs 管线、零值预注册、promtool/真实管道实测）：`docs/development/observability-closure-report.md`
- 真实试点预检工具说明（D2：`preflight.mjs` E1–E7 判定、`standard` / `intranet` profile、字段边界、dry-run 与使用要求）：`docs/development/pilot-preflight.md`
- 内网试点启动标准（工程侧 IS-1–IS-7 与现场 S1–S6 / E1–E7 两层门槛、判定命令与签署页）：`docs/development/intranet-pilot-start-standard.md`
- 内网试点执行手册（T-72h→T-24h 部署与预检、P7-1 基线与 P7-2 日常/故障演练、P7-3 收尾、终止回滚与证据归档）：`docs/development/pilot-execution-handbook.md`
- 多 Worker/Fencing 与 Agent 崩溃恢复闭环报告（B1–B5）：`docs/development/reliability-closure-report.md`
- Agent 生命周期协议（P1-04/P0-03）：`docs/development/agent-lifecycle-protocol.md`
- 真实试点就绪清单与 E1–E7 责任矩阵（D1）：`docs/development/pilot-readiness-checklist.md`
- ACK 通用运行时抽取范围 ADR-0022 草案（E1）：`docs/decisions/ADR-0022-ack-server-extraction-scope.md`
- ACK 最小独立 Host 验证报告（E3/E4：`examples/ack-host-minimal`、IT Incident 闭环、§12.1 Gate 评估与对外口径）：`docs/development/ack-host-validation-report.md`
- Capability Schema 最小版规格（F3 / P1-03 / T-13：声明校验、确定性过滤、人类选择与审计）：`docs/development/capability-schema.md`
- API/SDK 公开导出面兼容策略与快照（H1）：`docs/development/api-sdk-compatibility-policy.md`、`docs/releases/api-surface-v0.1.json`
- 真实异构 Agent Runtime 选型与环境检查清单（F1 / P1-02）：`docs/development/agent-runtime-selection.md`
- v0.1 威胁模型与不变量清单（C1，T-01–T-17）：`docs/development/threat-model-v0.1.md`
- 安全回归与独立复核报告（C3，Critical/High 0 + 签署）：`docs/development/security-regression-report.md`
- RF-017 独立安全审查包（已签署，2026-12-31）：`docs/development/rf-017-review-pack.md`
- API 契约（OpenAPI 3.0.3）：`packages/ack-api/openapi/openapi.yaml`

## 参与贡献

请先阅读 `AGENTS.md`、`CONTRIBUTING.md`、`SECURITY.md` 与 `CODE_OF_CONDUCT.md`。

## 许可证

[Apache-2.0](./LICENSE)
