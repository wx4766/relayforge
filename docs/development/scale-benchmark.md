# 规模基准（M8-03）

> 首次实测：2026-12-31 · 100 Agents 单机栈 · 原始结果见
> [`scale-benchmark-results/20261231-100-agents.md`](./scale-benchmark-results/20261231-100-agents.md)
> 与同名 `.json`（机器可读）。

## 1. 测量原则

- **先测量、后承诺**：本页只给出实测值与基于实测的瓶颈判断，不发布未经测量的吞吐承诺（对照
  `docs/roadmap/06-implementation-plan-and-engineering-backlog.md` M8-03）。
- **真实路径**：脚本对真实 API 进程、真实 Worker 进程、真实 PostgreSQL 发起 HTTP 负载，
  不使用内存 stub；正确性断言（收件人数、受众快照、公告受众排除发布者、无死信等）与延迟
  在同一轮运行中同时校验。
- **结果可复现**：`scripts/scale-benchmark.mjs` 每次运行新建项目与 Agent，输出带时间戳的
  Markdown + JSON 报告到 `.demo/benchmarks/`，并归档关键一轮到本目录。

## 2. 被测环境（2026-12-31 run）

| 项 | 值 |
|---|---|
| 主机 | 5 vCPU / 8.17 GB RAM，Linux x64（沙箱） |
| 运行时 | Node v22.22.3，API 单进程 + Worker 单进程（`WORKER_POLL_INTERVAL_MS=1000`） |
| 数据库 | PostgreSQL 16（同机容器），`max_connections=100`，Prisma 默认连接池 |
| 对象存储 | s3mock（本基准不涉及工件上传） |
| 规模参数 | `--agents 100`，请求并发 `20`（心跳与 Inbox 拉取为全量 100 并发），10 个历史会话 × 20 条消息，2 条公告 |
| 负载总量 | 10,000（群消息 fan-out）+ 2,000（多会话）+ 200（公告）= **12,200 次投递** |

## 3. 如何复现

```bash
# 1) 起依赖容器（Postgres + s3mock）
docker compose up -d postgres s3mock

# 2) 建独立基准库并迁移
docker exec relayforge-postgres psql -U relayforge -d postgres -c "CREATE DATABASE relayforge_bench"
export DATABASE_URL=postgresql://relayforge:relayforge@127.0.0.1:5432/relayforge_bench
pnpm --filter @relayforge/engineering-backend run prisma:migrate:deploy

# 3) 初始化管理员与组织（幂等 CLI；全新库执行一次）
node applications/relayforge-engineering/backend/dist/cli/bootstrap.js \
  --email bench-admin@relayforge.local --password 'RelayForge-bench-2026' \
  --org-name 'Bench Org' --org-slug bench-org

# 4) 启动 API（3100）与 Worker（另开两个终端）
PORT=3100 AUTH_JWT_SECRET=relayforge-bench-jwt-secret-0123456789abcdef \
  S3_ENDPOINT=http://localhost:9000 S3_BUCKET=relayforge-bench \
  S3_ACCESS_KEY=relayforge S3_SECRET_KEY=relayforge-dev-secret \
  S3_FORCE_PATH_STYLE=true S3_AUTO_CREATE_BUCKET=true \
  node applications/relayforge-engineering/backend/dist/main.js
# 第二个终端（同一 DATABASE_URL / AUTH_JWT_SECRET / S3_* 环境）
WORKER_POLL_INTERVAL_MS=1000 WORKER_ID=bench-worker-1 \
  node applications/relayforge-engineering/backend/dist/worker.js

# 5) 运行基准
BENCH_DATABASE_URL=$DATABASE_URL node scripts/scale-benchmark.mjs --agents 100
```

常用参数：`--agents <N>`、`--concurrency <N>`、`--conversations <N>`、
`--messages-per-conversation <N>`、`--announcements <N>`、`--out-dir <dir>`、
`--drain-timeout-ms <ms>`；脚本退出码非 0 表示存在正确性检查失败。
也可用 `pnpm bench:scale --agents 100`（需已导出 `BENCH_API_URL` / `BENCH_DATABASE_URL`）。

## 4. 实测结果（100 Agents）

### 4.1 请求路径

| 阶段 | 请求 | 错误 | p50 (ms) | p95 (ms) | p99 (ms) | 吞吐 (req/s) |
|---|---:|---:|---:|---:|---:|---:|
| 创建 Agent Principal（并发 10） | 100 | 0 | 24.31 | 36.34 | 37.78 | 382.02 |
| 加入项目成员（并发 10） | 100 | 0 | 21.90 | 32.53 | 35.43 | 427.47 |
| Agent 认证 `/agent/auth`（并发 10） | 100 | 0 | 23.01 | 46.21 | 67.50 | 371.26 |
| 并发心跳（第 1 轮，全量 100 并发） | 100 | 0 | 51.93 | 86.64 | 91.10 | 1031.31 |
| 并发心跳（第 2 轮，全量 100 并发） | 100 | 0 | 55.37 | 63.50 | 64.28 | 1412.65 |
| 会话消息发送（pool 20） | 100 | 0 | 69.79 | 99.19 | 106.47 | 268.73 |
| Agent Inbox 拉取 + 游标翻页（全量 100 并发，200 请求） | 200 | 0 | 341.07 | 432.68 | 443.06 | 266.10 |
| Inbox acknowledge（pool 20） | 100 | 0 | 80.69 | 107.53 | 110.20 | 237.53 |
| Inbox process（pool 20） | 100 | 0 | 74.82 | 89.92 | 92.42 | 258.22 |
| 多会话历史消息发送（10 会话，pool 10） | 200 | 0 | 34.29 | 42.90 | 45.49 | 288.71 |
| 多会话消息分页读取（40 页） | 40 | 0 | 18.71 | 22.62 | 26.35 | 493.84 |
| 公告发布（2 条，同步受众解析） | 2 | 0 | 35.61 | — | — | — |
| 鉴权基线 `/health/live`（无鉴权，pool 20） | 120 | 0 | 5.04 | 12.94 | 15.52 | 2834.85 |
| `channels` 列表（admin：JWT + 项目策略 + 查询） | 120 | 0 | 24.94 | 32.66 | 34.52 | 752.87 |
| `inbox` 列表 limit=1（agent：JWT + 主体 + 权限 + 查询） | 120 | 0 | 28.84 | 40.60 | 45.28 | 666.48 |
| `channels` 列表（非成员 agent：认证 + 权限拒绝 403） | 120 | 0 | 23.10 | 34.03 | 35.81 | 791.58 |

### 4.2 Dispatcher 排空

| 阶段 | 期望投递数 | 排空耗时 (ms) | 表观吞吐 (deliveries/s) | Outbox 峰值积压 | Delivery 峰值积压 |
|---|---:|---:|---:|---:|---:|
| 单会话 100 条消息 fan-out（100 × 100） | 10000 | 73007 | 136.97 | 100 | 6199 |
| 多会话 200 条历史消息（10 × 20 × 10） | 2000 | 22369 | 89.41 | 200 | 241 |
| 公告 fan-out（2 × 100） | 200 | 2039 | 98.09 | 2 | 199 |

> 排空耗时为写入完成后开始轮询、到连续两次（400ms 间隔）观测到 Outbox/Delivery 均无未完成
> 记录的时间，含 ≥800ms 轮询粒度固定开销；表观吞吐 = 期望投递数 / 排空耗时。三轮 fan-out
> 均无死信（outbox/delivery deadLetter = 0）。

### 4.3 数据库连接

`max_connections=100`；100ms 采样 1013 次；**峰值连接总数 14（14%），active 峰值 11，
idle 峰值 13，idle-in-transaction 峰值 11**。栈内实际消耗（API + Worker + 采样器）远低于
Postgres 上限，基准期间未出现连接等待或失败。

### 4.4 正确性检查（17/17 通过）

Agent 全部创建并认证；100 条群消息全部接收；每个 Agent 恰好收到其他 99 个 Agent 的 99 条
Inbox 条目；抽样 ack/process 全部成功；10 个历史会话分页读回完整 200 条；公告受众快照
= 101 名活跃项目协作者（100 Agents + 管理员），且 Inbox 增量 = 2 × 100（**投递阶段排除
发布者**）；全部 4xx/5xx = 0（拒绝路径 403 为预期）。

## 5. 瓶颈结论

1. **写入侧不是瓶颈，排空速度由单 Worker 决定。** 100 个 Agent 并发发送 100 条群消息，
   API 侧 372ms 全部接受（268 req/s）；但产生的 10,000 次 fan-out 投递在单 Worker 上排空
   用时 73 秒（约 137 deliveries/s，含轮询粒度）。原因：Worker 每周期先顺序处理最多 25 个
   Outbox 事件，再顺序处理最多 50 轮 × 25 条 Delivery（单条 Delivery 一个事务：claim +
   状态迁移 + Inbox upsert），周期之间默认等待 1000ms。
2. **全员广播/大群消息是 O(N²) 成本。** 每个 100 人会话中的每条消息都产生 100 条投递；
   100 条消息 = 10,000 条投递。当前单 Worker 在此规模下表现为：全员各发 1 条消息 →
   约 1.2 分钟排空。公告（服务端发起、1 条 → 100 投递 → 2 秒内完成）明显便宜。
3. **Agent 读路径在高并发突发下有排队但无错误。** 100 Agents 同时拉取 2 页 Inbox
   （全量并发、共 200 请求）总墙钟 752ms、p95 433ms、0 错误；正常轮询节奏
   （每 Agent 每 2–5 秒一次）下远未触及该排队水平。分页读（18.7ms p50）与心跳
   （每轮 ~1,000–1,400 req/s）均宽裕。
4. **鉴权 + 授权链路的主要成本是数据库访问，而非对称密码学或 JWT 验签。**
   相对 `/health/live`（5ms p50），受保护的 `channels` 读为 24.9ms、Agent `inbox` 读为
   28.8ms，**拒绝路径 403 为 23.1ms**（与允许路径同一量级），说明权限评估本身包含 1 次以上
   数据库查询；总增量约 +20–24ms。对于 100 Agents 的 2–5 秒轮询间隔，这不是瓶颈。
5. **数据库连接池没有压力。** 全栈连接峰值 14/100，active 峰值 11；扩到多 Worker 时先触达的
   是 `max_connections`/Worker 池，而不是 API 池。

## 6. 扩展建议（按触发条件实施，不做无测量的提前优化）

| 触发条件 | 建议措施 | 预期作用 |
|---|---|---|
| 单群 ≥ 100 人且消息突发（排空 > 30s 可接受阈值被突破） | 运行多个 Worker 实例（`WORKER_ID` 不同），或提高 Worker 单周期处理上限 / poll 频率 | 排空能力近似线性扩展；需同步评估 Postgres 连接数与租约竞争 |
| 大公告（全员广播）频繁 | 评估把 fan-out 拆为分片任务（每批 N 条 Delivery）或延迟扇出 + 拉取模型 | 降低单 Worker 长事务批处理的尾延迟 |
| Observed Inbox 拉取 p95 随在线数线性恶化 | Inbox 列表查询索引/`limit` 调优（当前默认 50，最大 100）与轮询抖动 | 降低突发排队 |
| API 实例数增加 | 明确 Prisma `connection_limit`（当前默认 `2×CPU+1`）并与 `max_connections` 对齐 | 防止连接数打满 |
| 需要承诺 SLO | 在目标硬件（独立 DB、TLS 终止、真实网络）重复本基准并记录多次运行分布 | 形成可对外引用的基线 |

## 7. 局限

- 单机同容器（API、Worker、Postgres 同一主机），无 TLS/反向代理/真实跨网络延迟；数值适合
  横向对比与瓶颈定位，不等同于生产上限。
- 5 vCPU 沙箱存在 CPU 抖动；心跳第 1/2 轮吞吐差异（1031 vs 1413 req/s）主要来自该抖动。
- 未覆盖：Artifact 大文件上传、多 Worker、真实 OTel Collector 导出开销、GitHub 外部调用。
