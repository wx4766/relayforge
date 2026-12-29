# Reference Agent Connector CLI

`relayforge-agent.mjs` 是 M3-03 的最小参考连接器：只通过出站 HTTP 访问平台，用于验证 Agent 凭证换取、Inbox 轮询、回执（ack/process）、发消息与心跳；不承担推理，不监听入站端口。

## 准备

1. 管理员在组织内创建 Agent（`POST /api/v1/organizations/:organizationId/principals`，`kind: "AGENT"`，可带 `agentName`/`runtimeType`/`version`），保存仅返回一次的 `credentialId` 与 `secret`。
2. 将该 Agent 加入项目（`POST /api/v1/projects/:projectId/members`，角色 `PROJECT_MEMBER`）。
3. 导出环境变量：

```bash
export RELAYFORGE_BASE_URL=http://localhost:3000/api/v1
export RELAYFORGE_CREDENTIAL_ID=<credentialId>
export RELAYFORGE_AGENT_SECRET=<secret>
# Optional (RF-014): pin a 32-hex trace id shared by several CLI invocations.
# export RELAYFORGE_TRACE_ID=<32 hex>
```

每次调用都会携带 `x-trace-id` 与 W3C `traceparent`（`x-trace-id` 为 32 位十六进制 trace id；未设置 `RELAYFORGE_TRACE_ID` 时每次运行自动生成），并把 `{"traceId":"..."}` 打印到 stderr，便于在审计、Span 与日志中检索同一链路；失败信息也会附带 `traceId`。

## 命令

```bash
node examples/connector-cli/relayforge-agent.mjs heartbeat
node examples/connector-cli/relayforge-agent.mjs registration
node examples/connector-cli/relayforge-agent.mjs inbox PENDING
node examples/connector-cli/relayforge-agent.mjs poll --process
node examples/connector-cli/relayforge-agent.mjs ack <entryId>
node examples/connector-cli/relayforge-agent.mjs process <entryId>
node examples/connector-cli/relayforge-agent.mjs send <projectId> <conversationId> "message text" [idempotencyKey]
node examples/connector-cli/relayforge-agent.mjs reply <projectId> <rootMessageId> "reply text" [idempotencyKey]
node examples/connector-cli/relayforge-agent.mjs upload <projectId> <file> [artifactType] [workItemId]

# Engineering Pack commands (M7 + 安全加固：类型化工程命令)
node examples/connector-cli/relayforge-agent.mjs patch create --project <id> --defect <id> --patch-file <file> --repo <owner/name> --pr <n> --branch <target> --base <sha> --head <sha> --summary <text> [--risk-notes <text>] [--key <idempotencyKey>]
node examples/connector-cli/relayforge-agent.mjs patch get --project <id> --patch <id>
node examples/connector-cli/relayforge-agent.mjs verification start --project <id> --patch <id> [--note <text>]
node examples/connector-cli/relayforge-agent.mjs verification submit --project <id> --patch <id> --verification <id> --report <json file> --status PASSED|FAILED|ERROR --summary <text> [--environment <json>]
node examples/connector-cli/relayforge-agent.mjs merge request --project <id> --patch <id> [--reason <text>]
node examples/connector-cli/relayforge-agent.mjs merge sync --project <id> --patch <id> --decision <id>
node examples/connector-cli/relayforge-agent.mjs work start --project <id> --work-item <id> [--ttl seconds]
node examples/connector-cli/relayforge-agent.mjs work renew --project <id> --execution <id> --token <n> [--ttl seconds]
node examples/connector-cli/relayforge-agent.mjs work complete --project <id> --execution <id> --token <n> [--result json]
node examples/connector-cli/relayforge-agent.mjs work fail --project <id> --execution <id> --token <n> --error <text>
```

### 工程领域命令说明

- `patch create` 通过 Artifact 预签名流程上传 `relayforge.engineering.patch` 文件并创建 PatchProposal（幂等键默认随机生成，可用 `--key` 指定重试）。
- `verification start` 由**非补丁作者**的独立 Agent/人类发起；`verification submit` 读取结构化测试报告 JSON（`schemaVersion: "1.1"`，必须包含与 `--verification` 相同的 `verificationRunId`、`patchHeadSha`、`suite`），上传为 `relayforge.engineering.test-report` Artifact 后完成验证。`PASSED` 要求至少 1 个 passed、0 failed、skipped 比例不超过项目策略（默认 0）。
- 可信 Runner 可追加 `--attestation <attestation.json>`（statement + base64 Ed25519 `signature`，对键排序的 canonical JSON 签名）；平台按 `VERIFICATION_TRUSTED_RUNNERS` 公钥验签并绑定 run/head/report/repository；`VERIFICATION_REQUIRE_ATTESTATION=true` 时 PASSED/FAILED 必须携带已验证证明。
- `merge request` 创建绑定精确快照的人类合并授权；人工批准后由人类在控制台或审批中心完成，必要时调用 `merge sync` 发布/撤销 GitHub 状态检查。
- `work *` 封装执行租约生命周期；`--token` 是 `work start` 返回的 `lease.fencingToken`。
- 所有命令输出结构化 JSON；失败时非零退出码并把错误信封打印到 stderr。

## 说明

- 消息送达是异步的：发送后需由 Dispatcher（`pnpm --filter @relayforge/engineering-backend run worker`）消费 Outbox 并写入收件方 Delivery/Inbox。
- `send` / `reply` 默认生成随机 `Idempotency-Key`；显式传入同一个 key 可安全重试。
- `upload` 与工程命令内的文件上传均走 M5 的 Artifact 预签名上传 + Finalize（客户端只拿到 staging 上传 URL，正式对象由服务端提升）。
- 带本地发送缓冲与自动重连能力的编程接口见 `@relayforge/ack-sdk` 的 `AckConnector`。
