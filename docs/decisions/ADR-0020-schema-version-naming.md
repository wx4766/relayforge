# ADR-0020: Schema 与版本命名约定（D-02 裁决）

- **状态：** Accepted（2026-12-27，按老汪指令执行）
- **日期：** 2026-12-27
- **决策者：** RelayForge 架构组（人类批准：2026-12-27）
- **关联文档：** `AGENTS.md` §6、`docs/architecture/05` §5/§6、`docs/architecture/04` §15、`docs/development/milestone-tracker.md`（D-02）

## 背景与问题

`AGENTS.md` §6 要求消息与事件 Schema“唯一命名空间、显式版本化（`relayforge.<domain>.<thing>.vN`）”；`05` §5 的消息信封则使用 `schema`（如 `relayforge.engineering.defect.evidence.request`）与 `schemaVersion`（如 `1.0`），且 M2 已落地内置 `ack.message.text` + `schemaVersion: "1.0"` 与 `MessageSchemaRegistry`。两处命名约定需要在 M6 领域 Schema 落地前统一，否则 Registry key、Manifest 声明与消息信封会漂移。

## 备选方案

| 方案 | 优点 | 缺点 |
|---|---|---|
| A. 信封改用带 `.vN` 的单一字符串（`schema: "...v1"`，移除 `schemaVersion`） | 与 Manifest 字面一致 | 破坏已上线的 M2 API/持久消息/OpenAPI 契约；需迁移既有 `messages` 数据 |
| B. Manifest 去掉 `.vN`，信封继续 `schema + schemaVersion` | 简单 | 与 AGENTS §6 的 `.vN` 写法不一致，需要改基线文档 |
| C. 双形式映射：信封 canonical=`schema` + `schemaVersion`；Manifest 的 `.vN` 是同一 Schema 的版本化声明简写 | 向后兼容；同时满足两处文档的精神与字面要求 | 需一份清晰映射规则与测试固定 |

**选定：方案 C。**

## 决策

1. **运行时与信封（canonical）**：
   - `schema`：点分小写、无版本后缀：`<namespace>.<thing>`（内置 ACK 用 `ack.*`，如 `ack.message.text`；领域 Pack 用 `relayforge.<domain>.<thing>`，如 `relayforge.engineering.defect.evidence.request`）。
   - `schemaVersion`：`<major>.<minor>`（初始 `1.0`）。
   - `MessageSchemaRegistry` 以 `(schema, schemaVersion)` 为唯一键；未知 Schema 仍按 `MESSAGE_UNKNOWN_SCHEMA_POLICY`（`STORE_OPAQUE`/`REJECT`）处理。
2. **Manifest / 文档声明**：`relayforge.<domain>.<thing>.vN` 是版本化声明的简写，等价于运行时 `schema = relayforge.<domain>.<thing>`、`schemaVersion = N.0`。Manifest 中 `messageSchemas` 仍使用 `.vN` 写法（与 05 §4.1 示例一致）。
3. **兼容性策略**：
   - 同一 major 内的向后兼容变更递增 minor（如 `1.0 → 1.1`），旧版本仍可注册/共存；
   - 破坏性变更递增 major（`vN → vN+1`，`schemaVersion` 从 `(N+1).0` 开始），旧版本保留至迁移窗口结束；
   - 已持久化消息的 Payload 不被覆盖（`messages` append-only 触发器与 JSON Payload 不可变）。
4. **事件类型名**：领域事件名保持无版本后缀（如 `relayforge.engineering.defect.created`，按 `doc-errata.md` #5）；事件载荷的 Schema 引用遵循第 1–3 条。
5. **测试约束**：每个 Domain Pack 注册的 Schema 必须在 Manifest、`MessageSchemaRegistry`、Schema 校验测试三者中一致；`.vN` ↔ `schemaVersion` 映射由单元测试固定（`relayforge.engineering.<thing>.vN` ⇒ `schemaVersion = N.0`）。

## 理由

不动已上线 M2 API 与持久数据；保留 `schemaVersion` 的语义化比较；让 Manifest 与文档中的 `.vN` 成为确定性的主版本简写。

## 代价与风险

- 开发者需理解两种写法是同一标识的不同呈现；缓解：Registry/Manifest 校验辅助函数统一进行映射，测试与文档示例同步。
- `schemaVersion` 若出现同 major 多 minor 并存，需要在 Registry 中区分精确版本；M6 只使用 `1.0`，后续 minor 升级由版本测试覆盖。

## 重新评估条件

- 需要引入跨域 Schema 联合解析或公共 Schema 市场（M9+）；
- 或决定彻底废除 `schemaVersion` 字段（属破坏性 API 变更，需新 ADR 与迁移计划）。

## 落地影响

- M6 领域 Schema 按 `relayforge.engineering.defect.<thing>` + `schemaVersion: 1.0` 注册，Manifest 声明写为 `relayforge.engineering.defect.<thing>.v1`。
- `MessageSchemaRegistry` 保持不变；新增领域 Schema 注册与测试。
- D-02 关闭。
