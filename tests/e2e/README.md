# E2E Tests

端到端测试（M2+ 落地）：通过真实 HTTP 接口与数据库验证跨模块协作闭环，例如：

- 疑似问题创建 → 证据提交 → 多轮 A2A 消息 → 定性 → Patch → 验证 → 人类审批。
- DIRECT / GROUP / ANNOUNCEMENT 权限与受众控制。

M0 阶段该目录仅占位，不参与 `pnpm test`。
