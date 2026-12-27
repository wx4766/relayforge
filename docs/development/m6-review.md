# M6 评审记录（DefectCase 领域薄切）

- **评审对象**：分支 `feat/m6-defect-case`（M6-01 / M6-02 / M6-03）
- **评审依据**：`docs/roadmap/06` §9、`docs/architecture/04` §11、`docs/architecture/05` §3/§5/§10/§15、ADR-0018 / ADR-0020、`AGENTS.md`
- **结论**：首轮自审发现并修复 2 项 P2 校验/边界问题与 4 项 P3 问题（含 1 项记录性偏离）；合并前第二轮专家自审再修复 7 项 P1/P2/P3 问题（R6-07–R6-13，含证据完整性、Artifact ACL 泄漏、根因分析记录缺口、状态机收紧与审计命名对齐）；确认领域表无 ACK 反向依赖（门禁 R3/R7）；最终全量 **40 文件 / 227 条**通过（0 skipped），E2E 黄金路径通过。领域权限扩展（D-06）经老汪批准后随本分支合入 `main`。

## 发现与修复

| 编号 | 级别 | 问题 | 修复 | 回归验证 |
|---|---|---|---|---|
| R6-01 | P2 | DTO 使用 `@Length(1, …)` 时仅空白字符串（`'   '`）可通过校验，创建空白标题/理由的案件 | `title`/`description`/`rationale` 增加 `@Matches(/\S/)` | `defects.integration.test.ts` 覆盖 `{ title: '   ' }` → 400；应用 `pnpm check` 后全绿 |
| R6-02 | P2 | 证据挂载若仅校验 `status = AVAILABLE` 会允许不可读（ACL DENY）或跨项目 Artifact 进入证据集 | `addEvidence` 查询同项目 AVAILABLE 后，经 `PolicyService.filterAllowedResources(…, 'artifact', …, ack.artifact.read)` 再过滤；非法 ID 统一 400 `details.artifactIds` | 集成测试：pending / 跨项目 / 不存在 Artifact → 400；E2E 中由 Agent 上传的 Artifact 可正常挂载 |
| R6-03 | P3 | 空白 `rationale` / 空正文可由 `Length(1, 4000)` 通过 | 同 R6-01 增加 `@Matches(/\S/)` | 同上 |
| R6-04 | P3 | 并发定性可能双向覆盖（先读后写） | `classify` 使用条件 `updateMany({ where: { id, status: 读取时状态 } })`，失败 409 并回滚事务 | 集成测试：两个并发 `NEED_MORE_EVIDENCE` 定性 → `[200, 409]` 且审计仅 1 条 |
| R6-05 | P3 | 创建案件时关联 WorkItem 使用 `domainRef` 但没有在 WorkItem 审计里留痕，后续难以从 WorkItem 侧追溯领域关联 | `work_item.created` 审计 metadata 写入 `domainRef`；测试断言 WorkItem 行 `domainRef = { type, id }` | `defects.integration.test.ts` |
| R6-06 | P3 | M6 领域表与 ACK 表共用 `prisma/migrations` 目录，与 05 §3.4/AGENTS 的分目录管理不一致 | 记录为已知偏离 Q-08 / doc-errata #13，M9 抽取时按命名空间拆分；迁移名与头部显式标注 domain | `pnpm test:migration` 通过（7 条迁移、38 表） |

## 已验证并加固的点

- **边界与权限**：领域权限定义在 `domain` 包（ACK 包零领域词，R3 通过；后端 ACK 模块未 import 领域包，R7 通过）；viewer 只读（create/transition/patch/evidence/classify 均 403）；outsider 无项目成员 403；跨租户 7 条新路由逐条 401/403-404 + 审计 + 状态零变更快照（新增 `defect_cases` / `defect_case_evidence`）。
- **状态机**：非法跳转 409（`SUSPECTED → INVESTIGATING`、`* → CONFIRMED` 经 `/status`）；`NEED_MORE_EVIDENCE → EVIDENCE_COLLECTION → INVESTIGATING` 回流可用；终态不可转换；5 次转换审计计数正确。
- **证据与定性**：证据去重、重复挂载不重复审计；定性强制依据 + 证据集内引用；`NEED_MORE_EVIDENCE` 允许无证据；终态不可再次定性；审计记录 verdict/status/rationale/evidence ids。
- **消息 Schema**：6 个领域 Schema 在 `/message-schemas` 可见；有效领域消息 `schemaRegistered=true`；非法 payload 400 且不写消息、写 `message.schema.invalid` 审计；`evidence.submitted` 可携带 `artifactRefs`；未知字段被 Schema 校验拒绝。
- **端到端**：真实 HTTP + 真实 Worker 调度 + Connector SDK（认证→轮询/ack/process→预签名上传→发送领域消息）+ 人工挂载/定性 + 审计还原，1 条 E2E 通过（约 0.6s 测试时间 + 应用启动）。
- **幂等**：创建案件支持 `Idempotency-Key`（重放返回同一案件，仅 1 个 WorkItem；同 key 不同请求体 409）。

## 合并前第二轮专家自审（2026-12-27，R6-07–R6-13）

以“行业顶级专家”视角对 M6 薄切做合并前审查，重点看证据完整性、跨资源 ACL、范围验收条款与状态机语义。

| 编号 | 级别 | 问题 | 修复 | 回归验证 |
|---|---|---|---|---|
| R6-07 | P1 | **定性时不重新校验引用证据**：案件挂载证据后，Artifact 若被软删除（`DELETED`）或定性人 ACL 被 `DENY`，`classify` 仍仅凭 `defect_case_evidence` 关联通过，导致结论引用不可用/不可读证据 | `classify` 在证据集成员校验后重查 Artifact（同项目 + `AVAILABLE`）并按 `ack.artifact.read` 执行 `filterAllowedResources`；失效 ID 返回 400 `details.artifactIds` | `defects.integration.test.ts` 新用例：软删 → 400、ACL DENY → 400、可读可用对照 → 200 |
| R6-08 | P1（安全） | **证据时间线泄漏 Artifact 元数据**：`detail()` 未按读者执行 Artifact ACL，被 DENY `ack.artifact.read` 的读者仍可经 DefectCase 详情看到 Artifact 名称/MIME/大小/摘要；且 Artifact 查询未限定 `projectId` | `detail(defectCase, actor)` 以读者身份过滤 Artifact（无读权时 `evidence[].artifact = null`，`artifactId`/`note` 仍保留）；Artifact 查询增加 `projectId` 约束 | 新用例：viewer DENY → `artifact: null`；member 显式 ALLOW → 返回摘要；OpenAPI `artifact` 本已 nullable |
| R6-09 | P2（范围缺口） | 06 §9 M6-03 明确要求“**根因分析记录**”，实现仅有 `rationale` | 新增可选 `rootCauseAnalysis`（≤4000，非空白）：迁移列 `defect_cases.root_cause_analysis`（未合并迁移直接修订）、DTO/视图/审计 metadata、`verdict.proposed` 消息 Schema 允许并校验该字段 | 集成：CONFIRMED 携带根因写入并回读、审计 metadata 含根因；空白根因 400；契约与 E2E 覆盖；领域单测覆盖 Schema |
| R6-10 | P2（领域规则不一致） | `verdict.proposed` 消息 Schema 对 `CONFIRMED`/`NOT_A_DEFECT`/`DUPLICATE` 未要求 `evidenceArtifactIds`，与 `classify` API 的“确定性结论必须引用证据”规则不一致 | `validateVerdictProposed` 对确定性 verdict 强制 `evidenceArtifactIds` 非空；`NEED_MORE_EVIDENCE` 仍可无证据 | 领域单测：CONFIRMED 缺证据 → `payload.evidenceArtifactIds is required`；DUPLICATE 空数组 → `must contain at least one UUID`；NOT_A_DEFECT 带证据合法 |
| R6-11 | P2（状态机语义） | `EVIDENCE_COLLECTION` 可直接定性，使 `INVESTIGATING` 成为可绕过的形式状态 | `DEFECT_CLASSIFIABLE_STATUSES` 收紧为 `INVESTIGATING` / `NEED_MORE_EVIDENCE`：先进入调查再定性 | 集成：EVIDENCE_COLLECTION 定性 → 409；契约测试流程先转 `INVESTIGATING`；领域单测断言 |
| R6-12 | P3（数据一致性） | DefectCase `PATCH` 后关联 ACK WorkItem 的 `title`/`description` 不更新，两个视图漂移 | `update` 在同一事务同步关联 WorkItem 的描述字段；审计 metadata 记录 `workItemId` 与 `workItemSynced` | 新用例：PATCH 后 WorkItem 行字段同步、审计 `workItemSynced: true` |
| R6-13 | P3（命名/契约） | 创建审计动作 `relayforge.engineering.defect.case_created` 与 05 §4.1 Manifest 示例 `relayforge.engineering.defect.created` 不一致；OpenAPI `classification.verdict` 为宽泛 `string` | 审计动作值对齐为 `relayforge.engineering.defect.created`（常量名不变；端点目录与文档同步）；`classification.verdict` 收紧为 4 值枚举，新增 `rootCauseAnalysis`（nullable，required） | `pnpm docs:api`、`check:api-docs`、契约测试通过；E2E 审计断言用常量保持通过 |

## 已评估但本次不修改（附理由）

| 事项 | 决定与理由 |
|---|---|
| 领域消息中的 `defectCaseId` 不校验案件是否真实存在 | `MessageSchemaRegistry` 保持纯函数校验（无 DB 依赖）；消息作为协作原语可先于/独立于案件流转。若后续要求强引用，应在消息写入管道加入领域钩子或改由专用领域端点发送——记为 M7 前的候选改进 |
| WorkItem 状态不随 DefectCase 状态自动同步 | 06 M6 验收只要求 WorkItem 关联；保持领域状态机与 ACK WorkItem 状态解耦，避免 ACK 了解领域状态语义。执行仍通过既有 Execution/Lease 能力在 WorkItem 上进行 |
| 定性为终态，暂不支持“重开/改判” | M6 只到定性；M7 将引入 Patch/Verification/HumanApproval 流程与 Decision；重开属于领域工作流扩展，待 M7 按 04 §11 设计 |
| 领域表未建立 `ARTIFACT` / `PRINCIPAL` / `WORK_ITEM` 外键 | 保持领域表对 ACK 表的最小耦合；完整性由服务层（同项目、AVAILABLE、ACL、同事务创建 WorkItem）与迁移测试保证。如后续需要 DB 级联，可在 M7 增量加约束 |
| 领域表与 ACK 表同迁移目录 | Q-08 / doc-errata #13 记录偏离，M9 拆分；当前用迁移名前缀 `m6_defect_case_domain` 与文件头标注归属 |
| `addEvidence` 在终态案件上仍可追加证据 | 证据集 append-only 对审计与追溯有价值；不改状态、不产生分类变化。如需“定性后冻结”，在 M7 流程中加门 |
| `UPDATE` 在终态案件上仍可修改标题/描述/严重度 | 定性后的描述性修正（如修订标题、调整严重度）属正常运营动作，且每次写 `case_updated` 审计；状态与分类不可改 |
| `addEvidence` 的 Artifact 校验在事务外（TOCTOU 窗口） | 极短窗口内刚被删除/拒权的 Artifact 可能进入证据集；但 `classify` 已再次校验（R6-07），无法据此形成结论 |
| `classify` 的 Artifact 重校验仍在条件更新事务外 | 与 R6-07 同样的极短窗口；写入前的最终状态由条件更新与证据重查共同约束，保持实现简单 |
| 控制台页面未随本轮交付 | D-03 裁决为与 M6/M7 并行，本轮先完成领域 API + E2E，控制台排下一迭代；推进表已记录 |
| E2E 中 Worker 由 service `runOnce` 驱动而非独立进程 | 进程级 Worker 已在测试加固中由 `worker-process.integration.test.ts` 覆盖；E2E 聚焦领域协作链路，避免重复慢测试 |

## 验证记录

```
pnpm check（无 DB）                                       PASS（99 passed / 128 skipped；18 files passed / 22 skipped）
TEST_DATABASE_URL=… pnpm test:ci                          PASS（40 files / 227 tests / 0 skipped；覆盖率 lines 92.62%、statements 91.33%、functions 97.06%、branches 81.44%）
pnpm test:migration                                       PASS（38 表、43/5/87 种子、Artifact FK、触发器、7 条迁移、幂等重跑）
pnpm check:authz / pnpm docs:api / pnpm check:api-docs    PASS（124 路由 / 124 操作）
pnpm build / pnpm check:audit                             PASS / 无已知漏洞
```

## 审批与合并

- **D-06**（4 项领域权限 `relayforge.engineering.defect.read/create/manage/classify`、9 条角色映射、5 个领域审计动作）：老汪于 2026-12-27 指示“再审视修改一轮后合入”，视为批准 D-06；经 R6-07–R6-13 修复并全量验证后，`feat/m6-defect-case` 以 `--no-ff` 合入 `main`（合并提交 `ff86fd6`）。
