# 权限目录与变更记录

> 单一来源：`packages/ack-core/src/index.ts`（`PERMISSIONS`、`SYSTEM_ROLE_DEFINITIONS`、`HUMAN_ONLY_PERMISSIONS`）；数据库种子来自 `prisma/migrations/*/migration.sql`。本文件是面向评审与运维的只读说明，不一致时以代码与迁移为准。

## 当前基线（M2 后）

- **权限 25 项**，**系统角色 5 个**，**角色权限映射 46 条**。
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

> 注：`ack.channel.publish` 未列入 `HUMAN_ONLY_PERMISSIONS`；发布公告的权限仍受角色与频道类型校验。`ack.agent.manage` 另外在服务层按「共享活跃组织角色」判定，当前仅 `ORG_ADMIN` 实际通过（与 M1 Principal 管理一致）。

## 角色映射

| 角色 | 范围 | 权限 |
|---|---|---|
| `ORG_ADMIN` | ORGANIZATION | org.read/update/disable、principal.read/manage、membership.read/manage、project.create、audit.read、agent.read/manage |
| `ORG_MEMBER` | ORGANIZATION | org.read、membership.read |
| `PROJECT_ADMIN` | PROJECT | project.read/update/disable、team.read/manage、membership.read/manage、principal.read、acl.manage、agent.read/manage、conversation.read/manage、channel.read/manage/publish、message.read/send |
| `PROJECT_MEMBER` | PROJECT | project.read、team.read、membership.read、principal.read、agent.read、conversation.read/manage、channel.read、message.read/send |
| `PROJECT_VIEWER` | PROJECT | project.read、agent.read、conversation.read、channel.read、message.read |

## 人类专属权限（`HUMAN_ONLY_PERMISSIONS`）

`ack.org.create`、`ack.org.update`、`ack.org.disable`、`ack.principal.manage`、`ack.membership.manage`、`ack.acl.manage`、`ack.project.create`、`ack.project.disable`、`ack.agent.manage`、`ack.channel.manage`。Agent 调用命中时返回 403 `HUMAN_REQUIRED` 并审计。

## 变更记录

| 里程碑 | 变化 | 批准方式 |
|---|---|---|
| M1 | 建立 16 项权限 / 5 角色 / 25 条映射 | M1 交付合并（`696ae87`、`6a39816`） |
| M2 | 新增 9 项权限（`ack.agent.*`、`ack.conversation.*`、`ack.channel.*`、`ack.message.*`），映射增至 46 条；`ack.agent.manage`、`ack.channel.manage` 加入人类专属；新增 6 个拒绝码与 20 个审计动作 | M2 交付合并（`7f66333`、`8d7074e` → `main` `2dab08d`），详见 `docs/development/m2-implementation-record.md` |

## 变更流程（必须遵守）

依据 `AGENTS.md §9` 与 `03-agent-native-engineering.md §10`，权限目录、角色映射与人类专属边界属于**权限模型变更**：

1. Agent 不得自行新增/删除权限码、修改角色映射或放宽 `HUMAN_ONLY_PERMISSIONS`。
2. 需要变更时，先提交变更说明（新增权限的用途、影响角色、向后兼容性、审计与测试计划），等待人类明确批准后再实现。
3. 变更必须同步：`ack-core` 常量、幂等迁移种子、OpenAPI 端点元数据、授权清单、权限相关正负向测试、本文件、CHANGELOG。
4. 默认最小权限：优先复用现有权限码；不得把能力声明映射为权限。
