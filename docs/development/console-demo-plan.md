# Phase 2 · 最小控制台与可演示闭环（D-03）实施计划

- **日期**：2026-12-27
- **状态**：已完成（P0 全部 + P1-02 + P1-01 云端仓库与 CI 首次真实运行）
- **依据**：D-03 裁决（与 M6/M7 并行交付 3 页面最小控制台）、`docs/roadmap/06` §9（M7 前产品可见性）、复盘结论（技术风险已降、产品可见性风险最高）
- **基线**：`main` `473d246`（M6 已合入；124 API 操作；40 文件 / 227 条测试；前端仅 380 行脚手架）

## 1. 目标与非目标

**目标（本计划完成即验证）**：一个外人在浏览器里 5 分钟走通
`登录 → 项目工作台 → 新建疑似缺陷 → 与 Agent 协作请求/提交证据（真实 Worker + 真实 Agent 进程 + 真实对象存储）→ 挂载证据 → 定性（含根因）→ 审批中心处理待决 Decision`，且全程有审计与证据时间线可看。

**非目标（本轮不做）**：
- 不新增领域/内核 API 能力；仅做控制台必需的**只增不改**后端补充（审计按资源过滤、静态托管前端产物）。
- 不引入重型前端框架/组件库/状态管理；React 19 + Vite 7 + 手写 hash 路由与轻量 fetch 客户端。
- 不做 Git OAuth / 自动合并（M7 仍按“Patch Artifact + 人类审批”人工闭环）。
- 不做完整 Docker 镜像交付；本机一键 demo 用宿主 Node + Compose 依赖，NAS 部署给出手册化步骤。

## 2. WBS

| 编号 | 交付物 | 验收标准 | 状态 |
|---|---|---|---|
| P0-01 | 本计划文档 + 推进表登记 | `console-demo-plan.md` 入库，`milestone-tracker.md` 新增 Phase 2 章节 | ✅ |
| P0-02 | 后端补充：审计按 `resourceType`/`resourceId` 过滤 | 旧参数行为不变；新参数过滤生效；OpenAPI 更新；集成测试；`check:api-docs` 通过 | ✅ |
| P0-03 | 后端补充：托管前端产物（`FRONTEND_DIST_DIR`） | 设置后 `GET /` 返回 `index.html`，静态资源可访问；未设置时行为不变 | ✅ |
| P0-04 | 前端基础：会话/刷新/API 客户端/路由/布局 | token 过期自动单飞刷新；401 清理并回登录；hash 路由可直达；单元测试通过 | ✅ |
| P0-05 | 页面 1：登录 + 项目工作台 | 登录、组织/项目加载；统计卡；状态筛选；新建疑似缺陷；跳转详情 | ✅ |
| P0-06 | 页面 2：DefectCase 详情与证据/审计时间线 | 状态推进；上传/挂载/下载证据；协作消息（请求证据 + 消息列表）；定性表单（verdict/rationale/rootCause/证据勾选）；证据与审计双时间线 | ✅ |
| P0-07 | 页面 3：人工审批中心 | 待决/all 筛选；详情；Approve/Reject 带附注；新建审批请求；人类专属提示 | ✅ |
| P0-08 | 演示脚本：`demo:seed`、`demo:up`、`demo:agent`、CLI `upload/serve` | `pnpm demo:up` 一条命令起 PostgreSQL + s3mock + backend + worker + demo agent 并 seed；浏览器按演示剧本走通 | ✅ |
| P0-09 | 浏览器实测与截图证据 | Playwright 驱动 Chromium 走通黄金路径并截图（工作台/详情/审批）；无控制台错误 | ✅ |
| P0-10 | 文档与门禁 | README 快速开始、CHANGELOG、推进表、测试策略；`pnpm check`/`test:ci`/`build` 全过 | ✅ |
| P1-01 | 云端仓库与 CI 首次真实运行（Q-07） | 建远程仓库 push → Actions 跑通全部 4 个 job（`test:ci`、迁移、授权/跨租户、依赖审计） | ✅ 仓库 `https://github.com/wx4766/relayforge`（private）；首跑暴露 2 个 CI 专属问题并在 PR #1 修复；PR CI run `52231496769` 4/4 通过 |
| P1-02 | Dogfood 记录模板 | `docs/development/dogfood-notes.md` 模板 + 首轮自用记录（≥5 条真实摩擦点） | ✅ |

## 3. 控制台设计

### 3.1 路由（hash，免服务端 fallback）

| 路由 | 页面 | 主要数据 |
|---|---|---|
| `#/login` | 登录 | `POST /auth/login`、`POST /auth/refresh` |
| `#/` | 项目工作台 | `GET /organizations` → `/projects` → `/defect-cases`、`/agents`、`/decisions?status=PENDING`；`POST /defect-cases` |
| `#/defects/:id` | DefectCase 详情 | `GET /defect-cases/:id`；`PATCH`；`POST /status`；`POST /evidence`；`POST /classify`；`GET/POST /artifacts` + 预签名 PUT + `/finalize` + `/download-url`；`GET /conversations` + `/messages` + `POST /messages`；`GET /organizations/:orgId/audit-events?projectId&resourceId` |
| `#/approvals`、`#/approvals/:id` | 人工审批中心 | `GET /decisions`、`GET /decisions/:id`、`POST /approve`、`POST /reject`、`POST /decisions` |

会话存 `sessionStorage`；API 客户端在 401 时单飞 `POST /auth/refresh` 重试一次，失败清会话回登录。

### 3.2 交互要点

- **服务端规则只展示不复制**：可定性状态、可转换状态、领域消息名、保留窗口提示直接镜像领域常量（`transitions.ts`），但服务端仍是唯一裁决者；UI 收到 400/403/409 原样展示错误信封。
- **上传证据**：浏览器 `crypto.subtle.digest('SHA-256')` 计算摘要 → `POST /artifacts` 取票据 → `PUT` 字节（仅票据头，不带 Bearer）→ `POST /finalize` → `POST /evidence`。
- **证据下载**：`POST /download-url` 取短期 URL 后 `window.open`。
- **协作**：详情页展示该项目的 GROUP 会话，显示最近消息（领域 Schema/摘要/`artifactRefs`），可发送 `relayforge.engineering.defect.evidence.request`（勾选所需证据 + 原因）。
- **审批中心**：默认待决；详情展示 `payload`；通过/拒绝需附注（可选）；明确标注“仅人类可审批（`ack.decision.decide`）”；提供“发起审批”简易表单（`merge-authorization` 示例）。

## 4. 演示脚本设计

| 脚本 | 作用 |
|---|---|
| `scripts/demo-seed.mjs` | 通过 HTTP API 引导：确保 admin（调 `bootstrap`，幂等）→ 项目 `demo-checkout` → Agent 主体+凭证 → 项目成员 → GROUP 会话 → 示例 Artifact（预签名上传→finalize→挂证据）→ 示例 DefectCase（EVIDENCE_COLLECTION，含证据）→ 示例 PENDING Decision → 生成会话消息；凭据写 `.demo/credentials.json`（已 gitignore） |
| `examples/connector-cli/relayforge-agent.mjs` | 新增 `upload <projectId> <file> [artifactType] [workItemId]` 与 `serve`（轮询 Inbox；收到 `evidence.request` 自动上传日志 Artifact 并回复 `evidence.submitted` + `artifactRefs`；定时心跳；SIGTERM 退出） |
| `scripts/demo-agent.mjs` | 读取 `.demo/credentials.json` 后启动 CLI `serve`（供 `pnpm demo:agent` 使用） |
| `scripts/demo-up.mjs` | 一条命令：`docker compose up -d postgres s3mock` → 等 PG → 迁移 → `build` → 起 backend（含静态前端）→ 等 `/health` → `demo-seed` → 起 worker + demo agent → 打印地址与演示账号；SIGINT 清理子进程（保留容器） |
| npm scripts | `demo:up`、`demo:seed`、`demo:agent`、`demo:down` |

演示账号：`demo@relayforge.local` / `RelayForge-demo-2026`（仅本地演示；`.env`/`.demo` 不入库）。

## 5. 验收剧本（演示路径）

1. `pnpm demo:up`，打开 `http://localhost:3000`，用演示账号登录。
2. 工作台看到项目 `Demo · Checkout`、示例缺陷与待决审批计数。
3. 新建疑似缺陷 `Checkout fails after upgrade`（HIGH）→ 进入详情，推进到 `EVIDENCE_COLLECTION`。
4. 在“请求证据”中勾选 `application_log` 发送领域消息；Demo Agent 轮询到消息后自动上传 Artifact 并回复 `evidence.submitted`；消息流出现两条领域消息（可刷新）。
5. 把 Agent 上传的 Artifact 挂到证据集，推进到 `INVESTIGATING`，定性 `CONFIRMED` + 根因 + 勾选证据。
6. 审计/证据时间线可还原全过程；详情页上传/下载证据可用。
7. 审批中心通过/拒绝示例 Decision，状态与附注持久化。

## 6. 门禁与测试

- 后端新增：审计过滤集成用例（`authorization.integration.test.ts`）、静态托管单元/集成可省略（main.ts 不在测试覆盖内，用真实 smoke 验证）；OpenAPI 契约同步。
- 前端纯函数（路由解析、状态转换映射、字节/时间格式化、SHA-256 十六进制）Vitest 单测。
- 全量：`pnpm check`、`pnpm test:ci`、`pnpm test:migration`、`pnpm build`、`pnpm check:audit`。
- UI：Playwright + Chromium 走通验收剧本并截图（不纳入 CI 必跑，脚本放 `scripts/console-smoke.mjs`，需先 `pnpm demo:up`）。

## 7. 部署说明

- **本地/沙箱**：`pnpm demo:up`（默认 `http://localhost:3000`；S3 预签名地址 `http://localhost:9000`，仅本机浏览器可用）。
- **飞牛 NAS / 远程**：`pnpm build` 后以 `node applications/relayforge-engineering/backend/dist/main.js` 运行，设置 `DATABASE_URL`、`AUTH_JWT_SECRET`、`FRONTEND_DIST_DIR`、`S3_ENDPOINT=http://<NAS-IP>:9000`（**必须是浏览器可达地址**，否则预签名上传/下载失败）、`S3_AUTO_CREATE_BUCKET=true`；前面挂反向代理/DDNS（476609.xyz）。对象存储建议后续换持久化 S3 兼容服务（s3mock 重启即丢数据，仅演示）。

## 8. 风险与取舍

| 风险 | 处置 |
|---|---|
| 浏览器直传 S3 需 CORS | 已实测 s3mock 支持 CORS 预检（PUT + content-type）；生产需为桶配置 CORS |
| 预签名 URL 主机名绑定 | 文档明确 `S3_ENDPOINT` 必须浏览器可达；本机 demo 用 localhost |
| s3mock 非持久 | 仅演示；`.demo` 与数据库可重建；生产换持久 S3 |
| 前端无自动化组件测试 | 纯逻辑走 Vitest；页面用 Playwright 实测截图，CI 仍以 API/契约/安全测试为主 |
| 沙箱无 GitHub 凭据 | 已解决：用户提供临时 PAT，`gh auth login --with-token` 写入沙箱 `~/.config/gh/hosts.yml`（未入仓库）；建仓后建议轮换为 fine-grained PAT |

## 9. 验收结果（2026-12-27）

| 项 | 结果 |
|---|---|
| 前端控制台 | 3 页面 + 登录；`apps/.../frontend/src` 约 2,100 行（lib 7 文件 + 3 页面 + 组件 + 样式）；`hash` 路由、自动刷新令牌、401 回登录 |
| 前端单测 | 4 文件 / 11 条（`format` / `transitions` / `router` / `sha256`）；随 `pnpm test` 运行 |
| 后端补充 | 审计接口支持 `resourceType`/`resourceId` 过滤（OpenAPI 更新，124 操作不变）；`FRONTEND_DIST_DIR` 单源托管控制台产物；集成断言覆盖资源过滤 |
| 一键演示 | `pnpm demo:up`：Compose（Postgres + s3mock）→ 迁移 → 构建 → backend（含静态控制台）→ seed → worker → demo agent；全新数据卷实跑通过 |
| 浏览器黄金路径 | `pnpm demo:smoke`（`scripts/console-smoke.mjs`）：真实 Chromium 走通 登录→工作台→新建缺陷→请求证据→Agent 自动上传并回复→挂载 Agent Artifact→浏览器直传证据（预签名 PUT + finalize）→调查中→定性（根因 + 证据）→审批通过由 Agent 发起的合并授权→自发审批显示职责分离提示→工作台确认状态；**0 控制台错误**，12 张截图（`.demo/screenshots/`，关键 3 张入 `docs/assets/console/`） |
| 自用记录 | `docs/development/dogfood-notes.md`：首轮 9 条真实摩擦点（自审批职责分离、空组织引导、实时刷新、description 清空、领域消息入口等），作为 M7 输入 |
| 全量门禁 | `pnpm test:ci`：**44 文件 / 238 条 / 0 skipped**；覆盖率 lines 92.62%、statements 91.33%、functions 97.06%、branches 81.52%；`pnpm check`（无 DB）110 passed / 128 skipped；`pnpm test:migration`、`pnpm build`、`pnpm check:audit`、`check:authz`、`check:api-docs` 均通过 |
| 发现的真实问题 | 审批中心最初允许管理员对自己发起的请求点击“通过”→ 服务端按 `SELF_APPROVAL_FORBIDDEN` 返回 403（冒烟首跑暴露）。修复：① 种子改为由 Agent 发起审批请求；② 控制台识别“发起人 == 当前用户”时禁用按钮并展示职责分离提示（回归写入 `console-smoke.mjs`） |
| P1-01 云端 CI | **已完成**：2026-12-28 创建私有仓库 `wx4766/relayforge` 并推送 `main`；首次运行（run `52229065773`）暴露两处 CI 专属问题并修复（PR #1：Authorization job 补 `prisma:generate` 与 `build:libs`；并发迁移/定性断言改为时序无关不变量；worker 测试 `afterAll` 容错）；PR #1 CI run `52231496769` 4 个 job 全绿（Quality gates / Migration / Authorization & cross-tenant / Audit） |

## 10. 后续（本计划完成后）

- 用演示环境做第一轮 dogfood（记录摩擦点），据此裁剪 M7（Patch Artifact / Verification / 合并审批）。
- NAS 上常驻演示实例，手机可访问；视需要把 s3mock 换成持久对象存储。
- M7 设计评审时优先补：控制台里的 Patch 与审批联动、最小 OBS（requestId 日志 + 基础指标）。
