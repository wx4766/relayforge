# ADR-0006: Agent 接入采用 Outbound-first Connector

- **状态：** Accepted
- **日期：** 2026-12-26
- **决策者：** RelayForge 架构组（M0 基线）
- **关联文档：** `docs/vision/01-relayforge-product-overview-and-roadmap.md` §8、`docs/architecture/02-ack-kernel-architecture.md` §11、`docs/architecture/04-relayforge-technical-architecture.md` §7

## 背景与问题

Agent 运行在开发者/测试人员的个人电脑上，可能位于内网或 NAT 之后。平台不得依赖入站访问 Agent 设备；Connector 不承担推理，不替代 Agent Runtime。

## 备选方案

| 方案 | 优点 | 缺点 |
|---|---|---|
| Outbound-first（HTTPS 轮询必需，SSE/WebSocket 可选） | 穿透 NAT、防火墙友好；离线可恢复 | 轮询有延迟与空转成本；需要长轮询/退避调优 |
| 平台直连 Agent 回调端口 | 实时 | 依赖入站端口，个人电脑不可行（明确禁止作为基础机制） |
| 公网中继 | 可实时 | 运维与安全边界复杂，第一阶段不做 |

## 决策

- Connector 主动通过 HTTPS 连接平台：认证 → 拉取 Inbox / 任务 → 发送消息 → 上传 Artifact → 心跳 → 断线重连。
- 第一阶段**轮询为必选**；SSE/WebSocket 仅作为可选通知优化（ADR-0011）。
- Direct Callback 仅在网络可达且策略允许时作为可选增强，不是基础机制。
- 注册流程：管理员创建 Registration → 生成一次性凭证（仅返回一次、库中存哈希）→ Connector 认证 → 校验 Principal 与 Project Membership → 激活 → 心跳与任务获取 → 凭证可撤销/轮换。
- Connector 不负责推理，不持有模型凭证；本地发送缓冲仅有限容量（EPIC M3-03）。
- 运行时入口 `@relayforge/ack-adapters` 定义协议适配契约，Connector SDK 在 `@relayforge/ack-sdk` 演进。

## 理由

- 符合真实部署环境（个人电脑/NAT），不需要修改用户网络。
- 轮询以持久化 Inbox 为语义基础，与 At-least-once + 幂等天然一致。

## 代价与风险

- 通知延迟受轮询间隔影响；大量 Agent 在线时需退避与批量拉取，M8-03 基准测量。
- 长期凭证泄露风险 → 短期化、可撤销、最小权限、哈希存储，并配撤销重放测试（M1-03）。

## 重新评估条件

- 用户对亚秒级协作延迟提出硬性要求。
- 需要支持无法发起出站 HTTPS 的受限环境。

## 落地影响

- 后端提供 `/agents/me/inbox`、心跳与任务端点（M2/M3）；平台不监听/不依赖 Agent 入站端口。
- Connector 断线恢复、离线消息不丢失纳入 M3 验收与 M8 可靠性测试。
