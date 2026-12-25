# 设计文档勘误记录（M0）

状态：已修订并归档到本仓库 `docs/`。原始上传件保留在只读目录，不原地修改。

| # | 文档 | 问题 | 修订 |
|---|---|---|---|
| 1 | 01 产品总体设计与路线图 | 页眉版本为 V0.4，文末“版本说明”仍写“V0.3 将……” | 版本说明更新为 V0.4 内容并保留 V0.3 历史说明 |
| 2 | 02 ACK 内核架构 | 页眉版本为 V0.3，文末“版本说明”仍写“V0.2 将……” | 版本说明对齐为 V0.3 |
| 3 | 05 Domain Pack 扩展规范 | 3 处出现重复词 `RelayForge Engineering Pack Pack` | 统一改为 `RelayForge Engineering Pack` |
| 4 | 06 实施计划与任务分解 | §18 首批任务列出 `M1-04 跨项目越权测试基线`，但 §4 没有 EPIC M1-04 定义 | §4 新增 EPIC M1-04（范围、验收）；§18 明确为两批：M0 四项先创建，M0 验收通过后创建 M1 四项 |
| 5 | 05 Domain Pack 扩展规范 | §4.1 Manifest 示例与正文不一致：`eventSchemas` 带 `.v1` 后缀而正文事件类型不带；缺少正文提到的质疑/澄清消息 Schema；目录有 `policies/`、`migrations/` 但 Manifest 无对应声明 | Manifest 示例补充 `relayforge.engineering.defect.challenge.v1`、`clarification.v1`，事件名去掉 `.v1`，新增 `policies` 与 `migrations` 段；§6 补充事件命名与版本约定说明 |
| 6 | 04 / 05 领域表归属 | 未明确 ACK 30 张表之外领域表由谁创建与管理 | 05 新增 §3.4“领域数据表归属”：ACK Migration 只管通用表；Domain Pack 拥有领域表，通过 Manifest `migrations.namespace` 声明，ACK 通过 Domain Reference 引用且不建外键 |

## 一致性核对（修订后）

- 01 §5 能力地图、02 §15 第一阶段必须实现、04 §6 表清单、06 M0–M9 里程碑四者范围一致。
- 05 §17 验收标准与 06 M9-01/M9-02 对应。
- 状态机 `SUSPECTED → … → MERGED` 仅在 04 §11（Engineering Pack 状态机）出现，未进入 02 ACK 枚举。
