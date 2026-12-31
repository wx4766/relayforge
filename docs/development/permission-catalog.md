# 权限目录与变更记录

> 单一来源：`packages/ack-core/src/index.ts`（`PERMISSIONS`、`SYSTEM_ROLE_DEFINITIONS`、`HUMAN_ONLY_PERMISSIONS`）；数据库种子来自 `prisma/migrations/*/migration.sql`。本文件是面向评审与运维的只读说明，不一致时以代码与迁移为准。

## 当前基线（M7 + P1-4 已合入 `main`）

- **权限 51 项**（ACK 40 项 + RelayForge Engineering Pack 领域 11 项：Defect 4 + Patch/Verification/Merge 7），**系统角色 5 个**，**角色权限映射 104 条**（ACK 79 + 领域 25）。
- 授权执行点：`PolicyService`（默认拒绝、六步授权链）；每次拒绝写 `audit_events`（`authz.denied` + 稳定 `reason` 码）。
- Agent 能力声明（`capabilities`）**不是权限**，任何授权路径都不得读取它。

## 权限清单

| 权限 | 说明 | 人类专属 |
|---|---|---|
| `ack.org.create` | 创建组织 | 是 |
| `ack.org.read` | 读取组织 | 否 |
| `ack.org.update` | 更新组织 | 是 |
| `ack.org.disable` | 禁用组织 | 是 |
| `ack.principal.read` | 读取组织内 Principal | 否 |
| `ack.principal.manage` | 创建/轮换/禁用 Principal | 是 |
| `ack.membership.read` | 读取组织/项目成员关系 | 否 |
| `ack.membership.manage` | 管理组织/项目成员关系 | 是 |
| `ack.project.create` | 创建项目 | 是 |
| `ack.project.read` | 读取项目 | 否 |
| `ack.project.update` | 更新项目 | 否 |
| `ack.project.disable` | 禁用项目 | 是 |
| `ack.team.read` | 读取团队 | 否 |
| `ack.team.manage` | 管理团队与成员 | 否 |
| `ack.acl.manage` | 管理资源 ACL | 是 |
| `ack.audit.read` | 查询审计事件 | 否 |
| `ack.agent.read` | 读取 Agent 注册表 | 否 |
| `ack.agent.manage` | 暂停/恢复/撤销 Agent（注册表生命周期） | 是 |
| `ack.conversation.read` | 读取会话 | 否 |
| `ack.conversation.manage` | 创建/管理会话成员 | 否 |
| `ack.channel.read` | 读取频道 | 否 |
| `ack.channel.manage` | 创建/更新/禁用频道与管理成员 | 是 |
| `ack.channel.publish` | 发布公告与更正 | 否 |
| `ack.message.read` | 读取消息、线程与公告受众 | 否 |
| `ack.message.send` | 发送消息、回复与公告消息 | 否 |
| `ack.work_item.read` | 读取工作项、任务历史与执行记录 | 否 |
| `ack.work_item.manage` | 创建、更新、分配与流转工作项 | 否 |
| `ack.execution.read` | 读取执行尝试与租约 | 否 |
| `ack.execution.manage` | 启动执行、续租/完成/失败/取消租约 | 否 |
| `ack.session.read` | 读取自己参与的协作会话 | 否 |
| `ack.session.manage` | 创建、管理成员与关闭协作会话 | 否 |
| `ack.workflow.read` | 读取工作流定义与实例 | 否 |
| `ack.workflow.manage` | 创建实例、投递事件与取消工作流 | 否 |
| `ack.decision.read` | 读取决策请求 | 否 |
| `ack.decision.request` | 发起绑定资源与动作的决策请求 | 否 |
| `ack.decision.decide` | 批准或拒绝待决决策 | **是** |
| `ack.artifact.read` | 读取 Artifact 元数据、获取短期下载 URL（可被资源 ACL 收窄） | 否 |
| `ack.artifact.create` | 创建上传请求并 Finalize 自己的上传 | 否 |
| `ack.artifact.manage` | 软删除 Artifact 与管理保留策略 | 否 |
| `ack.ops.manage` | 查看并重放项目死信队列（Outbox 事件 / Delivery） | **是** |

### 领域权限（RelayForge Engineering Pack，M6 + M7）

| 权限 | 说明 | 人类专属 |
|---|---|---|
| `relayforge.engineering.defect.read` | 读取 DefectCase、证据集与定性信息 | 否 |
| `relayforge.engineering.defect.create` | 创建疑似缺陷案件（同事务创建关联 WorkItem） | 否 |
| `relayforge.engineering.defect.manage` | 更新案件、状态转换、挂载证据 | 否 |
| `relayforge.engineering.defect.classify` | 记录定性结论（须提供依据与证据引用） | 否 |
| `relayforge.engineering.patch.read` | 读取 PatchProposal 与补丁信息 | 否 |
| `relayforge.engineering.patch.manage` | 创建/替代 PatchProposal | 否 |
| `relayforge.engineering.verification.read` | 读取 VerificationRun 与报告摘要 | 否 |
| `relayforge.engineering.verification.manage` | 发起验证运行、记录验证结果 | 否 |
| `relayforge.engineering.merge.read` | 读取合并授权快照与状态 | 否 |
| `relayforge.engineering.merge.request` | 申请/同步合并授权（GitHub 门禁） | 否 |
| `relayforge.engineering.merge.approve` | 合并审批领域策略位（仅授 `PROJECT_ADMIN`；实际审批仍走人类专属 `ack.decision.decide`） | 否（受 `ack.decision.decide` 人类专属约束） |

领域权限定义在 `applications/relayforge-engineering/domain/src/{defect,patch}.ts`（不进入 `ack-core`，ACK 包保持零领域词）；由 `PolicyService.requireProject` 按数据库角色权限映射统一判定，默认拒绝并写 `authz.denied` 审计。

> 注：`ack.channel.publish` 未列入 `HUMAN_ONLY_PERMISSIONS`；发布公告的权限仍受角色与频道类型校验。`ack.agent.manage` 另外在服务层按「共享活跃组织角色」判定，当前仅 `ORG_ADMIN` 实际通过（与 M1 Principal 管理一致）。执行取消另有服务层约束：仅执行所属 Agent 或人类 `PROJECT_ADMIN` 可取消（防止成员级 Agent 取消他人执行）。Artifact Finalize 另有服务层约束：仅上传者（`sourcePrincipalId`）或人类 `PROJECT_ADMIN` 可执行（否则 403 `ARTIFACT_OWNER_REQUIRED`）。`ack.artifact.read` 是 ACL 可控权限，资源类型 `artifact`（`ACL_RESOURCE_TYPES` 已包含）。

## 角色映射

| 角色 | 范围 | 权限 |
|---|---|---|
| `ORG_ADMIN` | ORGANIZATION | org.read/update/disable、principal.read/manage、membership.read/manage、project.create、audit.read、agent.read/manage |
| `ORG_MEMBER` | ORGANIZATION | org.read、membership.read |
| `PROJECT_ADMIN` | PROJECT | project.read/update/disable、team.read/manage、membership.read/manage、principal.read、acl.manage、agent.read/manage、conversation.read/manage、channel.read/manage/publish、message.read/send、work_item.read/manage、execution.read/manage、session.read/manage、workflow.read/manage、decision.read/request/decide、artifact.read/create/manage、ops.manage、defect.read/create/manage/classify、patch.read/manage、verification.read/manage、merge.read/request/approve |
| `PROJECT_MEMBER` | PROJECT | project.read、team.read、membership.read、principal.read、agent.read、conversation.read/manage、channel.read、message.read/send、work_item.read/manage、execution.read/manage、session.read/manage、workflow.read/manage、decision.read/request、artifact.read/create、defect.read/create/manage/classify、patch.read/manage、verification.read/manage、merge.read/request |
| `PROJECT_VIEWER` | PROJECT | project.read、agent.read、conversation.read、channel.read、message.read、work_item.read、execution.read、session.read、workflow.read、decision.read、artifact.read、defect.read、patch.read、verification.read、merge.read |

## 人类专属权限（`HUMAN_ONLY_PERMISSIONS`）

`ack.org.create`、`ack.org.update`、`ack.org.disable`、`ack.principal.manage`、`ack.membership.manage`、`ack.acl.manage`、`ack.project.create`、`ack.project.disable`、`ack.agent.manage`、`ack.channel.manage`、`ack.decision.decide`、`ack.ops.manage`。Agent 调用命中时返回 403 `HUMAN_REQUIRED` 并审计。

## 变更记录

| 里程碑 | 变化 | 批准方式 |
|---|---|---|
| M1 | 建立 16 项权限 / 5 角色 / 25 条映射 | M1 交付合并（`696ae87`、`6a39816`） |
| M2 | 新增 9 项权限（`ack.agent.*`、`ack.conversation.*`、`ack.channel.*`、`ack.message.*`），映射增至 46 条；`ack.agent.manage`、`ack.channel.manage` 加入人类专属；新增 6 个拒绝码与 20 个审计动作 | M2 交付合并（`7f66333`、`8d7074e` → `main` `2dab08d`），详见 `docs/development/m2-implementation-record.md` |
| M4 | 新增 11 项权限（`ack.work_item.*`、`ack.execution.*`、`ack.session.*`、`ack.workflow.*`、`ack.decision.*`），映射增至 72 条；`ack.decision.decide` 加入人类专属；新增 5 个拒绝码与 24 个审计动作 | 已获批准并合入 `main`（`f835c8d`），详见 `docs/development/m4-implementation-record.md` |
| M5 | 新增 3 项权限（`ack.artifact.read/create/manage`），映射增至 78 条；均非人类专属；新增拒绝码 `ARTIFACT_OWNER_REQUIRED`、5 个审计动作；资源 ACL 新增类型 `artifact`（`ack.artifact.read` 可控） | 已获批准并合入 `main`（`788a2c2`，2026-12-27），详见 `docs/development/m5-implementation-record.md` |
| M6 | 新增 4 项领域权限（`relayforge.engineering.defect.read/create/manage/classify`），映射增至 87 条；均非人类专属；新增 5 个领域审计动作（ACL 不适用领域权限） | 已获批准并合入 `main`（2026-12-27，D-06，合并提交 `ff86fd6`），详见 `docs/development/m6-implementation-record.md` |
| M7 | 新增 7 项领域权限（`relayforge.engineering.{patch,verification,merge}.*`），映射增至 103 条（ACK 78 + 领域 25）；均非人类专属，`merge.approve` 仅授 `PROJECT_ADMIN` 且实际审批仍受人类专属 `ack.decision.decide` 约束；新增拒绝码 `PATCH_AUTHOR_APPROVAL_FORBIDDEN` 与领域审计动作 | 已获批准（D-07，2026-12-28 用户指示“按你推荐执行，高质量的完成这些任务”），随 PR #2 合入 `main`，详见 `docs/development/p25-m7-implementation-record.md` |
| P1-4 | 新增 1 项 ACK 权限 `ack.ops.manage`（DLQ 查看与重放），映射增至 104 条；加入 `HUMAN_ONLY_PERMISSIONS`，仅授 `PROJECT_ADMIN`；新增审计动作 `ops.dlq.replayed` | 已获批准（D-08：用户批准 P0/P1/P2 推进计划“按你推荐执行”，计划 P1-4 明确包含“DLQ 重放 + 权限/幂等/审计”），随 P1-4 PR 合入 `main`，详见 `docs/development/ops-runbook.md` §2 |

## 变更流程（必须遵守）

依据 `AGENTS.md §9` 与 `03-agent-native-engineering.md §10`，权限目录、角色映射与人类专属边界属于**权限模型变更**：

1. Agent 不得自行新增/删除权限码、修改角色映射或放宽 `HUMAN_ONLY_PERMISSIONS`。
2. 需要变更时，先提交变更说明（新增权限的用途、影响角色、向后兼容性、审计与测试计划），等待人类明确批准后再实现。
3. 变更必须同步：`ack-core` 常量、幂等迁移种子、OpenAPI 端点元数据、授权清单、权限相关正负向测试、本文件、CHANGELOG。
4. 默认最小权限：优先复用现有权限码；不得把能力声明映射为权限。
