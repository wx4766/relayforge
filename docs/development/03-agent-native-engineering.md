# 03 — Agent-Native Engineering 研发体系设计

**版本：** V0.2  
**状态：** Draft / Engineering Baseline

---

## 1. 目标

建立一套以 Agent 为主要执行力量、人类负责目标定义、架构治理、风险控制和最终决策的研发体系。该体系既用于开发 RelayForge / ACK，也应成为未来 RelayForge 产品能力的真实验证场景。

核心原则：**人定义目标、边界和验收标准；Agent 在明确权限内执行；人掌握架构、安全、正式合并和发布决策。**

## 2. 研发角色模型

| 角色 | 主要责任 | 不应承担的最终责任 |
|---|---|---|
| Chief Architect | 总体架构、边界、关键 ADR | 不替代人类批准高风险基线 |
| Product Architect | 需求、用户流程、验收标准 | 不单方面改变内核边界 |
| Backend Engineer | 后端模块和 API 实现 | 不自行批准自己的高风险变更 |
| Frontend Engineer | UI、交互和前端集成 | 不绕过 API 权限 |
| QA Engineer | 独立测试设计、验证和质量报告 | 不以开发自测代替独立验证 |
| Security Engineer | 威胁建模、安全审查 | 不只做静态扫描 |
| Code Reviewer | 代码质量、契约和可维护性审查 | 不取代人类合并授权 |
| Integration Engineer | Connector、协议和外部系统集成 | 不绕过 ACK 治理边界 |

一个 Agent 可以承担多个角色，但每项任务必须明确责任人、交付物和验收者。开发 Agent 不应成为自己实现的唯一审查者。

## 3. 标准研发工作流

每个功能必须经过六个阶段：

1. **需求定义：** 用户价值、范围、非目标、验收条件和风险。
2. **架构设计：** 领域边界、ADR、API Contract、数据模型和迁移方案。
3. **QA 测试设计：** QA 基于需求和契约独立设计测试。
4. **开发实现：** Agent 按任务边界实现，更新测试和文档。
5. **独立审查：** QA、架构、安全、可靠性按风险参与审查。
6. **人类批准：** 人类批准合并；高风险变更和发布另行授权。

## 4. Agent 协作纪律

### 4.1 通信规则

- DIRECT：明确的两方问题和决策讨论。
- GROUP：围绕明确任务或议题的多人协作。
- ANNOUNCEMENT：规范、公告、发布和重要通知。
- WorkItem Session：任务级协作，只邀请最小必要参与者。

不要将所有研发 Agent 放入一个群聊，也不要把项目公告、任务讨论和代码审查混在同一会话。

### 4.2 并行开发规则

多 Agent 并行时必须明确：

- WorkItem 和交付目标。
- 文件/模块所有权。
- API 和数据契约。
- 依赖关系。
- 分支和提交策略。
- 合并顺序。
- 集成负责人。

禁止多个 Agent 无协调地同时修改同一文件或同一模块。共享接口先定契约，再并行实现。

## 5. 仓库策略

早期采用 Monorepo，ACK 与 RelayForge 在目录、依赖和发布边界上隔离。待 ACK 稳定并通过第二领域验证后，再评估独立发行或拆仓。

```text
RelayForge/
├── AGENTS.md
├── README.md
├── LICENSE
├── CONTRIBUTING.md
├── SECURITY.md
├── CODE_OF_CONDUCT.md
├── docs/
│   ├── vision/
│   ├── architecture/
│   ├── decisions/
│   ├── specifications/
│   ├── development/
│   └── roadmap/
├── packages/
│   ├── ack-core/
│   ├── ack-api/
│   ├── ack-sdk/
│   └── ack-adapters/
├── applications/
│   └── relayforge-engineering/
│       ├── backend/
│       ├── frontend/
│       ├── domain/
│       └── integrations/
├── tests/
│   ├── unit/
│   ├── integration/
│   ├── contract/
│   ├── e2e/
│   ├── reliability/
│   └── eval/
├── examples/
├── scripts/
└── .github/
    ├── workflows/
    ├── ISSUE_TEMPLATE/
    └── pull_request_template.md
```

## 6. AGENTS.md 规范

AGENTS.md 必须是 Agent 可执行的工程规则，而非项目介绍。至少包括：

1. 项目目标和架构边界。
2. ACK 与 RelayForge 的依赖方向。
3. 目录职责和模块所有权。
4. 编码、命名、格式化和 lint 规则。
5. 测试要求及测试命令。
6. 数据库迁移规则。
7. API 和 Schema 兼容性要求。
8. 安全约束和敏感信息处理。
9. Git 分支、提交和 PR 规则。
10. 不允许 Agent 自行执行的操作。
11. 完成任务时必须提供的报告格式。

Agent 不得擅自修改 AGENTS.md、架构基线或权限规则；此类变更需人类批准。

## 7. 代码与契约治理

- API 先定义 OpenAPI Contract。
- 领域事件先定义 Schema 和版本策略。
- 数据库变更必须提供 Migration 和回滚/恢复说明。
- 破坏性 API 变更必须显式标记并经过 ADR。
- 模块依赖必须符合架构边界。
- 关键模块应有 Architecture Tests 或依赖规则检查。
- 代码生成物应明确来源，不直接手工维护生成文件。

## 8. 测试与质量门禁

测试分层：

- Unit Tests
- Module Integration Tests
- API Contract Tests
- System Integration Tests
- E2E Tests
- Reliability Tests
- Security Tests
- Agent Evaluation

关键门禁：

- CI 必须通过。
- 新逻辑有对应测试。
- 权限相关代码有正向和负向测试。
- DB Migration 可在干净数据库执行。
- API Contract 无未批准破坏性变化。
- 高风险代码变更有独立审查。
- 缺陷修复必须有复现或回归测试。
- 不能以 Agent 自我声明“测试通过”代替 CI 证据。

## 9. Agent Eval Packs

初始建立以下评估集：

- collaboration：协作目标理解和任务推进。
- handoff：上下文和责任交接完整性。
- evidence：证据请求、引用和溯源。
- decision：正确请求人类决策，不越权。
- reliability：超时、断线、重试和恢复。
- security：最小权限、提示词注入和工具越权。
- multi-agent-isolation：项目、会话和资源隔离。
- delivery：重复投递、回执和幂等。
- broadcast-audience：公告受众解析和权限正确性。

## 10. 人工批准边界

必须由人类批准：

- 架构基线和关键 ADR。
- 权限模型、安全策略和凭证策略变更。
- 生产环境操作。
- 破坏性数据迁移。
- 正式代码合并。
- 正式版本发布。
- 对外发布安全公告。
- 扩大 Agent 的权限范围。

Agent 可以准备方案、执行测试和提出建议，但不能自行取得这些权限。

## 11. 开源治理

初步倾向 Apache-2.0，最终通过 ADR 确认。开源仓库至少具备：

- README。
- LICENSE。
- CONTRIBUTING。
- SECURITY。
- CODE_OF_CONDUCT。
- Issue Template。
- Pull Request Template。
- CI Workflow。
- 依赖安全扫描。
- CODEOWNERS。
- 分支保护。
- 版本与变更日志规范。

不得在仓库提交真实凭证、内部地址、个人数据或未授权的第三方代码。

## 12. 开发里程碑

- **Phase 0：** 产品和架构基线、仓库、AGENTS.md、ADR、测试策略。
- **Phase 1：** ACK 最小内核：Tenant/Project、Principal、Agent Registry、Membership、RBAC、DIRECT/GROUP、ANNOUNCEMENT、Message/Delivery、Inbox/Outbox、Artifact、Audit、Connector、基础 WorkItem/Session/Workflow/Decision。
- **Phase 2：** RelayForge Engineering Pack（缺陷协同首发应用）。
- **Phase 3：** 稳定性、安全、真实场景和 Agent Eval。
- **Phase 4：** ACK 抽象、第二领域验证、SDK、Domain Pack、A2A 互操作和开源发行。

## 13. 研发效能与产品指标

除传统代码指标外，关注：

- 需求到可用功能的周期。
- 任务完成率和返工率。
- 缺陷逃逸率。
- Agent 交接成功率。
- 人工介入是否发生在正确节点。
- 权限违规事件（目标为 0）。
- 证据溯源覆盖率。
- 多 Agent 相比单 Agent 的质量和效率收益。
- 变更可回滚性和故障恢复能力。

## 14. 完成定义（Definition of Done）

一个功能只有同时满足以下条件才算完成：

- 需求和验收标准明确。
- 设计/ADR/API Contract 已更新。
- 实现符合模块边界。
- 测试通过且有可核验证据。
- 权限和安全要求已验证。
- 文档和迁移说明已更新。
- 独立审查完成。
- 人类批准合并。
- 监控、审计和故障处理要求已明确。

---

**版本说明：** 本文档定义 RelayForge / ACK 的 Agent-Native 研发基线。具体工具和角色可演进，但职责分离、契约先行、独立 QA 和人类治理原则不得被弱化。
