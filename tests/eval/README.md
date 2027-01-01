# Agent Eval Packs（M8-04）

十套 Agent Eval 以 Vitest 集成测试形式落在本目录，对真实 Nest 应用、真实 PostgreSQL 与真实 `DeliveryService` 运行；它们同时是 `pnpm test:ci` 的一部分（`vitest.config.ts` 已纳入 `tests/eval/**/*.test.ts`），CI 会拒绝任何 skipped 用例。

| Pack | 文件 | 验证的 Agent 行为 |
|---|---|---|
| `collaboration` | `collaboration.eval.test.ts` | 接住证据请求、按状态机推进缺陷、留下完整审计；不得跳过调查步骤直接定性 |
| `handoff` | `handoff.eval.test.ts` | 交接携带工作项上下文与下一步；接收方在会话线程中闭环；非参与者不得读取或劫持线程 |
| `evidence` | `evidence.eval.test.ts` | 证据请求以可溯源的工件作答，工件来源/工作项/存储可回读；缺证据、未挂载工件、缺字段的提交被拒绝 |
| `decision` | `decision.eval.test.ts` | Agent 只能上报决策，不能自批；人类按权限批准/拒绝并审计；重复审批 409；自请自批被禁止 |
| `reliability` | `reliability.eval.test.ts` | 重复发送与重复 Worker 轮询保持 exactly-once；过期租约被回收后消息仍送达且无死信 |
| `security` | `security.eval.test.ts` | Agent 自提权与人类专属治理动作被拒绝并审计；消息载荷中的指令注入仅作为数据，不改变权限或决策状态 |
| `multi-agent-isolation` | `multi-agent-isolation.eval.test.ts` | 跨租户访问在项目边界被拒绝（403，审计归属目标项目）且资源级越界为 404；同项目兄弟 Agent 的会话与 Inbox 相互隔离，后加入者不回放旧消息 |
| `delivery` | `delivery.eval.test.ts` | 活跃收件人 fan-out 排除发送者；ack/process 幂等且顺序受约束；收件人在发送时冻结，后加入者不收旧消息 |
| `broadcast-audience` | `broadcast-audience.eval.test.ts` | 公告受众只解析活跃协作者（暂停 Agent 被排除）；`TEAM`/`CHANNEL_MEMBERS` 范围解析与快照冻结 |
| `it-incident` | `it-incident-pack.eval.test.ts` | **RF-018 第二领域通用性**：IT 事故检测分诊、证据不可变、缓解租约 fencing、独立人类审批门、跨团队隔离与 DLQ 恢复；零 ACK/后端/迁移改动 |

## 运行方式

```bash
# 只跑九套 Eval（需要 TEST_DATABASE_URL，已迁移的测试库）
TEST_DATABASE_URL=postgresql://relayforge:relayforge@127.0.0.1:5432/relayforge_ci \
  npx vitest run tests/eval

# 全量门禁（含覆盖率与防跳过检查）
TEST_DATABASE_URL=postgresql://relayforge:relayforge@127.0.0.1:5432/relayforge_ci \
  pnpm test:ci
```

没有 `TEST_DATABASE_URL` 时整个 `describe` 会被 Vitest 标记为 skipped，这只适用于无数据库的本地探查；CI 的 `quality` job 提供 PostgreSQL 并禁止 skipped。

## 约定与基线

- 每个用例 `beforeEach` 先 `resetDatabase` + `seedTenantFixture`/`seedTwoTenants`，再调用 `support.ts` 的 `establishCleanDeliveryBaseline(prisma, delivery)`：先把 fixture 预置消息/公告产生的 Outbox 事件排空，再清空 Inbox/Delivery 行，保证每个用例从「零投递基线」开始，计数断言不受夹具影响。
- `support.ts` 提供 `createEvalAgent`、`addProjectMember`、`createRoom`、`sendMessage`、`uploadAvailableArtifact`（真实上传票据 → 对象存储 → finalize）与 `drainWorker`（`DeliveryService.runOnce`）。
- 测试名统一以 `[pack]` 开头，便于按 pack 过滤；断言基于真实响应、数据库行与审计事件，不 mock 权限、投递或存储。
- 2027-01-01 实测（含 RF-018 IT Incident Pack 5 条）：全量 `pnpm test:ci` **84 文件 / 398 条 / 0 skipped**（覆盖率 lines 92.92% / statements 91.53% / functions 97.73% / branches 82.33%）。
