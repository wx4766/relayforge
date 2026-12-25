# 05 — ACK Domain Pack 扩展规范

**Agent Collaboration Kernel — Domain Pack Extension Specification**  
**版本：** V0.2  
**状态：** Draft / Extension Contract Baseline  
**适用范围：** ACK Core、RelayForge Engineering Pack / Domain Application、未来其他领域应用

---

## 1. 文档目的

本文定义 ACK 通用内核与领域应用之间的扩展契约，解决以下关键问题：

1. ACK 如何保持通用性，而不吸收 RelayForge Engineering Pack 的缺陷、代码和测试业务概念。
2. 领域应用如何注册自己的消息 Schema、Artifact 类型、Workflow、Decision 类型和事件处理器。
3. 领域状态机和业务规则如何扩展，而不修改 ACK Core。
4. 如何保证 Domain Pack 的版本兼容、安全边界、测试和发布质量。
5. 如何让未来第二个领域应用复用 ACK，而不是复制 RelayForge Engineering Pack 业务代码。

**核心原则：ACK 提供协作原语和治理能力；Domain Pack 提供领域语义和业务策略。**

## 2. 术语与定义

### 2.1 ACK Core

提供稳定、通用的身份、项目、通信、任务、执行、证据、决策、工作流、策略、审计和可观测能力的内核。

### 2.2 Domain Application

基于 ACK 构建的具体产品或领域应用。RelayForge Engineering Pack 是首个 Domain Pack，也是 RelayForge 的首发垂直应用。

### 2.3 Domain Pack

一组可版本化、可安装、可校验的领域扩展定义和实现。它不是任意代码插件市场，也不意味着可以动态加载不可信代码。

Domain Pack 可以包含：
- 领域实体定义和引用关系。
- 消息 Schema。
- 领域事件 Schema。
- Workflow Definition。
- Decision Type。
- Artifact Type。
- Policy Extension。
- UI Metadata（可选）。
- Connector/Integration Contract（可选）。
- Domain Evaluations。
- Migration 和兼容性声明。

### 2.4 Extension Point

ACK 明确开放、具有版本和兼容性约束的扩展接口。

### 2.5 Domain Contract

ACK 与领域应用之间的稳定接口集合，包括 API、事件、Schema、生命周期钩子和权限上下文。

## 3. 架构边界

```text
┌─────────────────────────────────────────────┐
│              Domain Application             │
│                                             │
│  RelayForge Engineering Pack                           │
│  DefectCase / Patch / Verification / Git    │
└──────────────────────┬──────────────────────┘
                       │ Uses
┌──────────────────────▼──────────────────────┐
│             ACK Domain Contract             │
│                                             │
│  Schema Registry / Workflow API             │
│  Decision API / Artifact API / Policy API   │
│  Event API / Audit API / Extension Metadata │
└──────────────────────┬──────────────────────┘
                       │
┌──────────────────────▼──────────────────────┐
│                  ACK Core                   │
│                                             │
│ Identity / Project / Message / Delivery     │
│ WorkItem / Execution / Session / Artifact   │
│ Workflow Runtime / Decision / Policy / Audit│
└─────────────────────────────────────────────┘
```

### 3.1 ACK Core 可以提供

- 通用 Principal、Project、Membership。
- Conversation、Channel、Message、Delivery。
- WorkItem、Execution、Lease。
- Collaboration Session、Thread。
- Artifact 元数据和存储接口。
- Workflow Runtime 基础能力。
- Decision Runtime 基础能力。
- Policy Evaluation Interface。
- Event、Audit 和 Observability。

### 3.2 Domain Pack 可以定义

- 领域对象和领域状态。
- 领域消息 Schema。
- 领域事件。
- 领域 Workflow Definition。
- 领域 Decision Type。
- Artifact 分类和校验规则。
- 领域权限需求声明。
- 领域 UI 展示元数据。
- 外部系统适配器契约。
- 领域专属 Eval。

### 3.3 禁止的反向依赖

ACK Core 不得引用：
- DefectCase、Bug、Patch。
- Repository、Commit、Pull Request。
- Test Case、Test Report、Regression。
- Code Review、Merge Request。
- 任何具体行业的业务状态枚举。

如果某项能力被第二个独立领域证明具有稳定复用价值，才考虑抽象为 ACK 通用原语。

### 3.4 领域数据表归属

- ACK Core 的数据库 Migration 只管理 ACK 通用表（见 04 文档第 6 节核心表清单），不得创建或修改领域业务表。
- Domain Pack 拥有其领域表（例如 `defect_cases`、`patch_proposals`、`verification_runs`），必须通过 Manifest 声明 `migrations.namespace` 与基线 Migration 版本，并遵守 04 文档的数据库变更规则（可重复执行、提供回滚/恢复说明、破坏性变更需 ADR）。
- ACK 通用对象通过 Domain Reference（如 `work_items.domain_ref`）引用领域对象，不建立指向领域表的外键，不读取领域表。
- Domain Pack Migration 与 ACK Core Migration 分目录管理，共享同一 PostgreSQL 实例时使用独立命名空间前缀并在 CI 中按顺序执行。

## 4. Domain Pack 组成

建议一个 Domain Pack 具有如下结构：

```text
domain-packs/
└── relayforge-engineering/
    ├── domain-pack.yaml
    ├── README.md
    ├── schemas/
    │   ├── messages/
    │   ├── events/
    │   └── artifacts/
    ├── workflows/
    ├── decisions/
    ├── policies/
    ├── migrations/
    ├── integrations/
    ├── ui/
    ├── eval/
    └── tests/
```

### 4.1 Manifest 示例

```yaml
apiVersion: ack.domain/v1
kind: DomainPack
metadata:
  id: relayforge-engineering
  name: Software Engineering Collaboration
  version: 0.1.0
  description: Defect collaboration and verification domain pack

compatibility:
  ackCore: ">=0.1.0 <0.2.0"

contracts:
  messageSchemas:
    - relayforge.engineering.defect.suspected.v1
    - relayforge.engineering.defect.evidence.request.v1
    - relayforge.engineering.defect.evidence.submitted.v1
    - relayforge.engineering.defect.challenge.v1
    - relayforge.engineering.defect.clarification.v1
    - relayforge.engineering.defect.verdict.proposed.v1
    - relayforge.engineering.patch.proposed.v1
    - relayforge.engineering.verification.completed.v1

  eventSchemas:
    - relayforge.engineering.defect.created
    - relayforge.engineering.defect.classified
    - relayforge.engineering.patch.proposed
    - relayforge.engineering.verification.completed

  workflows:
    - defect-collaboration

  decisionTypes:
    - relayforge.engineering.merge-authorization

  artifactTypes:
    - relayforge.engineering.log
    - relayforge.engineering.screenshot
    - relayforge.engineering.test-report
    - relayforge.engineering.patch

  policies:
    - relayforge.engineering.defect.classify
    - relayforge.engineering.patch.propose
    - relayforge.engineering.verification.execute
    - relayforge.engineering.merge.request
    - relayforge.engineering.merge.execute

  migrations:
    namespace: relayforge_engineering
    baseline: "20261226000000_init"
```

Manifest 是声明和校验入口，不是允许任意脚本在 ACK 进程内执行的许可。

## 5. 消息 Schema 扩展

### 5.1 通用消息信封

ACK Message Envelope 负责：
- message_id
- project_id
- sender_principal_id
- conversation/channel/session 引用
- intent
- schema
- schema_version
- payload
- artifact_refs
- correlation_id
- causation_id
- created_at

### 5.2 领域 Schema

RelayForge Engineering Pack 定义业务载荷，例如：

```json
{
  "schema": "relayforge.engineering.defect.evidence.request",
  "schema_version": "1.0",
  "payload": {
    "defect_case_id": "dc_123",
    "requested_evidence": [
      "application_log",
      "environment_info",
      "reproduction_video"
    ],
    "reason": "Current evidence does not establish the failure condition"
  }
}
```

ACK 不需要理解 `defect_case_id` 或 `requested_evidence` 的业务含义；它负责验证信封、权限、Schema 注册状态和消息投递。

### 5.3 Schema 规则

- Schema 必须有唯一命名空间。
- Schema 必须显式版本化。
- 兼容性变化遵循版本策略。
- 消息一旦持久化，不得静默改变原始 Payload。
- 解析失败必须产生可审计错误。
- 未知 Schema 可以按策略存储为不透明载荷，但不能触发未注册业务处理器。
- 敏感字段不得因 Schema 扩展而绕过权限和脱敏规则。

## 6. 领域事件扩展

领域应用可以发布领域事件，但应与 ACK 通用事件区分。

示例：
- `relayforge.engineering.defect.created`
- `relayforge.engineering.defect.classified`
- `relayforge.engineering.patch.proposed`
- `relayforge.engineering.verification.completed`

事件应包含：
- event_id
- event_type
- schema_version
- aggregate_type / aggregate_id
- project_id
- occurred_at
- correlation_id
- causation_id
- payload

事件代表已发生事实，不代表命令。事件消费者必须幂等。

Manifest 的 `eventSchemas` 声明事件类型名（不带版本后缀），每条事件的版本由 `schema_version` 字段承载；消息 Schema 在 `messageSchemas` 中以 `.vN` 后缀显式版本化。

## 7. Workflow 扩展

### 7.1 ACK Workflow Runtime 职责

ACK 提供：
- Workflow Instance 持久化。
- 状态和步骤推进机制。
- 超时与重试基础能力。
- 事件触发。
- 人工等待点。
- 执行上下文关联。
- 审计和恢复接口。

### 7.2 Domain Pack 职责

Domain Pack 定义：
- 领域 Workflow Definition。
- 状态和转换条件。
- 领域命令/事件映射。
- 需要哪些 Artifact。
- 哪些节点需要 Decision。
- 失败、重试和补偿策略。
- 业务完成条件。

### 7.3 工作流定义原则

第一阶段采用受约束的声明式定义或代码注册，不实现任意工作流 DSL。

工作流步骤应使用受控类型，例如：
- Invoke Domain Handler
- Create WorkItem
- Request Evidence
- Wait for Event
- Request Decision
- Complete / Fail

不允许领域 Workflow 直接绕过 ACK Policy 调用任意系统权限。

## 8. Decision 扩展

ACK 提供通用 Decision 生命周期和持久化。

Domain Pack 定义具体 Decision Type，例如：
- `relayforge.engineering.merge-authorization`
- `relayforge.engineering.production-change-approval`

每个 Decision Type 必须声明：
- 目标资源类型。
- 目标动作。
- 可选决策项。
- 审批角色或策略。
- 必需证据。
- 过期策略。
- 拒绝后的流程行为。
- 是否允许委托。
- 审计要求。

批准结果只对请求中明确绑定的资源和动作有效，不可泛化为永久授权。

## 9. Artifact Type 扩展

ACK 负责 Artifact 的通用元数据、Hash、版本、存储、访问策略和引用。

Domain Pack 可以声明 Artifact Type：
- `relayforge.engineering.log`
- `relayforge.engineering.screenshot`
- `relayforge.engineering.test-report`
- `relayforge.engineering.patch`

领域校验器可以检查格式、元数据和业务完整性。不得将上传文件自动视为可信内容，也不得在服务端未经隔离执行文件。

## 10. Policy 扩展

Domain Pack 可以声明业务动作所需权限，但最终授权由 ACK Policy Engine 作出。

例如：

```yaml
permissions:
  - name: relayforge.engineering.defect.classify
    resource: defect-case
  - name: relayforge.engineering.patch.propose
    resource: defect-case
  - name: relayforge.engineering.verification.execute
    resource: verification-run
  - name: relayforge.engineering.merge.request
    resource: repository-change
  - name: relayforge.engineering.merge.execute
    resource: repository-change
    requiresDecision: relayforge.engineering.merge-authorization
```

Domain Pack 不得自行绕过 ACK 授权，也不能仅凭 Agent capability 判定允许操作。

## 11. 扩展注册与运行模型

第一阶段采用**构建时注册/部署时安装**，不提供任意第三方运行时代码热加载。

注册流程：

1. 加载 Manifest。
2. 校验格式和版本。
3. 校验 ACK Core 兼容范围。
4. 校验 Schema、Workflow、Decision 和 Artifact 声明。
5. 检查权限声明是否符合平台策略。
6. 运行 Domain Pack Contract Tests。
7. 由管理员批准启用。
8. 记录安装版本和配置。
9. 生成审计事件。

升级必须提供兼容性说明、迁移方案和回滚策略。

## 12. 版本兼容策略

建议采用 Semantic Versioning：

- MAJOR：不兼容的 Domain Contract 变化。
- MINOR：向后兼容的新增能力。
- PATCH：兼容性修复。

兼容性检查至少覆盖：
- ACK Core 版本范围。
- Message Schema 版本。
- Workflow Definition 版本。
- Decision Type 版本。
- Artifact Type 版本。
- 数据库 Migration。

历史消息必须保留原 Schema Version。升级时不得简单用新 Schema 覆盖旧消息。

## 13. 安全模型

- Domain Pack 只获得声明并获批的权限。
- 默认不允许任意文件系统、网络或进程访问。
- 外部代码执行必须在独立受限环境中完成。
- Schema 注册不等于信任发送方。
- Artifact 内容始终视为不可信输入。
- Domain Handler 必须校验 Project 和 Resource Scope。
- 所有高风险动作继续受 ACK Decision 和 Policy 控制。
- 安装、升级、禁用和卸载均需审计。

## 14. 测试规范

每个 Domain Pack 必须提供：

1. Manifest Validation Tests。
2. Schema Validation Tests。
3. Backward Compatibility Tests。
4. Workflow State Transition Tests。
5. Decision Policy Tests。
6. Artifact Validation Tests。
7. Permission Boundary Tests。
8. Event Idempotency Tests。
9. Failure/Recovery Tests。
10. Domain Evaluation Pack。

RelayForge Engineering Pack 特别需要测试疑似问题定性、证据请求、多轮质疑、Patch 提交、回归验证和人类合并授权。

## 15. RelayForge Engineering Pack 示例边界

RelayForge Engineering Pack 管理：
- DefectCase。
- SuspectedIssue。
- EvidenceSet 的领域语义。
- RootCauseAnalysis。
- PatchProposal。
- VerificationRun。
- MergeAuthorization。
- 缺陷生命周期和业务状态机。

ACK 管理：
- Principal、Project、Membership。
- Message、Conversation、Channel。
- WorkItem、Execution、Session。
- Artifact 通用存储和权限。
- Workflow Runtime。
- Decision Runtime。
- Policy、Audit、Delivery。

例如，RelayForge Engineering Pack 可以将 DefectCase ID 写入 WorkItem 的 Domain Reference，但 ACK 不应据此建立 `defect_cases` 核心表。

## 16. 第一阶段实施范围

必须实现：
- Domain Pack Manifest 规范。
- Schema Registry 的基础注册和校验。
- 领域消息 Schema 版本化。
- 领域事件发布/订阅契约。
- Workflow Definition 注册接口。
- Decision Type 声明。
- Artifact Type 声明。
- 权限声明与 ACK Policy 对接。
- Contract Test 规范。
- RelayForge Engineering Pack 作为第一个内置 Domain Pack。

暂不实现：
- 公共 Marketplace。
- 第三方任意代码热加载。
- 在线安装未知来源插件。
- 动态工作流 DSL。
- 跨组织 Domain Pack 联邦。
- 自动生成任意领域 UI。

## 17. 验收标准

- ACK Core 不依赖 RelayForge 领域包。
- RelayForge Engineering Pack 领域消息可以通过 Schema 注册和校验。
- 未知或不兼容 Schema 不会触发未授权处理。
- Domain Workflow 使用 ACK Runtime 持久化执行。
- Decision Type 绑定具体资源和动作。
- Artifact Type 扩展不绕过通用权限。
- Domain Pack 安装/升级/禁用可审计。
- 第二个示例领域能够复用 ACK 原语，而无需复制 ACK 实现。
- 所有扩展具备版本兼容和 Contract Tests。

## 18. 架构决策

本规范的关键决策：

1. Domain Pack 是扩展契约，不是任意代码插件。
2. 第一阶段采用构建时/部署时注册。
3. ACK 提供运行时，领域应用提供业务定义。
4. Schema、Workflow、Decision、Artifact 和 Policy 均需版本化。
5. 权限决策始终归 ACK Policy。
6. 先验证 RelayForge，再以第二领域验证通用性。

---

**结论：** Domain Pack 的价值是让领域语义可插拔、可版本化、可测试，而不是把 ACK 变成一个允许任意业务代码侵入的插件容器。
