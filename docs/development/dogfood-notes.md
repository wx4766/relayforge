# Dogfood 记录模板与首轮观察（Phase 2 · D-03）

> 目的：用真实操作记录摩擦点，据此裁剪 M7 范围（避免在没人用之前猜需求）。
> 每轮 dogfood 追加一节；每条记录包含：场景、摩擦点、严重度（P1/P2/P3）、归属（Phase 2 修复 / M7 / M8 / 不做）。

## 模板

```markdown
### Round N — YYYY-MM-DD（操作者 / 设备 / 时长）

| # | 场景 / 做了什么 | 摩擦点 | 级别 | 归属 |
|---|---|---|---|---|
| 1 |  |  |  |  |
```

## Round 1 — 2026-12-27（构建控制台 + 浏览器实测 + 演示脚本走查）

操作方式：实现 3 页面最小控制台并用 Playwright 驱动真实 Chromium 走完黄金路径（`scripts/console-smoke.mjs`），同步用 `examples/connector-cli` 的 `serve` 模拟真实 Agent 轮询；期间观察到的真实摩擦点如下。

| # | 场景 | 摩擦点 | 级别 | 归属 |
|---|---|---|---|---|
| 1 | 审批中心：管理员创建审批请求后想立即通过 | 被 `SELF_APPROVAL_FORBIDDEN` 拒绝，第一版演示脚本与冒烟脚本都因此失败（403） | P1 | **本轮已缓解**：控制台在“发起人 == 当前用户”时禁用按钮并展示职责分离提示；演示种子改为由 Agent 发起审批请求（更贴近真实场景）。真正解决需“第二个可用人类账号 / 邀请成员”入口（见 #2） |
| 2 | 空组织登录控制台 | 没有创建项目/邀请人类成员/建 GROUP 会话的界面，只能运行 `pnpm demo:seed` 或 curl；空状态只给命令行提示 | P1 | Phase 2 后续（最小“项目 / 成员 / 会话创建”或引导页）；M7 前 |
| 3 | 发出证据请求后等待 Agent 回复 | 消息与“可挂载 Artifact”列表不会自动更新，必须手动点「刷新消息」/「刷新」；Agent 回复后新 Artifact 不自动出现在挂载下拉框 | P1 | M8（SSE/WebSocket 推送）；短期可用 5–10s 轮询缓解（P3 优化项） |
| 4 | 详情页编辑描述 | `description` 一旦填写无法清空（DTO 只允许非空更新），控制台只能“留空即不改”，无清空语义 | P2 | M7 / 小 API 变更（允许 `description: null` 或显式清空字段） |
| 5 | 记录定性前后 | 控制台只嵌入了 `evidence.request` 的发送入口；`challenge` / `clarification` / `verdict.proposed` / `suspected` 等领域消息仍只能靠 API/CLI 发送，多轮讨论体验不完整 | P2 | M7（协作消息面板扩展） |
| 6 | 审批列表多次演示后 | 列表展示全部历史（无分页/搜索），重复种子产生多条同名“合并授权：…”请求；列表项只有标题+资源短 ID，未显示发起人与关联缺陷标题（详情里有） | P2 | M8（列表分页与检索）；M7 可加发起人/缺陷标题到列表项 |
| 7 | 同一浏览器新标签页打开控制台 | 会话存 `sessionStorage`，新标签页需重新登录（演示无妨，真实使用偏烦） | P3 | 视需要改为 `localStorage` + 过期策略或提供“记住此设备” |
| 8 | 上传证据失败时 | 若浏览器无法直连 `S3_ENDPOINT`（远程部署用了 localhost），控制台只提示“对象存储上传失败（HTTP/无法连接）”，不指出是端点可达性问题 | P3 | Phase 2 文档（`console-demo-plan.md` §7 已写明部署要求）；后续在健康检查中暴露存储连通性 |
| 9 | 审计时间线 | metadata 直接拼接为一行文本，长 JSON（如证据 ID 列表）会把关键字段挤到后面，扫读效率一般 | P3 | M7 控制台优化（结构化 key-value 折叠） |

**结论**：控制台最小闭环已可演示，但“多人协作 / 实时刷新 / 完整领域消息入口”是下一步最真实的三个摩擦点；M7 设计时应带入这些输入（尤其 #1、#2、#3），而不是先做 Git Provider 自动合并。

## Round 2 — 2026-12-28（M7 真实 GitHub 仓库 dogfood）

环境：真实 GitHub 沙箱仓库 `wx4766/relayforge-dogfood`（public，PR #1，分支保护 `main` 要求 required status check `relayforge/merge-authorization` 且 `enforce_admins=true`）；RelayForge 后端以真实 Nest 应用 + 临时 PostgreSQL 16 + 内存对象存储运行（补丁与测试报告字节经存储接口注入，GitHub API 为真实公网调用）。

| # | 场景 | 结果 |
|---|---|---|
| 1 | 疑似缺陷 → 证据 → 定性 `CONFIRMED` → 补丁提案（PR #1，head `ec154db…`） | ✅ 创建/审计/权限全部通过 |
| 2 | 独立验证：成员（非补丁作者 Agent）提交结构化测试报告 JSON（`patchHeadSha=head`、3/3 passed） | ✅ 服务端校验并记录 `PASSED`，绑定 `headSha` |
| 3 | 合并授权：成员发起（snapshotHash `5dd44f73…`），管理员批准（自批仍被拒） | ✅ 快照绑定 + 职责分离 |
| 4 | **负向门禁**：审批前检查 PR `mergeable_state=blocked`，调用 GitHub merge API | ✅ 返回 **HTTP 405**，PR 保持 open/未合并 |
| 5 | 批准后 `sync`：向精确 head SHA 发布 commit status | ✅ `relayforge/merge-authorization = success`（description `Merge authorized by decision 89b975b6`） |
| 6 | GitHub merge API 合并 PR | ✅ HTTP 200，merge commit `7060ba9b…` |
| 7 | 真实 merge 事实经 HMAC 签名 webhook 投递 | ✅ 补丁置 `MERGED` + `mergedAt`，审计含 `mergeCommitSha` / `approvedDecisionId` |

**摩擦点 / 限制**：① GitHub 免费账号的私有仓库不能启用分支保护（403 要求 Pro 或 public），dogfood 沙箱改为 public；② 对象存储本轮使用内存驱动（真实 S3 预签名上传待 M8 生产部署验证）；③ 公网 Webhook 回调未穿透本地环境，使用 `sync` 拉取真实 PR + 对真实 merge 事实手工签名投递验证处理器。
