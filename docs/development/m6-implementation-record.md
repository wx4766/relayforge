# M6 DefectCase 实施记录（RelayForge Engineering Pack 首个领域薄切）

- **分支**：`feat/m6-defect-case`（基于 `main` `6490f9f`）
- **依据**：`docs/roadmap/06` §9（M6-01/02/03）、`docs/architecture/04` §11、`docs/architecture/05` §3/§5/§10/§15、ADR-0018 / ADR-0020
- **状态**：核心薄切完成；合并前第二轮专家自审（R6-07–R6-13）修复后获批准并合入 `main`（D-06，2026-12-27）
- **结论**：DefectCase 领域表与状态机、证据集（引用真实 Artifact）、领域消息 Schema 注册与校验、带依据/根因分析与证据引用的定性、人类+Worker+Agent SDK 的端到端黄金路径（`tests/e2e/`）全部落地；全量 40 文件 / 227 条测试通过，0 skipped。

## 1. 范围与验收对照

| 规划条目 | 验收点 | 落地 |
|---|---|---|
| M6-01 DefectCase | 疑似问题创建、基本属性、领域状态机、WorkItem 关联、Evidence Set；可表达“疑似”而非预设 Bug；转换有规则和审计；领域数据留在 Engineering Pack | `defect_cases` + `defect_case_evidence` 表（`defect_cases` 仅含 `project_id` 与领域字段，无 ACK 表引用它）；默认状态 `SUSPECTED`；7 态 M6 状态机（`SUSPECTED→EVIDENCE_COLLECTION→INVESTIGATING⇄NEED_MORE_EVIDENCE`，定性态 `CONFIRMED/NOT_A_DEFECT/DUPLICATE`）；创建时同事务创建 ACK WorkItem，`domainRef = { type: 'relayforge.engineering.defect-case', id }`；每次转换写 `relayforge.engineering.defect.status_changed` 审计 |
| M6-02 Evidence Collaboration | 证据请求、证据补充、多轮讨论、证据引用、质疑与澄清消息 Schema；消息与 Artifact 分离；每个证据可追溯来源；Agent 能请求补充证据 | 6 个领域消息 Schema 在启动时注册（suspected / evidence.request / evidence.submitted / challenge / clarification / verdict.proposed，版本 1.0，ADR-0020），经现有消息管道校验（无效 payload 400 + `message.schema.invalid` 审计，不落库）；Artifact 仍只以 `artifactRefs` 引用；证据集 `POST /evidence` 仅接受同项目、`AVAILABLE`、调用者经 ACL 可读的 Artifact，记录 `submittedByPrincipalId` 与提交时间 |
| M6-03 Defect Classification | 定性包含依据、根因分析记录和证据引用；证据不足可保持未定性；过程可审计 | `POST /classify`：仅 `INVESTIGATING` / `NEED_MORE_EVIDENCE` 可定性；`CONFIRMED` / `NOT_A_DEFECT` / `DUPLICATE` 强制 `rationale` + 至少一个**属于本案证据集**且当前仍 `AVAILABLE`、对定性人 ACL 可读的 `evidenceArtifactIds`；`NEED_MORE_EVIDENCE` 允许无证据（可保持未定性）；可选 `rootCauseAnalysis`（≤4000）；状态条件更新防并发（两个并发定性仅一个成功，其余 409）；审计 `relayforge.engineering.defect.classified` 记录 verdict/status/rationale/rootCauseAnalysis/evidence ids/fromStatus |
| 端到端（Q-01） | 至少一条真实纵向切片 | `tests/e2e/defect-case-flow.e2e.test.ts`：人工创建疑似缺陷 → 领域消息请求证据 → Worker（Outbox→Delivery→Inbox）→ Agent SDK 轮询/ack/process → Agent 预签名上传 Artifact → 证据提交消息（artifactRefs）→ 人工挂载证据、转 INVESTIGATING、定性 CONFIRMED → 审计链路可还原 |

## 2. 数据模型与迁移

迁移 `20261227060000_m6_defect_case_domain`（additive only，forward-fix 回滚；`prisma migrate diff` 生成后手工加种子）：

- 枚举 `DefectCaseStatus`（7 值）：`SUSPECTED`、`EVIDENCE_COLLECTION`、`INVESTIGATING`、`NEED_MORE_EVIDENCE`、`CONFIRMED`、`NOT_A_DEFECT`、`DUPLICATE`。
- `defect_cases`：`id`、`project_id`（FK → projects，CASCADE）、`title`、`description`、`severity`、`status`（默认 `SUSPECTED`）、`work_item_id`（唯一，逻辑引用 WorkItem）、`created_by_principal_id`、`classification_verdict`、`classification_rationale`、`root_cause_analysis`、`classification_evidence_artifact_ids`（JSONB）、`classified_by_principal_id`、`classified_at`、`created_at`、`updated_at`；索引 `(project_id, status, created_at)`、`(project_id, work_item_id)`。
- `defect_case_evidence`：`id`、`project_id`、`defect_case_id`、`artifact_id`、`note`、`submitted_by_principal_id`、`created_at`；唯一 `(defect_case_id, artifact_id)`；索引 `(project_id, defect_case_id)`、`(artifact_id)`。`defect_case_id` / `artifact_id` / `submitted_by_principal_id` 为逻辑引用（应用层校验完整性）。
- 幂等种子：4 项领域权限与 9 条角色映射（PROJECT_ADMIN 4、PROJECT_MEMBER 4、PROJECT_VIEWER 1）；累计 **43 权限 / 5 角色 / 87 角色权限映射**。
- `pnpm test:migration` 校验：38 张表、43/5/87 种子、`messages_immutable` 触发器、`message_artifacts_artifact_id_fkey`、7 条迁移记录与幂等重跑。
- 偏离记录：领域表暂与 ACK 表共用 `prisma/migrations` 目录（Q-08 / doc-errata #13），M9 抽取时拆分。

## 3. API 与权限（OpenAPI 124 操作 / 90 path / 96 Schema；授权清单 124 路由 / 120 受保护 / 109 跨租户）

| 方法与路径 | 领域权限 | 行为 | 审计 |
|---|---|---|---|
| `POST /projects/{projectId}/defect-cases` | `relayforge.engineering.defect.create` | 创建 `SUSPECTED` 案件，同事务创建关联 ACK WorkItem（`domainRef` 指向案件）；支持 `Idempotency-Key` | `work_item.created` + `relayforge.engineering.defect.created` |
| `GET /projects/{projectId}/defect-cases` | `...defect.read` | 列表（`status`/`severity` 过滤，项目作用域） | — |
| `GET /projects/{projectId}/defect-cases/{defectCaseId}` | `...defect.read` | 详情，含证据集与定性信息；`evidence[].artifact` 摘要按读者 `ack.artifact.read` 的 ACL 过滤（无读权为 `null`） | — |
| `PATCH /projects/{projectId}/defect-cases/{defectCaseId}` | `...defect.manage` | 更新 `title`/`description`/`severity`（空 PATCH 400）；`title`/`description` 同事务同步至关联 WorkItem | `relayforge.engineering.defect.case_updated`（含 `workItemId`/`workItemSynced`） |
| `POST /projects/{projectId}/defect-cases/{defectCaseId}/status` | `...defect.manage` | M6 非定性状态转换；非法转换 409；分类态不可经此进入 | `relayforge.engineering.defect.status_changed` |
| `POST /projects/{projectId}/defect-cases/{defectCaseId}/evidence` | `...defect.manage` | 挂载证据（去重；不可用/越权/跨项目 Artifact 400） | `relayforge.engineering.defect.evidence_added` |
| `POST /projects/{projectId}/defect-cases/{defectCaseId}/classify` | `...defect.classify` | 记录定性结论（依据 + 可选根因分析 + 证据引用约束；仅 `INVESTIGATING`/`NEED_MORE_EVIDENCE` 可定性；证据集内 Artifact 再次校验 `AVAILABLE` + ACL 可读） | `relayforge.engineering.defect.classified` |

- 领域权限定义在 `applications/relayforge-engineering/domain/src/defect.ts`（**不进入 `ack-core`**，ACK 包保持零领域词）；通过 `PolicyService.requireProject` 的数据库角色权限映射判定，复用 `authz.denied` 审计与默认拒绝语义。
- 领域消息 Schema：`MessageSchemaRegistry` 由 `DefectsModule` 启动时注册 6 个 `relayforge.engineering.defect.*@1.0`（幂等检查避免重复注册）；`schemaRegistered=true` 的领域消息按 Schema 校验，未知 Schema 仍遵循 `MESSAGE_UNKNOWN_SCHEMA_POLICY`。

## 4. 关键设计决策

| 决策 | 选择 | 理由 |
|---|---|---|
| 领域状态机边界 | M6 仅建模至定性（7 态）；`ROOT_CAUSE_ANALYSIS`/`PATCH_*`/`VERIFY*`/`HUMAN_APPROVAL`/`MERGED` 留给 M7 增量迁移 | 与 06 M6/M7 拆分一致；避免预先冻结未验证的 Patch 流程 |
| WorkItem 与 DefectCase 关系 | 创建案件时同事务创建 WorkItem，`workItem.domainRef` 指向案件；ACK 表不建领域 FK | 满足“可关联领域对象但不依赖领域表”；`domainRef` 为不透明 JSON |
| 领域表主键/引用 | `defect_cases` 通过 Prisma relation 关联 `projects`（级联）；其余引用为 UUID 列 + 服务层校验 | 降低对 ACK 模型的耦合；完整性由服务层与测试保证（见 m6-review） |
| 证据与 Artifact | 证据集独立于消息；`POST /evidence` 校验同项目 + AVAILABLE + `ack.artifact.read` ACL 可读；消息通过 `artifactRefs` 引用 Artifact，但“进入证据集”是显式人工/应用动作 | “消息与 Artifact 分离”、证据集合可审计、可防止 Agent 自动把任意引用当证据 |
| 定性权限主体 | `PROJECT_ADMIN`/`PROJECT_MEMBER`（含 Agent）拥有 `...defect.classify`，与 05 §10 示例一致；M7 的高风险合并审批仍由人类 Decision 承担 | M6 定性属普通协作动作；人类审批边界在 M7 正式合入 |
| 领域消息与案件存在性 | 消息 Schema 校验仅校验 payload 形状（纯函数，不查库） | 保持 `MessageSchemaRegistry` 纯校验语义；消息允许先于/独立于案件流转，案件 API 操作时才强制存在性（见 m6-review 已评估项） |
| 根因分析记录（06 M6-03） | 定性请求可选 `rootCauseAnalysis`（≤4000，非空白），写入 `defect_cases.root_cause_analysis` 并进入审计 metadata；`verdict.proposed` 消息 Schema 同步允许并校验 | 覆盖 06 M6-03 “根因分析记录”范围，根因非必填（部分确认缺陷根因待定） |
| 证据与 ACL 的再校验 | `classify` 重查证据 Artifact 仍 `AVAILABLE` 且对定性人 ACL 可读；详情证据时间线按读者 Artifact ACL 屏蔽摘要 | 防止“挂载后被删除/被拒权仍被引用”与跨资源元数据泄漏（R6-07/R6-08） |

## 5. 验收与验证记录

| 命令 | 结果 |
|---|---|
| `pnpm check`（无 DB） | PASS；18 文件通过 / 22 跳过；99 passed / 128 skipped |
| `TEST_DATABASE_URL=… pnpm test:ci` | PASS；**40 文件 / 227 条 / 0 skipped**；覆盖率 lines 92.62%、statements 91.33%、functions 97.06%、branches 81.44%（阈值：`domain/src/**` 94/94/98/90、`defects/**` 97/97/98/86） |
| `pnpm test:migration` | PASS；38 表、43/5/87 种子、触发器、Artifact FK、7 条迁移记录、幂等重跑 |
| `pnpm build` / `pnpm check:audit` | PASS / 无已知漏洞 |
| `pnpm check:authz` / `pnpm docs:api` / `pnpm check:api-docs` | PASS；124 路由（4 公开 / 120 受保护 / 109 跨租户）、124 操作目录同步 |

M6 新增测试：领域单元 8（`applications/relayforge-engineering/domain/src/defect.test.ts`）、集成 9（`tests/integration/defects.integration.test.ts`）、契约 1（`tests/contract/m6-api.contract.test.ts`）、E2E 1（`tests/e2e/defect-case-flow.e2e.test.ts`）；跨租户套件扩展 7 条路由与 `defect_cases` / `defect_case_evidence` 快照。

## 6. 未完成 / 后续

- D-03 最小控制台（项目工作台、DefectCase 详情与证据时间线、人工审批中心）：D-03 已裁决与 M6/M7 并行，本轮先交付领域 API 与 E2E，页面实现排在下一迭代（M6 后半）。
- M6-02 的多轮讨论进阶能力（证据请求的收件人定向、超时提醒）可按 04 §11 在 M7 前补齐；当前以领域消息 Schema + 证据集满足 06 M6 验收。
- 事件/工作流接入（DefectCase 状态变化驱动 ACK Workflow/Decision）留在 M7（人类合并审批闭环）。
- 前端控制台、可观测性（OBS-01/02）、其余写接口幂等等见推进表 §4.4。
