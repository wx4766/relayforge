# ADR-0021: GitHub 集成认证采用单租户 PAT（v0.1），GitHub App 留待 v0.2

- **状态：** Accepted（2026-12-31，v0.1.0 发布决策；P0-4 方案 B）
- **日期：** 2026-12-31
- **决策者：** RelayForge 架构组
- **关联文档：** `docs/development/production-deployment.md` §6.2/§7、`applications/relayforge-engineering/backend/src/patches/github/github.config.ts`、`.env.example`、`docs/development/phase4-production-readiness.md`

## 背景与问题

合并门禁（`relayforge/merge-authorization` commit status、PR 状态读取、Webhook、可选 merge API）通过 `GITHUB_TOKEN` 访问 GitHub。当前实现是**单个 Personal Access Token（PAT）/ fine-grained token**，配合 `GITHUB_ALLOWED_REPOSITORIES` 白名单。PAT 的权限范围绑定在一个人/账号上，无法按组织安装授权、无法自动轮换，也不适合多租户 SaaS。v0.1.0 发布前需要明确：是现在改造成 GitHub App，还是把定位限定清楚。

## 备选方案

| 方案 | 优点 | 缺点 |
|---|---|---|
| A. 实现 GitHub App（installation token + installation events） | 按安装授权、最小权限、短期 token 自动续期、可服务多组织 | 需要 App 注册/私钥管理/installation 回调和 OAuth 安装流程；把 v0.1 发布拖在集成流程上，测试面扩大 |
| B. 保持 PAT，明确限定「单租户自托管」并补齐最小权限与轮换流程 | 立刻可发布；现有 dogfood 链路无需重写；权限范围可审计 | 不能服务多组织 SaaS；token 生命周期靠运维轮换；权限误配风险需靠文档与白名单兜底 |
| C. 两者并存（PAT 为默认，预留 GitHub App 接口边界） | 渐进演进 | 接口抽象当前仅一层薄适配，过度设计收益有限 |

**选定：方案 B。** 在 v0.1.0 把 GitHub 集成定位为「单租户自托管的合并门禁」；仓库白名单与最小权限 token 是强制前提；GitHub App 作为 v0.2 的多租户演进项，届时以新 ADR 取代本决策。

## 决策

1. **支持范围**：v0.1 的 GitHub 集成为**单实例、单 GitHub 组织/仓库集合**的自托管部署。`GITHUB_ALLOWED_REPOSITORIES` 必须显式列出允许的 `owner/name`；未列出的仓库拒绝读取状态与发布 commit status（`403`）。
2. **Token 类型与最小权限**：使用 fine-grained PAT，仅授予目标仓库的：
   - `Contents: Read and write`（仅在使用 API merge 时需要 write；只做门禁可降为 Read）
   - `Pull requests: Read and write`（读取 PR head/base/state；如由平台调用 merge API 则需 write）
   - `Commit statuses: Read and write`
   - `Metadata: Read`
   
   禁止使用 classic PAT 的 `repo` 全量 scope 作为长期方案。
3. **存储与注入**：token 只通过 Docker secret / `<NAME>_FILE` 注入（`GITHUB_TOKEN_FILE`），不写入镜像、Compose 环境变量或仓库；日志与审计不输出 token。
4. **轮换**：按 `production-deployment.md` §6.2 执行：GitHub 端新建 token → 更新 `github_token` secret 文件 → 滚动重启 API → 撤销旧 token；建议周期 ≤ 90 天，或在人员变动/疑似泄露时立即轮换。`github_webhook_secret` 同步按需轮换。
5. **Webhook 安全**：`GITHUB_WEBHOOK_SECRET` 必须配置且非空；签名按原始请求体 HMAC-SHA256 校验，delivery id 去重；密钥不一致或验签失败一律拒绝并记录审计。
6. **失败语义**：GitHub 不可达时 `merge sync` 返回 502 并写 `merge.sync_blocked` 审计，**绝不发布 success**；PR 被外部合并时按 RF-003 记 `MERGED_UNAUTHORIZED`。
7. **演进边界（v0.2）**：引入 GitHub App 时替换 `GitHubService` 的认证提供者（安装 token 缓存/续期）与仓库选择逻辑；对上层（merge authorization / webhook）保持现有不变量与状态机不变。触发条件：需要服务第二个 GitHub 组织、需要按客户安装授权、或 PAT 轮换成本成为运维负担。

## 理由

v0.1 的目标是把已有、经真实 dogfood 验证的合并门禁以最小风险交付；PAT 在这条链路上已经过真实 GitHub（PR #1/#2 → `MERGED` + Webhook 验签）验证。把「支持范围 + 最小权限 + 轮换 + 失败语义」写清楚，比现在引入一套 OAuth 安装流程更能降低发布风险。

## 代价与风险

- 无法以同一实例服务多个互相隔离的 GitHub 组织（v0.1 明确不支持）。
- Token 过期/撤销会导致门禁同步失败：表现为 `merge.sync_blocked` 审计与 502，需运维按 runbook 轮换。
- PAT 权限仍大于按安装授权：由仓库白名单 + 只读/最小 scope 约束降低影响面；误配的 token 仍可能影响白名单内的仓库，需在 GitHub 端审计 token 使用。

## 重新评估条件

- 需要多组织/多租户交付；
- 需要按客户安装与卸载授权（GitHub App installation）；
- 安全审查要求短期凭证或禁止长期 PAT；
- 单实例内需要连接超过一个 GitHub 组织的仓库集合。

满足任一条件时，废止本 ADR 并新增 GitHub App 决策。
