# Security Policy

RelayForge 处理组织、项目、Agent 凭证、证据与审批等安全敏感数据。我们认真对待安全问题。

## 报告漏洞

**不要通过公开 Issue 报告安全漏洞。**

请发送邮件至安全维护者（在 `CODEOWNERS` 中列出的仓库所有者），或使用 GitHub 仓库的 **Private Vulnerability Reporting** 功能。报告请包含：

- 漏洞描述与影响范围
- 复现步骤或概念验证
- 受影响的版本 / 提交
- 建议的修复方向（如有）

我们会在 3 个工作日内确认收到，并在评估后同步处理进展。修复发布前请勿公开披露。

## 安全基线

依据 `docs/architecture/02-ack-kernel-architecture.md` §14 与 `docs/architecture/04-relayforge-technical-architecture.md` §14：

- 默认拒绝、最小权限、服务端授权（不得依赖前端隐藏）
- 短期化、可撤销凭证；数据库中仅存哈希，不落明文
- 输入校验、文件安全检查、速率限制、敏感信息保护
- 高风险操作必须经过人类 Decision 审批
- 审计记录不可随意篡改

## 明确不在范围内的报告

- 需要物理接触设备或已获取有效管理员凭证的问题
- 自动化扫描器输出且无实际可利用证明的报告
- 社会工程学攻击

## 仓库凭证规范

- 仓库内不得提交真实凭证、内部地址、个人数据或未授权第三方代码。
- 本地开发使用 `.env`（已被 `.gitignore` 忽略），仓库仅提交 `.env.example`。
- CI 中 `pnpm check:secrets` 与依赖漏洞扫描为必需门禁。
