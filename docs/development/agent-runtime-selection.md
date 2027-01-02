# 真实异构 Agent Runtime 选型与环境检查清单（F1 / P1-02）

> 日期：2027-01-02｜状态：**选型与检查清单已就绪，待真实凭据/出网授权后进入 F2**
> 口径：本文件不声称已完成异构 Runtime 接入。仓库中 `scripts/pilot/agents/` 的 `python-stdlib`、`typescript-sdk`、`node-cli` 是**本地替代试点的参考 Connector**，不得冒充真实异构 Runtime，也不构成 §12.2 Gate 证据。

## 1. 选型结论（推荐组合）

| 维度 | Runtime A：`openai-agents-sdk` | Runtime B：`langgraph` |
|---|---|---|
| 真实产品 | OpenAI Agents SDK（Python，`openai-agents`） | LangGraph（Python，`langgraph` + `langgraph-checkpoint`） |
| 执行模型 | 模型驱动 handoff / tool-calling Agent 循环 | 显式有状态图（节点/边/检查点/中断恢复） |
| 与 ACK 的差异点 | 以托管模型与 SDK handoff 为主，快速响应消息 | 以图状态机与持久化检查点为主，天然契合审批等待/崩溃恢复 |
| 注册 `runtimeType` 规划 | `openai-agents-sdk` | `langgraph` |
| 主要凭据 | `OPENAI_API_KEY`（或兼容网关凭据） | 模型凭据（`OPENAI_API_KEY` / `ANTHROPIC_API_KEY` 或本地 Ollama 无密钥）+ 检查点库 |
| 出网要求 | `api.openai.com:443`（或企业网关） | 取决于所接模型；本地 Ollama 可仅内网 |
| 自动化 E2E 可行性 | 高：单进程脚本 + ACK SDK 轮询 Inbox | 高：检查点可复用同一数据库/独立 SQLite，便于故障注入 |

**为何不是两套“不同模型的同一 SDK”**：§12.2 Gate 要求真实异构 Runtime 与跨 Runtime 交接，执行模型与状态管理必须确实不同；OpenAI Agents SDK（模型编排）与 LangGraph（图编排 + 检查点）在架构层面不等价。

**备选与替换条件**：若企业环境禁止 OpenAI 出网，Runtime A 可替换为 Claude Agent SDK（`claude-agent-sdk`）；若 Python 依赖不可用，Runtime B 可替换为 AutoGen。替换后须同步更新 `runtimeType`、兼容矩阵与接入改造量记录，且仍须满足“两种确实不同的真实 Runtime”。

## 2. 凭据与环境检查清单（F2 前置）

> 以下仅列变量名与检查方法，不存放任何真实密钥；凭据应经 Secret 管理或 `_FILE` 注入，禁止进入仓库与日志。

### 2.1 公共 ACK 侧（两个 Runtime 各一套 Agent 身份）

- [ ] ACK API 可达：`curl -fsS "$ACK_API_BASE_URL/api/v1/health/ready"`
- [ ] 已创建两个 AGENT Principal 并加入隔离项目（`POST /api/v1/organizations/:orgId/principals`，`POST /api/v1/projects/:projectId/members`）
- [ ] 各自 `credentialId` / `secret` 通过 `POST /api/v1/agent/auth` 换取可用访问令牌
- [ ] 注册元数据：`runtimeType`、`runtimeVersion`、`version`、`heartbeatIntervalSeconds`
- [ ] F3 能力声明已落库：`capabilities[]` 含 `key`、`version`、`inputSchema`、`outputSchema`、`runtime`、`trustLevel`（不使用 `permissions` 字段）
- [ ] 心跳在线：`POST /api/v1/agents/me/heartbeat` 后 `presence.online === true`

### 2.2 Runtime A：OpenAI Agents SDK

- [ ] Python ≥ 3.11，`openai-agents` 版本固定并记录
- [ ] `OPENAI_API_KEY` 可用且配额足够；`OPENAI_MODEL` 已指定
- [ ] 出网连通性：`curl -fsS https://api.openai.com/v1/models`（或企业代理等价端点）
- [ ] 工具调用与 handoff 的最小样例在本机可执行
- [ ] 日志脱敏：不把 Prompt/凭据写入 ACK 审计或 OpenTelemetry 高基数标签

### 2.3 Runtime B：LangGraph

- [ ] Python ≥ 3.11，`langgraph` / `langgraph-checkpoint` 版本固定并记录
- [ ] 模型凭据就绪（`OPENAI_API_KEY` / `ANTHROPIC_API_KEY`）或本地 Ollama 端点可达（`curl -fsS http://<host>:11434/api/tags`）
- [ ] 检查点存储可用（独立 SQLite 或独立 PostgreSQL schema，**不复用 ACK 业务表**）
- [ ] 图定义支持审批等待中断（`interrupt` / `WAITING_DECISION`）与恢复续跑

### 2.4 数据与合规（对应 D4/E5–E7）

- [ ] 使用合成或脱敏数据，不含生产代码/客户数据
- [ ] 独立 GitHub 沙箱仓库与 allowlist（`GITHUB_ALLOWED_REPOSITORIES`），不得指向生产仓库
- [ ] ACK 出站网络与 Agent 出站网络策略已确认（企业防火墙/代理白名单）
- [ ] 参与者与责任矩阵确认（`pilot-readiness-checklist.md`）

## 3. F2 接入契约与验收（预留）

两个 Runtime 均通过统一 ACK SDK/Connector 接入，覆盖以下最小闭环：

1. 注册与能力声明（`runtimeType` + F3 `capabilities`，Registry 只存声明）
2. 消息收发与 `HANDOFF` / `EVIDENCE`
3. 任务执行、失败重试、审批等待（`ack.workflow.approval-gate`）
4. Runtime A 发起 → 人类选择 Runtime B（F3 确定性过滤 + `agent.capability.selected` 审计）→ Runtime B 完成交接的**至少一次跨 Runtime 交接**
5. 离线/重试/恢复负向测试
6. 记录接入改造量、耗时、失败原因与兼容性矩阵到 `docs/development/agent-interop-report.md`

**门禁**：上述证据齐全且独立安全复核覆盖（`security-regression-report.md` 已于 2027-01-02 重签）后，§12.2 Gate 方可判定通过；当前 F2 真实 Runtime 证据尚未产生，不得对外宣称异构 Agent 互操作已上线。

## 4. 当前阻塞与下一步

- **阻塞**：尚未提供两种真实 Runtime 的可用凭据与出网授权；本轮不臆造凭据或把参考 Connector 包装成真实 Runtime。
- **下一步（需老汪确认/提供）**：从推荐组合中确认 A/B（或指定备选），提供凭据与出网范围后，按第 2 节逐项核验并启动 F2。
