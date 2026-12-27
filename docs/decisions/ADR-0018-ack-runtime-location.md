# ADR-0018: ACK 运行时代码位置——契约包 + 单体内核模块（Phase 1–4）

- **状态：** Accepted（2026-12-27，按老汪指令执行）
- **日期：** 2026-12-27
- **决策者：** RelayForge 架构组（人类批准：2026-12-27）
- **关联文档：** `AGENTS.md` §1/§2、`docs/architecture/02` §3/§18、`docs/architecture/05` §3、`docs/development/milestone-tracker.md`（M5 后复盘）

## 背景与问题

`AGENTS.md` §1/§2 将 ACK（Agent Collaboration Kernel）描述为位于 `packages/ack-*`，并把身份、项目、消息、投递、WorkItem、Execution、Lease、Session、Artifact、Workflow、Decision、Audit 等通用原语归入 `packages/ack-core`。M5 结束时的实际结构是：

- `packages/ack-*` 共约 1,178 行：`ack-core`（620 行，领域无关常量、权限目录、审计动作、枚举、正则与 ACL 评估）、`ack-api`（OpenAPI 单一事实源与错误码常量）、`ack-sdk`（Connector SDK）、`ack-adapters`（A2A/HTTP/Webhook/MCP 适配契约占位）。
- ACK 通用**运行时**（auth、organizations、projects、teams、acl、agents、conversations、channels、messaging、delivery、work、artifacts、policy、audit 模块）约 14,640 行代码位于 `applications/relayforge-engineering/backend/src`，且全部模块保持领域无关（架构门禁 R3 通过）。
- `docs/architecture/02` §18 明确“先在 RelayForge Engineering Pack 验证真实工作流，再稳定 ACK API、Schema、SDK 和 Adapter……而不是提前拆仓”；`06` 也将 Domain Pack 抽取与第二领域验证排在 M9。

因此存在“文档声明位置”与“实现实际位置”的偏差，也给 M9 抽取成本估计带来模糊。本 ADR 明确 Phase 1–4 的代码组织形态与抽取前提。

## 备选方案

| 方案 | 优点 | 缺点 |
|---|---|---|
| A. 立即把 ACK 运行时迁移到 `packages/ack-*` 独立包 | 与 AGENTS 字面一致，边界最强 | 在领域语义尚未验证时做大规模重构，拖慢 M6–M7 产品闭环；包间注入/循环依赖成本高 |
| B. 承认当前形态：契约/SDK/适配契约在 `packages/ack-*`，ACK 运行时以领域无关模块位于 RelayForge 后端，M9 统一抽取 | 与 02 §18 演进策略一致；M6–M7 可直接复用现有模块；契约先行仍成立 | 与 AGENTS 字面不一致；跨领域复用前必须完成 M9 抽取 |
| C. 放弃 ACK 通用化，仅做单体应用 | 无抽取成本 | 违背产品定位与 05 扩展规范 |

**选定：方案 B。**

## 决策

1. `packages/ack-*` 继续保持**领域无关**：
   - `ack-core`：权限目录、角色定义、拒绝原因、审计动作、枚举/正则、限制常量、ACL 评估等纯常量与纯函数。
   - `ack-api`：`openapi.yaml` 单一事实源、错误码、前缀常量。
   - `ack-sdk`：Outbound-first Agent Connector SDK（认证、Inbox 轮询、回执、消息、Artifact 上传、心跳、离线缓冲）。
   - `ack-adapters`：A2A/HTTP/Webhook/Connector/MCP 适配契约，M9 起补实现。
2. ACK 运行时在 Phase 1–4 以**领域无关模块**位于 `applications/relayforge-engineering/backend/src`（auth、organizations、projects、teams、acl、agents、conversations、channels、messaging、delivery、work、artifacts、policy、audit、health）；这些模块不得引用领域包/领域模块（架构门禁 R3 与新增 R7 持续校验）。
3. 领域模块（M6 起的 `defects` 等）通过 ACK 模块暴露的服务/策略与 HTTP API 使用内核能力；领域表与领域权限键只出现在领域迁移与领域模块中，不得进入 `ack-core`/`ack-api`/`ack-sdk`/`ack-adapters`。
4. M9 抽取为准入条件：Domain Pack Manifest、Contract Registry、第二领域验证通过后，将第 2 条列出的 ACK 运行时模块按 05 §3 边界拆分为独立包/服务，并补齐 Contract Tests；抽取完成前不得对外宣称 ACK 可按包独立复用。

## 理由

符合 02 §18 的演进策略与 06 的里程碑排序；以最小成本保留 M6–M7 产品验证速度；架构红线（领域概念不得进入 ACK 包）已由现有门禁强制，风险可控。

## 代价与风险

- 缓解：额外架构门禁规则校验“后端领域无关模块不得引用领域代码”；每轮评审确认内核模块无领域词。
- **M9 抽取成本被显式挂账**：需从 `backend/src` 拆出 ACK 模块、注入边界、迁移数据访问层；以本 ADR 作为 M9-03 的验收输入。
- 如团队/第二领域提前出现，需提前启动抽取。

## 重新评估条件

- 第二个独立领域接入或以独立 ACK 包/服务对外分发时；
- 或出现“内核模块需要反向依赖领域模块”的具体需求时。

## 落地影响

- 代码结构不变（防止在 M6–M7 前做无谓搬迁）；`scripts/check-architecture.mjs` 增加规则：后端领域无关模块不得 import `applications/relayforge-engineering/domain|integrations`。
- `AGENTS.md` 正文不在本次修改范围（治理规则）：以本 ADR 作为 Phase 1–4 的解释与临时豁免记录，M9 结束后由人类决定是否更新 AGENTS.md §1/§2 表述。
