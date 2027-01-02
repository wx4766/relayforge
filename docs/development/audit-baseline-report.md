# RelayForge v0.1 基线复测报告（P0-01）

> **日期**：2027-01-02（UTC 2027-01-01）
> **代码基线**：`main` @ `5eac0cc4f9e954cc7d05c557ae08e6d585259a5c`（新增本计划文档 `5eac0cc`，相对复审报告审阅的源码归档已包含 PR #22 及之后提交）
> **对应复审项**：`P0-01 全量基线复测与证据校准`
> **原始日志**：`.demo/baseline/*.log`（本地保留；含 `summary.txt`、`check.log`、`test-ci.log`、`test-migration.log`、`docker-build.log`）

---

## 1. 结论

在隔离 Linux 环境中对当前 `main` 做了完整基线复测：**全部强制门禁通过，0 failed / 0 skipped**；迁移测试在独立空库通过且幂等重跑无变化；生产运行时镜像构建成功（552 MB）。本地 Docker 数据盘仅 9.8 GB（vfs 驱动），沙箱内生产 Compose 冒烟在拉起容器时因磁盘写满失败（`no space left on device`）；该部署段随后由 NAS/OLDPC 隔离部署演练补做并通过（见 `docs/development/nas-deployment-smoke-report.md`：6 容器、四探针 200、TLS、`console-smoke` 19 张截图 0 错误、备份恢复 44 表 0 差异，清理后保留 2 个卷）。

| 验收项 | 结果 | 证据 |
|---|---|---|
| 强制静态门禁 | ✅ | `pnpm check` 退出 0（format/lint/typecheck/arch/secrets/authz/api-docs/release/test） |
| 全量测试 | ✅ **87 文件 / 412 条 / 0 skipped** | `pnpm test:ci` 退出 0；`test-results/results.json` 防跳过校验通过 |
| 覆盖率 | ✅ lines **93.11%** / stmts **91.75%** / funcs **97.8%** / branches **82.84%** | `test-ci.log` 覆盖率摘要 |
| 迁移空库执行与幂等重跑 | ✅ 13 条迁移 / 51 权限 / 5 角色 / 104 授权；重跑 no-op | `pnpm test:migration` 退出 0，`Migration test PASSED` |
| 生产镜像构建 | ✅ 552 MB，镜像 ID `sha256:4e9495206dde…` | `docker build --target runtime` 退出 0，耗时 196s |
| Compose 冒烟 | ✅（NAS 补做通过；沙箱内因 9.8 GB Docker 盘写满未完成） | `docs/development/nas-deployment-smoke-report.md`：隔离栈 6 容器、四探针 200、TLS 1.2/1.3、MinIO versioning、`console-smoke` PASS（19 截图 0 错误）、备份恢复 44 表 0 差异；`compose-up.log` 记录沙箱 `no space left on device` |
| 依赖漏洞审计 | ✅ 退出 0；3 个 moderate、0 个 high/critical（门禁阈值为 high） | `check-audit.log` |
| 历史证据校准 | ✅ 复测数字与 tracker P7-0/Pilot-D 基线（87/412）一致，复审报告引用的 86/408 为更早历史基线 | 本报告 §3 |

---

## 2. 环境与时间

| 项 | 值 |
|---|---|
| 操作系统 | Linux `6.6.69-cube.guest.3.3.1.2-gb0027f4cd117` x86_64 |
| Node | v22.22.3 |
| pnpm | 12.16.1 |
| PostgreSQL | `postgres:16-alpine`（容器 `rf-baseline-pg`，映射 `127.0.0.1:55432`；镜像 digest `sha256:e7642ac3…`） |
| 测试库 | `relayforge_test`（集成/契约/安全/Eval 与全量测试）；`relayforge_migration`（迁移测试独立空库） |
| 开始 / 结束（UTC） | 2027-01-01T16:32:38Z → 2027-01-01T16:56:59Z（流水线总计约 24 分钟；另 Compose 冒烟尝试约 1 分钟） |

---

## 3. 命令与结果

| # | 命令 | 退出码 | 耗时 | 结果摘要 |
|---:|---|---:|---:|---|
| 1 | `pnpm install --frozen-lockfile` | 0 | 2s | 锁文件一致，无新增依赖解析 |
| 2 | `pnpm --filter @relayforge/engineering-backend run prisma:generate` | 0 | 5s | Prisma Client v6.19.3 生成成功 |
| 3 | `pnpm --filter @relayforge/engineering-backend run prisma:migrate:deploy`（`DATABASE_URL=TEST_DATABASE_URL`） | 0 | 4s | 13 条迁移全部应用 |
| 4 | `pnpm check`（设置 `TEST_DATABASE_URL` 避免跳过） | 0 | 629s | format/lint/typecheck/build:libs/arch/secrets/authz/api-docs/release/test 全过；测试 87 文件 / 412 条 / 0 skipped |
| 5 | `pnpm build` | 0 | 13s | workspace 各包构建成功 |
| 6 | `pnpm test:ci`（`TEST_DATABASE_URL` 指向 `relayforge_test`） | 0 | 606s | 87 文件 / 412 条 / 412 passed / 0 failed / 0 skipped；`All tests passed with no skipped cases.` |
| 7 | `pnpm test:migration`（`TEST_DATABASE_URL` 指向独立空库 `relayforge_migration`） | 0 | 5s | `Migration test PASSED`：13 迁移记录、51 权限（40 ACK + 11 Engineering）、5 系统角色、104 授权、append-only 触发器、重跑幂等 |
| 8 | `pnpm check:audit` | 0 | 1s | `3 vulnerabilities found (Severity: 3 moderate)`；`--audit-level high` 通过 |
| 9 | `docker build --target runtime -t relayforge:baseline-5eac0cc .` | 0 | 196s | 镜像 552 MB，ID `sha256:4e9495206dde59ab9779b83548133c5562c2be9f9efaee3170996638ba24bf4d` |
| 10 | `docker compose -p relayforge-baseline-smoke -f docker-compose.prod.yml -f .demo/baseline/compose.override.yml up -d --no-build` | 1 | ~68s | 拉取 `nginx`/`s3mock` 成功、Compose 配置校验通过；创建容器时 Docker 数据盘（9.8 GB vfs）写满失败；已清理本次创建的资源 |

### 3.1 覆盖率对比（与复审报告所述历史基线）

| 指标 | 复审报告引用（历史） | 本次基线（`5eac0cc`） | 判定 |
|---|---:|---:|---|
| 测试文件 | 86 | **87** | 一致于 P7-0/Pilot-D 记录 |
| 测试用例 | 408 | **412** | 0 skipped |
| Lines | 93.01% | **93.11%**（4588/4927） | 不低于历史 |
| Statements | 91.65% | **91.75%**（4819/5252） | 不低于历史 |
| Functions | 97.69% | **97.8%**（1025/1048） | 不低于历史 |
| Branches | 82.71% | **82.84%**（3163/3818） | 不低于历史 |

### 3.2 静态门禁明细（来自 `pnpm check`）

| 门禁 | 结果 |
|---|---|
| `format:check` | PASSED（Prettier 全部匹配） |
| `lint` | PASSED（ESLint） |
| `typecheck` | PASSED（workspace 全部包 + Prisma Client 生成） |
| `test:arch` | `Architecture check — scanned 221 source files, 7 rules` → PASSED |
| `check:secrets` | `scanned 509 files, 5 rules` → PASSED |
| `check:authz` | `139 controller routes, 9 public, 130 protected` → PASSED |
| `check:api-docs` | `139 operations` 最新 → PASSED |
| `check:release` | `PASSED (v0.1.0, 2 domain packs, 13 migrations, 7 community files, SBOM + cosign keyless)` |
| `build` | PASSED（随后独立 `pnpm build` 13s 再次确认） |

---

## 4. 失败与限制

1. **Compose 冒烟（环境受限，非产品失败）**：沙箱 `/var/lib/docker` 仅 9.8 GB 且使用 `vfs` 存储驱动（每层/容器完整 rootfs 副本）。基线镜像 552 MB + `postgres:16-alpine` 307 MB + `nginx` 48 MB + `s3mock` 134 MB 后，在创建应用容器时写满磁盘：
   `Error response from daemon: no space left on device`（见 `.demo/baseline/compose-up.log`）。
   - 这与既有 `docs/development/p1-5-production-compose-drill.md` §3 记录的沙箱限制一致。
   - **后续动作已完成**：`D3` NAS/OLDPC 隔离部署演练完成生产 Compose 冒烟、TLS/安全头、四个健康探针、`console-smoke`（19 张截图、0 错误）、备份恢复（44 表 0 差异）与清理留证，见 `docs/development/nas-deployment-smoke-report.md`；本报告不把沙箱内的 Compose 冒烟标为通过。
2. **依赖审计**：`pnpm audit --audit-level high` 通过，但仍有 **3 个 moderate** 漏洞；不阻塞 P0-01 门禁，进入依赖治理待办（在真实试点前评估是否可升级缓解）。
3. **环境范围**：本报告只覆盖 Linux 沙箱内的测试与镜像构建；不代表 NAS 硬件、真实 S3、真实 GitHub、真实网络边界或生产 SLA。真实试点仍需 E1–E7。
4. **原始日志位置**：`.demo/baseline/*.log` 为 gitignored 本地证据；本报告记录了全部关键数字与命令，`test-results/results.json` 为 `pnpm test:ci` 生成物。

---

## 5. 对落实计划的影响

- `A1`（全量基线）→ **VERIFIED**：可直接进入 `B/C` 与 `G` 工作流，无需先修基线。
- `A2`（部署冒烟）→ **VERIFIED**：镜像构建通过；NAS/OLDPC 隔离部署演练补做了生产 Compose 冒烟、TLS、健康探针、`console-smoke` 与备份恢复，见 `nas-deployment-smoke-report.md`。
- `A3`（证据校准）→ **已完成**：确认 tracker P7-0/Pilot-D 的 87/412 数字有效，复审报告中的 86/408 属于更早历史基线；本报告作为后续所有对比的统一基线。
- 下一步建议按计划 §4：先做 `G2/G1/G3`（告警零值预注册、可观测性支持矩阵、KPI 口径修正）与 `B1/B2`（多 Worker/Fencing），同时通过 OLDPC WorkBuddy 执行 `D3` NAS 部署演练。
