# C4 安全加固小项与依赖审计复核（2027-01-02）

对应 `docs/development/v0.1-review-action-plan.md` 任务 `C4`（D3 演练发现项的收尾）：关闭 Express `X-Powered-By` 指纹头、复核 Prisma/libssl 告警来源、评估 3 个 moderate 依赖漏洞（升级或记录风险接受）。

| 项 | 结论 | 证据 |
|---|---|---|
| `X-Powered-By: Express` | ✅ 已修复：全局关闭，响应不再带该头 | `applications/relayforge-engineering/backend/src/app.setup.ts` 对 Express 实例调用 `disable('x-powered-by')`；`tests/integration/health.integration.test.ts` 对 `/api/v1/health/live` 断言 `x-powered-by` 为 `undefined`（健康集成测试 2 条通过） |
| 3 个 moderate 漏洞 | ⚠️ 风险接受（均位于 devDependency 链，不进入生产运行时镜像） | 见 §2 |
| Prisma/libssl 告警 | ⚠️ 已定位来源；镜像侧修复方案因构建环境无 Debian 镜像网络未能验证，已回退并按后续项跟踪（不影响功能） | 见 §3 |

## 1. `X-Powered-By` 关闭

- 位置：`app.setup.ts` 的 `configureApp()`（API 与测试应用共用）。除 `x-powered-by` 外，安全头（HSTS、`X-Content-Type-Options`、`X-Frame-Options`、`Referrer-Policy`、`Permissions-Policy`）由 nginx 入口/应用继续提供，NAS 演练中已实测。
- 回归：`pnpm test:integration -- health`（或 `npx vitest run tests/integration/health.integration.test.ts`）通过；`health/live`、`health/ready`、`health/dependencies` 的 OpenAPI 契约断言保持通过。
- 生产影响：nginx 反代透传响应头时不再泄露上游框架指纹；无需改 nginx 配置（如需可在 nginx 层再加 `more_clear_headers`/`proxy_hide_header X-Powered-By` 双保险，但应用已不再产生该头）。

## 2. 依赖审计复核（`pnpm check:audit` = `pnpm audit --audit-level high`）

2027-01-02 实测命令输出：

```text
$ pnpm audit --audit-level high
3 vulnerabilities found
Severity: 3 moderate
```

门禁命令退出码 **0**（仅 moderate，无 high/critical）。3 个 moderate 详情：

| 漏洞 | 包 | 受影响范围 | 修复条件 | 依赖路径 | 运行时镜像是否包含 |
|---|---|---|---|---|---|
| `minimatch` — `mergeRows` 重复 `#mergeKeys` 计算导致编译期 CPU DoS | `minimatch` | `>=11.0.0 <11.0.25` | `>=11.0.25` | `typescript-eslint` → `@typescript-eslint/typescript-estree/parser/utils` → `minimatch` | **否**（devDependency，`pnpm deploy --prod` 不包含） |
| `minimatch` — DFA 缓存驱逐绕过导致内存滞留 | `minimatch` | `>=11.0.0 <=11.0.22` | `>=11.0.23` | 同上 | **否** |
| `@isaacs/nonrecursive-glob-match` — 固定模式 glob 的 DFA 缓存驱逐绕过 | `@isaacs/nonrecursive-glob-match` | `>=1.0.1 <=1.1.10` | `>=1.1.11` | `typescript-eslint` → `minimatch` → `@isaacs/nonrecursive-glob-match` | **否** |

**风险评估与处置（记录接受）**：

- 三条路径全部来自 **lint 工具链（`typescript-eslint` / `eslint`）**，仅在本地开发与 CI 静态检查阶段执行，不随 `Dockerfile` 的 `runtime` 阶段镜像发布（`pnpm --filter @relayforge/engineering-backend deploy --prod /out` 只打包生产依赖；运行时镜像中无 eslint/typescript-eslint）。
- 攻击面：攻击者需要能控制被 lint 的源码/文件模式并触发对应 minimatch/glob 的复杂模式；仓库代码与依赖锁文件受代码评审与 `pnpm-lock.yaml` 约束，CI 运行的是仓库自身受信任输入。判定为**低实际风险**，v0.1 接受并在 CI 保留 `pnpm check:audit`（high/critical 阻断）门禁。
- 升级路径：待上游 `typescript-eslint`/`eslint` 发布包含 `minimatch >= 11.0.25` 与 `@isaacs/nonrecursive-glob-match >= 1.1.11` 的版本后统一升级（避免用过宽 `pnpm.overrides` 跨大版本强锁引入 lint 行为差异）；升级时按常规跑 `pnpm check` 全量门禁与 CI 6 job。

## 3. Prisma libssl 告警复核

**现象**（NAS D3 演练与 P1-5 演练日志）：API/Worker 容器启动时出现

```text
prisma:warn Prisma failed to detect the libssl/openssl version to use, and is falling back to openssl-1.1.x.
```

**来源定位**：

- 生产镜像 `FROM node:22-bookworm-slim AS runtime`（`Dockerfile`）。`bookworm-slim` 提供 `libssl3` 运行库，但**不包含 `openssl` CLI**；Prisma CLI/引擎通过执行 `openssl version` 探测 OpenSSL 版本，探测失败后打印警告并回退到 `openssl-1.1.x` 引擎选择路径。
- 影响范围：仅为启动/命令时的探测提示；实际验证的所有路径均正常——13 条迁移应用、44 表读写、备份恢复、e2e 412+ 测试、浏览器冒烟；未观察到引擎加载失败或查询错误。
- 与 `pnpm audit` 的关系：无关（后者为 npm 依赖，前者为容器基础包探测）。

**修复尝试与结果（诚实记录）**：

- 方案：在 `Dockerfile` 的 `runtime` 阶段增加 `RUN apt-get update && apt-get install -y --no-install-recommends openssl && rm -rf /var/lib/apt/lists/*`，使 Prisma 能检测到 OpenSSL 3.x。
- 实测：在本次沙箱 `docker build --target runtime` 时该层因**无法连接 `deb.debian.org:80`（connection timed out）**失败（`E: Unable to locate package openssl`），`docker build` 退出码 1。为避免提交未经验证的镜像改动，已回退该变更（`Dockerfile` 未变）。
- 后续项（镜像侧）：在可访问 Debian 镜像源（或内部 apt 代理）的构建环境应用该层后重新构建镜像并跑 `docker compose` 冒烟（验证启动日志无 Prisma libssl 警告、`migrate` 退出 0、`/health/ready` 200），再更新镜像 digest；备选方案是改用自带 `openssl` 的 `node:22-bookworm`（体积明显增大，需评估）。该项不影响当前功能与试点启动，列入 M8/生产化待办。

## 4. 结论

- `X-Powered-By` 已从应用响应中移除并有回归断言；D3 报告中「nginx 透传 `X-Powered-By: Express`」的发现关闭。
- 3 个 moderate 依赖漏洞均为 lint 工具链的 devDependency，不进入生产运行时镜像；风险接受并保留 high/critical 审计门禁与后续升级路径。
- Prisma libssl 警告来源明确、功能无影响；镜像修复需可用的 Debian 包网络，已记录为后续项并在构建验证通过后再合入。
