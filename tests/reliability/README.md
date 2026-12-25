# Reliability Tests

可靠性测试（M3+ 落地，M8-02 门禁）：故障注入与恢复验证。

- Backend / Worker 崩溃后恢复
- Outbox 重复消费与幂等
- Agent 断线重连与离线消息获取
- 数据库连接中断
- Lease 过期与 Fencing Token 拒绝旧写入
- DLQ 恢复
- Artifact 上传中断

M0 阶段该目录仅占位，不参与 `pnpm test`。
