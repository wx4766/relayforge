## Summary
<!-- 完成内容概述（对应 WorkItem 编号） -->

## Changes
<!-- 修改的模块、文件和接口 -->

## Contracts
<!-- API / Schema / DB Migration 变化；无则写 None -->

## Tests
<!-- 执行的命令、结果和证据（不得只写“已通过”） -->

## Security
<!-- 权限和安全影响 -->

## Known Limitations
<!-- 未完成事项和已知风险 -->

## Follow-ups
<!-- 后续依赖或建议任务 -->

## Human Decisions Required
<!-- 需要人类确认的事项；无则写 None -->

## Checklist
- [ ] 已阅读并遵守 `AGENTS.md` 与相关 ADR
- [ ] `pnpm check` 通过
- [ ] `pnpm build` 通过
- [ ] 涉及数据库变更时 `pnpm test:migration` 通过
- [ ] 涉及 API 变更时已更新 OpenAPI 契约与契约测试
- [ ] 权限相关代码有正向与负向测试
- [ ] 未提交真实凭证、内部地址或个人数据
