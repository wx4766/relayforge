# Support Policy

RelayForge 处于 Early Preview 阶段，维护者为项目作者（[@wx4766](https://github.com/wx4766)）。本文件说明版本支持与获取帮助的方式。

## 支持的版本

| 版本 | 状态 | 安全修复 |
|---|---|---|
| 0.2.x（当前） | 受支持 | ✅ 会发布 0.2.x 补丁版本 |
| 0.1.0 | 已被 0.2.0 取代 | ❌ 不再提供修复；请升级到 0.2.0（见 `docs/releases/v0.2.0.md` 升级说明） |

- 版本号遵循 [Semantic Versioning](https://semver.org/lang/zh-CN/)；公开 API/SDK 导出面的兼容性以 `docs/releases/api-surface-v0.1.json` 基线 + `pnpm check:api-surface` 门禁为准（见 `docs/development/api-sdk-compatibility-policy.md`）。
- 修复仅进入当前受支持版本的新补丁发布；不提供长期维护分支。

## 如何获取帮助

- **缺陷与功能请求**：GitHub Issues（请使用仓库 Issue 模板）。
- **安全漏洞**：不要开公开 Issue，按 [SECURITY.md](./SECURITY.md) 私下报告（3 个工作日内确认收到）。
- **一般讨论**：GitHub Discussions（如已开启）。

## 响应预期（如实说明）

- 这是单维护者项目，支持为 **best-effort**，不提供 SLA、值班、电话或商业支持合同。
- 安全报告与阻断性缺陷（安装/启动失败、数据损坏）优先处理；其余按公开路线图（[ROADMAP.md](./ROADMAP.md)）排序。
- 提出问题时请附：版本/tag、部署方式（Compose / 本地 dev）、复现步骤、相关日志与 `preflight.json`（如适用，请先脱敏）。

## 范围边界

- 本项目不宣称已通过第三方机构审计、不宣称生产级 SLA、不宣称已在真实内网完成验证（现场证据需按内部试点流程取得）。
- 已知限制与对外口径边界见 `docs/development/intranet-pilot-start-standard.md` §5 与 `docs/releases/v0.2.0.md`「已知边界与不宣称」。
