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
```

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
```

## 说明

- 消息送达是异步的：发送后需由 Dispatcher（`pnpm --filter @relayforge/engineering-backend run worker`）消费 Outbox 并写入收件方 Delivery/Inbox。
- `send` / `reply` 默认生成随机 `Idempotency-Key`；显式传入同一个 key 可安全重试。
- Artifact 二进制上传依赖 M5 的 Artifact API，本 CLI 在 M5 落地后接入。
- 带本地发送缓冲与自动重连能力的编程接口见 `@relayforge/ack-sdk` 的 `AckConnector`。
