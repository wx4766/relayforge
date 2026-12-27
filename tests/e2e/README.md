# E2E Tests

端到端测试（M6 起，Q-01 补课）：通过真实 HTTP 接口、真实数据库、Outbox Worker 与 Connector SDK 验证跨模块协作闭环。

- `defect-case-flow.e2e.test.ts`：疑似缺陷创建（带 RegExp 幂等键）→ 证据请求消息（领域 Schema）→ Worker 投递 → Agent SDK 轮询/ack/process → Agent 预签名上传 Artifact → 证据提交消息 → 人工挂载证据、定性 CONFIRMED → 审计可还原。

运行：需要 `TEST_DATABASE_URL`，随 `pnpm test` / `pnpm test:ci` 一并执行。
