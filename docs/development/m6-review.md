# M6 评审记录（DefectCase 领域薄切）

- **评审对象**：分支 `feat/m6-defect-case`（M6-01 / M6-02 / M6-03）
- **评审依据**：`docs/roadmap/06` §9、`docs/architecture/04` §11、`docs/architecture/05` §3/§5/§10/§15、ADR-0018 / ADR-0020、`AGENTS.md`
- **结论**：自审发现并修复 2 项 P2 校验/边界问题与 4 项 P3 问题（含 1 项记录性偏离）；确认领域表无 ACK 反向依赖（门禁 R3/R7）；最终全量 40 文件 / 224 条通过，E2E 黄金路径通过。**领域权限扩展（4 权限/9 映射）待人类批准后合入 `main`。**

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

## 已评估但本次不修改（附理由）

| 事项 | 决定与理由 |
|---|---|
| 领域消息中的 `defectCaseId` 不校验案件是否真实存在 | `MessageSchemaRegistry` 保持纯函数校验（无 DB 依赖）；消息作为协作原语可先于/独立于案件流转。若后续要求强引用，应在消息写入管道加入领域钩子或改由专用领域端点发送——记为 M7 前的候选改进 |
| WorkItem 状态不随 DefectCase 状态自动同步 | 06 M6 验收只要求 WorkItem 关联；保持领域状态机与 ACK WorkItem 状态解耦，避免 ACK 了解领域状态语义。执行仍通过既有 Execution/Lease 能力在 WorkItem 上进行 |
| 定性为终态，暂不支持“重开/改判” | M6 只到定性；M7 将引入 Patch/Verification/HumanApproval 流程与 Decision；重开属于领域工作流扩展，待 M7 按 04 §11 设计 |
| 领域表未建立 `ARTIFACT` / `PRINCIPAL` / `WORK_ITEM` 外键 | 保持领域表对 ACK 表的最小耦合；完整性由服务层（同项目、AVAILABLE、ACL、同事务创建 WorkItem）与迁移测试保证。如后续需要 DB 级联，可在 M7 增量加约束 |
| 领域表与 ACK 表同迁移目录 | Q-08 / doc-errata #13 记录偏离，M9 拆分；当前用迁移名前缀 `m6_defect_case_domain` 与文件头标注归属 |
| `addEvidence` 在终态案件上仍可追加证据 | 证据集 append-only 对审计与追溯有价值；不改状态、不产生分类变化。如需“定性后冻结”，在 M7 流程中加门 |
| 控制台页面未随本轮交付 | D-03 裁决为与 M6/M7 并行，本轮先完成领域 API + E2E，控制台排下一迭代；推进表已记录 |
| E2E 中 Worker 由 service `runOnce` 驱动而非独立进程 | 进程级 Worker 已在测试加固中由 `worker-process.integration.test.ts` 覆盖；E2E 聚焦领域协作链路，避免重复慢测试 |

## 验证记录

```
pnpm check（无 DB）                                       PASS（99 passed / 125 skipped；18 files passed / 22 skipped）
TEST_DATABASE_URL=… pnpm test:ci                          PASS（40 files / 224 tests / 0 skipped；覆盖率 lines 92.55%、statements 91.19%、functions 97.05%、branches 80.98%）
pnpm test:migration                                       PASS（38 表、43/5/87 种子、Artifact FK、触发器、7 条迁移、幂等重跑）
pnpm check:authz / pnpm docs:api / pnpm check:api-docs    PASS（124 路由 / 124 操作）
pnpm build / pnpm check:audit                             PASS / 无已知漏洞
```

## 待人类批准

- **D-06**：新增 4 项领域权限 `relayforge.engineering.defect.read/create/manage/classify`、9 条角色映射（PROJECT_ADMIN 4 / PROJECT_MEMBER 4 / PROJECT_VIEWER 1）、5 个领域审计动作。按 `AGENTS.md` §9，权限模型变更需人类批准后才能把 `feat/m6-defect-case` 合入 `main`。
