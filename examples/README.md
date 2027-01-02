# Examples

示例与参考实现（随里程碑补充）：

- `connector-cli/` — M3-03 参考 Agent Connector CLI（仅出站 HTTP：认证、Inbox 轮询、ack/process、发消息、心跳）。
- `ack-host-minimal/` — E3 最小独立 ACK Host：只依赖 ACK 公共包 + `@relayforge/it-incident-pack`，加载 IT Incident 领域包并完成核心闭环（ADR-0022）。
- Connector SDK：`packages/ack-sdk`（`AckConnector`，含本地有限缓冲与重连重放）。
- Domain Packs：`domain-packs/relayforge-engineering`、`domain-packs/it-incident`（后者已作为 `@relayforge/it-incident-pack` workspace 包发布）。
