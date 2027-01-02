# Capability Schema 最小版（F3 / P1-03 / T-13）

> 日期：2027-01-02｜基线：`main@77b102a`｜端点：`POST /api/v1/projects/:projectId/agents/select`（HTTP 路由 139 → 140）

## 1. 目标与不变量

在 v0.1 中 Agent 注册已支持 `capabilities: [{ key, description?, version? }]`（`agent_registrations.capabilities` JSON 列）。F3 在不新增数据库表/迁移的前提下扩展为**可校验的声明 Schema**，并提供确定性、可审计的人工选择流程。

**四条硬不变量（对应威胁模型 T-13）**：

1. **声明不是权限**：capability 由 Agent 自行声明，Registry 原样规范化保存，不推断、不授权；RBAC/ACL 仍完全由 `PolicyService` 决定。
2. **不引入 LLM 语义路由**：选择是纯函数确定性谓词，输出结构化的 `eligible` 与 `excluded`（含原因码）。
3. **人类选择**：`POST .../agents/select` 为 `x-ack-actor: human`，Agent 调用返回 403 `HUMAN_REQUIRED` 并记录 `authz.denied` 审计。
4. **选择原因可审计**：成功选择写入 `agent.capability.selected`，metadata 含 `capabilityKey`、版本/运行时条件、`reason`、`eligibleCount`、`excludedReasons`。

## 2. 声明字段

| 字段 | 类型 | 约束 | 说明 |
|---|---|---|---|
| `key` | string | `^[a-z0-9][a-z0-9._:-]{0,63}$` | 能力 ID，与既有契约兼容 |
| `version` | string | 1..32 | 能力声明版本 |
| `description` | string | 1..200 | 人类可读描述（仅元数据） |
| `inputSchema` | object | 有界 JSON Schema 子集，≤8192 bytes | 输入契约 |
| `outputSchema` | object | 同上 | 输出契约 |
| `runtime` | `{ type, version? }` | `type` 匹配 `RUNTIME_TYPE_PATTERN` | 声明该能力所需运行环境 |
| `resourceConstraints` | object | 数值 1..86400；`networkEgress ∈ {NONE, ALLOWLISTED}` | 声明资源上限（非平台强制配额） |
| `trustLevel` | enum | `UNTRUSTED / SANDBOXED / TRUSTED` | **声明性元数据**，不参与排序或授权 |

旧格式 `{ key, description?, version? }` 完全兼容，无需数据迁移。`normalizeCapabilityDeclaration()` 仅复制白名单字段，任何未知字段（如 `permissions`）一律 400 拒绝。

### JSON Schema 最小子集

允许关键字：`type`、`description`、`properties`、`required`、`items`、`enum`、`additionalProperties`（仅 `false`）、`minimum`、`maximum`、`minLength`、`maxLength`、`minItems`、`maxItems`。深度 ≤6、属性数 ≤32、枚举值 ≤32、序列化 ≤8192 字节；`$ref`、`oneOf`、`anyOf`、`allOf`、`not` 等一律拒绝，防止外部引用与组合逻辑绕过。

## 3. 确定性过滤（`selectAgentsForCapability`）

调用方须先经 `PolicyService.requireProject(actor, projectId, PERMISSIONS.AGENT_READ)` 完成授权，且仅传入项目范围内的候选；过滤函数本身不检查也不授予权限。按 `principalId` 升序稳定处理，依次判定：

| 顺序 | 条件 | 不满足时排除原因 |
|---:|---|---|
| 1 | 候选 `projectId === requirement.projectId` | `PROJECT_SCOPE_MISSING` |
| 2 | `status === 'ACTIVE'` | `REGISTRATION_INACTIVE` |
| 3 | `requireOnline !== false` 时 `presence.online === true` | `AGENT_OFFLINE` |
| 4 | 声明中存在 `key === capabilityKey` | `CAPABILITY_NOT_DECLARED` |
| 5 | 指定 `capabilityVersion` 时版本满足 `capabilityVersionSatisfies` | `CAPABILITY_VERSION_MISMATCH` |
| 6 | 指定 `runtimeType` 时与注册 `runtimeType` 完全一致 | `RUNTIME_TYPE_MISMATCH` |

版本规则：精确相等，或 `major.minor.patch` 的 major 相同且声明的 minor/patch ≥ 要求值；非三段版本必须精确相等。`trustLevel` 不参与过滤与排序，避免把声明可信等级误读为授权优先级。

返回：`{ selected, criteria, eligiblePrincipalIds, excluded, reason }`；若 `selectedPrincipalId` 不在 `eligible` 中，返回 400 `VALIDATION_ERROR` 并附 `details.excluded`。

## 4. 审计与治理

| 项 | 值 |
|---|---|
| 端点 | `POST /api/v1/projects/:projectId/agents/select` |
| 治理元数据 | `x-ack-actor: human`、`x-ack-permission: ack.agent.read`、`x-ack-scope: project`、`x-ack-idempotency: none`、`x-ack-agent-callable: false` |
| 成功审计 | `agent.capability.selected`（`outcome: SUCCESS`，`resourceType: agent_registration`，`resourceId: selectedPrincipalId`） |
| 拒绝审计 | `authz.denied`（`permission: ack.agent.read`、`reason: HUMAN_REQUIRED` 或 RBAC 拒绝码） |
| 门禁 | `check:authz` 140 路由、`check:api-docs` 140 operations、`check:api-surface` 6 包 276 导出 |

## 5. 验证

- 单测 `tests/unit/capability-schema.test.ts`（6 条）：Schema 白名单/深度/属性/字节/未知关键字、声明规范化不推断、版本比较、六类确定性排除原因与稳定排序。
- 集成 `tests/integration/capability-selection.integration.test.ts`（3 条，真实 Nest + PostgreSQL）：扩展声明存储与非法 `$ref`/`trustLevel`/`permissions` 拒绝；成功选择与 `agent.capability.selected` 审计；Agent 403 `HUMAN_REQUIRED`、非项目成员 403、不合格选择 400、`requireOnline=false` 放行、`TRUSTED` 声明不获得 `ack.ops.manage`。

## 6. 边界与后续

F3 关闭 T-13 的**最小版工程实现**，但真实跨 Runtime 互操作（F1/F2）仍需两种真实 Runtime 的凭据与跨 Runtime 交接 E2E。本边界在 `security-regression-report.md` 独立复核重签前不得对外宣称异构 Agent 互操作已上线。
