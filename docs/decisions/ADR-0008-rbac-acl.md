# ADR-0008: 授权模型采用 RBAC + Resource ACL（默认拒绝）

- **状态：** Accepted
- **日期：** 2026-12-26
- **决策者：** RelayForge 架构组（M0 基线，M1-03 细化实现）
- **关联文档：** `docs/architecture/02-ack-kernel-architecture.md` §6、`docs/roadmap/06-implementation-plan-and-engineering-backlog.md` M1-03、M1-04

## 背景与问题

授权必须在服务端执行、默认拒绝、显式授权；Agent 能力声明不是权限；权限检查需可测试、可审计，且能防止跨项目/跨租户越权、IDOR 与撤权后继续访问。

## 备选方案

| 方案 | 优点 | 缺点 |
|---|---|---|
| RBAC（角色→权限）+ 资源级 ACL | 表达组织/项目/会话/资源四级边界；可版本化、可审计 | 需要统一策略执行点，避免各端点自定义判断 |
| 仅 RBAC | 简单 | 无法表达“某会话/某 Artifact 仅特定参与者可见” |
| 纯 ABAC/策略语言 | 灵活 | 第一阶段复杂度过高，难以验证（明确不做通用策略 DSL） |

## 决策

采用 **RBAC + Resource ACL**，授权链固定六步（任意一步失败即拒绝并记审计）：

1. Principal 身份有效（未禁用、凭证未撤销）。
2. Organization Membership 有效。
3. Project Membership 有效。
4. Conversation / Channel / Session 成员关系有效。
5. Artifact 或其他资源 ACL 允许。
6. 当前 Action 被策略允许（角色权限 + 资源 ACL 交集）。

补充规则：

- 默认拒绝；权限检查必须在服务端统一策略服务（`PolicyService`）执行，不得由控制器各自 `if` 判断。
- 跨项目默认隔离；所有项目级资源携带 `project_id`，请求中的 `project_id` 只作为查询条件，不得作为授权依据。
- 成员撤权后未来访问立即受限；角色权限与资源 ACL 均需正向与负向测试。
- PostgreSQL RLS 作为纵深防御，不替代应用层授权（ADR-0017）。
- `Domain Pack` 声明业务权限名（如 `relayforge.engineering.merge.execute`），最终授权由 ACK Policy 决定；需要 Decision 的动作必须绑定具体资源与动作（如 `requiresDecision: relayforge.engineering.merge-authorization`）。

## 理由

- 与 ACK 对象模型（Organization → Project → Conversation/Session → Resource）逐级对应，检查顺序可解释、可审计。
- 符合“默认拒绝、显式授权”与“服务端授权”原则。

## 代价与风险

- 权限判定为关键路径，需缓存与索引优化（M8-03 测权限检查开销）。
- 资源 ACL 的继承语义（如 Artifact 继承所属 WorkItem/会话权限）需明确文档与测试覆盖。

## 重新评估条件

- 出现无法用 RBAC+ACL 表达的跨组织联邦委托场景；
- 权限检查成为已测量瓶颈。

## 落地影响

- M1-03 交付：roles/permissions/resource_acl 数据模型、PolicyService、统一 Guard、撤权与负向测试。
- M1-04 交付：跨项目越权测试基线并纳入 CI 必需门禁。
- 越权拒绝必须产生审计事件（`audit_events`）。
