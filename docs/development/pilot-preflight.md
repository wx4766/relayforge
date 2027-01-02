# 真实试点预检工具（D2，`scripts/pilot/preflight.mjs`）

`scripts/pilot/preflight.mjs` 是 Phase 7 试点启动前的 **E1–E7 外部条件只读预检**：核验 HTTPS/TLS/HSTS、对象存储（Versioning）、GitHub 凭据与部署依赖、沙箱仓库隔离、参与者结构、数据合规人工确认、Agent 出站在线状态。它只发送只读 HTTP 请求，**不创建或修改任何试点数据**，输出人读摘要与机器可读 `preflight.json`。

支持两种 profile：

- `--profile standard`（默认）：标准真实试点规则，严格证书校验，要求 GitHub 凭据 / Webhook / 沙箱仓库。
- `--profile intranet`：内网试点规则；HTTPS + HSTS 仍为必需，允许两类**显式确认并写入 `preflight.json`** 的内网差异：① 自签证书（`--tls-self-signed-ack`）；② 显式禁用 GitHub 自动回写（`--github-disabled-ack`，仅当部署报告 `github=disabled`）。标准 profile 不接受这两个 ack 参数。

## 1. 用法

```bash
# 标准 profile
node scripts/pilot/preflight.mjs \
  --base-url https://pilot.example.com/api/v1 \
  --api-token "$PILOT_PREFLIGHT_TOKEN" \
  --repo <sandbox-owner>/<sandbox-repo> \
  --project <project-uuid> \
  --out docs/development/pilot/preflight.json

# 内网 profile（自签证书 / 禁用 GitHub 时需显式 ack）
GITHUB_TOKEN=... GITHUB_WEBHOOK_SECRET=... PILOT_REPO=<sandbox-owner>/<sandbox-repo> \
CONSOLE_BASE_URL=https://pilot.intra.local \
node scripts/pilot/preflight.mjs --profile intranet \
  --base-url https://pilot.intra.local/api/v1 \
  --api-token "$PILOT_PREFLIGHT_TOKEN" \
  --repo <sandbox-owner>/<sandbox-repo> \
  --project <project-uuid> \
  --sandbox-ack --compliance-ack \
  --tls-self-signed-ack [--github-disabled-ack] \
  --out docs/development/pilot/preflight.json

# 人工确认项（由责任人明确确认后才传入）
#   --sandbox-ack      已确认 E4 沙箱仓库访问控制/分支保护与参与者白名单
#   --compliance-ack   已确认 E6 仅使用合成/脱敏数据，无生产数据与客户信息
```

| 参数 | 说明 |
|---|---|
| `--base-url` 或 `PILOT_BASE_URL` | 必填，`https://` API 根（**必须 HTTPS**） |
| `--api-token` 或 `PILOT_PREFLIGHT_TOKEN` | 必填，只读探测用令牌；写入证据 JSON 时不会回显 |
| `--repo` 或 `PILOT_REPO` | 沙箱仓库 `owner/name`；不得等于生产仓库 `wx4766/relayforge` |
| `--project` 或 `PILOT_PROJECT_ID` | 项目 UUID；提供后读取 `/projects/:id/members` 与 `/projects/:id/agents`（E5/E7），缺省时这两项为 `MANUAL` |
| `--profile` | `standard`（默认）或 `intranet`；其他值退出码 2 |
| `--out <path>` | 输出 `preflight.json`（`schemaVersion: "1.1"`，含 `profile`、`tlsPolicy`、`intranet` 确认标记） |
| `--sandbox-ack` | 声明人类已人工确认 E4 沙箱仓库隔离/访问控制与白名单 |
| `--compliance-ack` | 声明人类已确认 E6 数据合规 |
| `--allow-self-signed-local-dry-run` | **仅本地 dry-run** 放宽 TLS 校验并在报告中标记；真实试点禁止使用 |
| `--tls-self-signed-ack` | 仅 `intranet` profile：显式接受内网自签证书（仍要求 HTTPS + HSTS + `/health/ready` 200） |
| `--github-disabled-ack` | 仅 `intranet` profile：显式确认不启用 GitHub 集成（部署必须报告 `github=disabled`，不自动合并/不回写 commit status） |

退出码：`0` = 无 FAIL（但 `MANUAL` 项未确认前仍不得启动试点）；`1` = 至少一个 FAIL；`2` = 参数错误（非 HTTPS、缺 token、非法 profile、standard 传内网 ack）。摘要包含 `summary.pass/manual/fail/readyToStart`。

## 2. E1–E7 判定规则、字段与权限边界

| 项 | 判定（纯函数在 `scripts/pilot/preflight-core.mjs`，可单测） | 字段/权限边界 |
|---|---|---|
| **E1** 主机/域名/TLS/HSTS | `GET {base}/health/ready` 返回 200 且响应头含 `Strict-Transport-Security`；默认严格校验证书（`rejectUnauthorized: true`） | 不需要令牌；`--allow-self-signed-local-dry-run` 时 `evidence.tlsPolicy` 标记 `self-signed allowed for local dry run only` |
| **E2** 真实 S3（Versioning） | `GET {base}/health/dependencies` → `dependencies.objectStorage.status` 为 `ok`/`healthy` 且 `versioning === "Enabled"` | 只读探针；对象存储的访问密钥不进入预检参数/输出 |
| **E3** GitHub 凭据/Webhook/沙箱仓库 | 标准：环境变量 `GITHUB_TOKEN`、`GITHUB_WEBHOOK_SECRET`、`PILOT_REPO`、`CONSOLE_BASE_URL` 均已设置（只报告是否存在，不记录值）**且** `/health/dependencies` 报告 `dependencies.github.status === "ok"`；输出 `webhookEndpoint = {CONSOLE_BASE_URL.origin}/api/v1/integrations/github/webhook`。内网 profile：额外允许 `--github-disabled-ack`，仅当部署报告 `github === "disabled"` 时为 PASS 并记录 `mode=disabled`、`manualMergeAcknowledged=true`；若部署仍为 `ok/error` 则 FAIL。任一标准环境变量缺失或部署 `github=disabled/error` 即 FAIL/MANUAL | 不校验 GitHub App 实际安装权限/公网可达性；这些需人工在 GitHub 侧确认。disabled 模式下不发布 commit status、不自动合并，合并需人工在沙箱仓库执行并留痕，**不得宣称自动合并闭环** |
| **E4** 受控沙箱仓库 | 必须提供 `--repo` 且不等于生产仓库 `wx4766/relayforge`；`--sandbox-ack` 缺失时为 `MANUAL`，提供并通过为 `PASS`，未提供仓库或指向生产仓库为 `FAIL`；内网 profile 下语义为「与生产隔离、受控写入」，仍要求 `--sandbox-ack` | 脚本无法读取仓库访问控制/白名单配置，`--sandbox-ack` 只是人类确认的留痕，不是自动核验 |
| **E5** 参与者（2–5 人类 / 2–4 异构 Agent） | 读取 `/projects/:id/members` 与 `/projects/:id/agents`（使用提供令牌，需组织/项目管理员可读权限）；人类 = `principal.kind === "HUMAN"` 且 `status !== "REVOKED"`、`principal.status === "ACTIVE"` 的成员数在 2–5；Actor = 非人类且 `status === "ACTIVE"` 的 Agent 数在 2–4，且不同 `runtimeType` 至少 2 种 | 令牌权限不足导致读取失败为 `FAIL`（不是 `MANUAL`）；令牌应使用只读/临时管理员，勿使用长期主管理员凭据 |
| **E6** 数据合规确认 | 仅由 `--compliance-ack` 决定：未提供为 `MANUAL`，提供为 `PASS` 并在 `evidence.humanAcknowledged=true` 留痕 | 脚本不会、也无法验证数据是否真的合成/脱敏；责任人需在试点计划 §3 留痕 |
| **E7** Agent 出站运行环境与心跳 | 读取 `/projects/:id/agents`；`status === "ACTIVE"` 的非人类 Agent 数量 ≥ 2 且其 `presence.online === true` 的比例为全部在线（在线判定沿用 API `heartbeatIntervalSeconds × 2` 窗口） | 脚本仅通过 API 读 presence，不登录 Agent 主机，**不检测入站监听端口**；"仅出站轮询、无监听端口"需人工确认（Pilot-D 记录 3 个 Agent 均只做出站轮询） |

## 3. 本地模拟环境 dry-run 记录（2027-01-02）

为验证脚本能与真实 HTTPS/鉴权响应配合运行（而非仅单测），在沙箱内用自签证书启动本地 HTTPS 模拟服务（`https://127.0.0.1:18443`），返回与生产同形的：
`/api/v1/health/ready`（200 + HSTS）、`/api/v1/health/dependencies`（objectStorage ok/versioning Enabled、github ok）、`/api/v1/projects/proj-dry/members`（3 个 ACTIVE 人类）、`/api/v1/projects/proj-dry/agents`（3 个 ACTIVE Agent，runtime 分别为 node-cli / python-stdlib / typescript-sdk，均 online）。以模拟凭据调用：

```bash
GITHUB_TOKEN=dry-run-token GITHUB_WEBHOOK_SECRET=dry-run-secret \
PILOT_REPO=wx4766/relayforge-sandbox CONSOLE_BASE_URL=https://127.0.0.1:18443 \
node scripts/pilot/preflight.mjs \
  --base-url https://127.0.0.1:18443/api/v1 --api-token dry-run-token \
  --repo wx4766/relayforge-sandbox --project proj-dry \
  --sandbox-ack --compliance-ack --allow-self-signed-local-dry-run \
  --out /tmp/rf-preflight-dry/preflight.json
```

结果（exit code 0）：

```text
[PASS] E1 主机 / 域名 / TLS / HSTS — HTTPS https://127.0.0.1:18443 可达，状态码 200，HSTS 已启用
[PASS] E2 真实 S3 兼容对象存储（Versioning） — 对象存储 health=ok 且 versioning=Enabled
[PASS] E3 GitHub 接入凭据 / 公网 Webhook / 沙箱仓库 — 凭据已配置且 /health/dependencies 报告 github=ok；目标仓库 wx4766/relayforge-sandbox
[PASS] E4 受控沙箱仓库（与生产代码隔离、开启分支保护） — 目标为独立仓库 wx4766/relayforge-sandbox；已由执行者确认分支保护与参与者白名单（--sandbox-ack）
[PASS] E6 数据合规确认（仅沙箱仓库与合成/脱敏数据） — 已由执行者以 --compliance-ack 声明；仍需责任人在试点计划 §3 留痕确认
[PASS] E5 参与者（2–5 人类 / 2–4 异构 Agent） — 人类=3，Agent=3，Runtime=node-cli / python-stdlib / typescript-sdk
[PASS] E7 Agent 出站运行环境与心跳 — 在线 Agent=3/3（在线窗口 = 心跳间隔 × 2）；运行时应仅出站轮询，无入站监听端口
Summary: pass=7, manual=0, fail=0, readyToStart=true
```

**边界声明**：这是一次**模拟端点** dry-run，只证明脚本行为与字段契约；**不**代表任何真实外部条件已满足，也不改变 `pilot-readiness-checklist.md` 的 E1–E7 状态。

## 3.1 内网 profile 本地等价演练（2027-01-02）

在完成本轮 Pilot-D 复跑的本地生产栈（生产构建 + 生产 nginx TLS 自签 + s3mock Versioning + GitHub 桩 + 3 名人类/3 个异构 Agent）上执行：

```bash
GITHUB_TOKEN=rehearsal-token GITHUB_WEBHOOK_SECRET=rehearsal-secret \
PILOT_REPO=pilot-sandbox/relayforge-checkout CONSOLE_BASE_URL=https://127.0.0.1:5443 \
node scripts/pilot/preflight.mjs --profile intranet \
  --base-url https://127.0.0.1:5443/api/v1 --api-token "$LEAD_TOKEN" \
  --repo pilot-sandbox/relayforge-checkout --project "$PROJECT_ID" \
  --sandbox-ack --compliance-ack --tls-self-signed-ack \
  --out docs/development/pilot/intranet-preflight-rehearsal.json
```

结果（exit 0，`schemaVersion: 1.1`，`tlsPolicy: self-signed accepted for intranet pilot (explicit --tls-self-signed-ack)`）：

```text
[PASS] E1 主机 / 域名 / TLS / HSTS — HTTPS https://127.0.0.1:5443 可达，状态码 200，HSTS 已启用
[PASS] E2 真实 S3 兼容对象存储（Versioning） — 对象存储 health=ok 且 versioning=Enabled
[PASS] E3 GitHub 接入凭据 / 公网 Webhook / 沙箱仓库 — 凭据已配置且 /health/dependencies 报告 github=ok；目标仓库 pilot-sandbox/relayforge-checkout
[PASS] E4 受控沙箱仓库（与生产隔离、受控写入） — 目标为独立沙箱仓库 pilot-sandbox/relayforge-checkout；已由执行者确认访问控制与参与者白名单（--sandbox-ack）
[PASS] E6 数据合规确认 — 已由执行者以 --compliance-ack 声明
[PASS] E5 参与者 — 人类=3，Agent=3，Runtime=node-cli / python-stdlib / typescript-sdk
[PASS] E7 Agent 出站运行环境与心跳 — 在线 Agent=3/3；运行时应仅出站轮询，无入站监听端口
Summary: pass=7, manual=0, fail=0, readyToStart=true
```

负向对照（均 `readyToStart=false`）：

- `--profile standard` 指向同一自签端点：`E1 FAIL（self-signed certificate）`，其余 HTTPS 请求失败（`pass=2/fail=5`）；
- `--profile intranet --github-disabled-ack` 指向仍启用 GitHub 的部署：`E3 FAIL（--github-disabled-ack 仅在部署报告 github=disabled 时有效，当前 github=ok）`（`pass=6/fail=1`）。

**边界声明**：该演练是本地等价环境，不是公司内网现场；S1–S6 现场条件仍须由责任人在目标主机上重跑并归档 `preflight.json`。

## 4. 单元测试

`tests/unit/preflight.test.ts`（9 条）覆盖纯函数 `evaluateE1`–`evaluateE7`、`normalizeList`、`summarize`：

- E1：200+HSTS 通过；缺 HSTS / TLS 错误失败；记录默认 TLS 策略与内网自签策略标签。
- E2：`dependencies.objectStorage` 形式、`ok`/`healthy` 与 `versioning=Enabled`；缺 versioning/非 200 失败。
- E3：缺环境变量为 `MANUAL` 并列出缺失键；凭据齐全但 `github!=ok` 为 `FAIL`；`github=ok` 为 `PASS` 且 webhook endpoint 规范；内网 profile 在 `github=disabled` 时需 `--github-disabled-ack` 才 PASS、部署 `github=ok` 时带 ack 反而 FAIL、standard profile 不接受该捷径。
- E4：生产仓库或空仓库 `FAIL`；独立仓库无 ack 为 `MANUAL`；有 ack 为 `PASS`；内网 profile 文案与语义。
- E5：人数/Agent 数/runtime 种类边界（含 REVOKED 排除、2–4 runtime 等）。
- E6：仅 `--compliance-ack` 控制 MANUAL/PASS。
- E7：至少 2 个 ACTIVE Agent 且全部在线才 PASS；任一离线 `FAIL`；读取错误 `FAIL`。
- summarize：pass/manual/fail 与 `readyToStart`（仅 fail=0 且 manual=0 为 true）。

## 5. 试点启动前的使用要求

1. 标准 profile 使用**严格证书校验**（不要带 `--allow-self-signed-local-dry-run`），域名受信任证书与 HSTS 必须由入口 nginx/网关真实提供；内网 profile 若使用自签证书，必须由责任人确认并传 `--tls-self-signed-ack`，且记录在 `preflight.json.tlsPolicy`。
2. 先运行预检并归档 `preflight.json`（与 `pilot-readiness-checklist.md` 的责任人确认一并保存）；**存在 FAIL 不得启动**；`MANUAL` 项必须由责任人确认 `--sandbox-ack` / `--compliance-ack`（以及内网 ack）并留痕。
3. E3/E4/E6/E7 的人工确认（GitHub 接入模式或人工合并流程、沙箱仓库访问控制与白名单、数据合规、Agent 仅出站）需与责任矩阵（任务 `D1`）一致。
4. 与试点同样只读的预检在每次外部条件变更（域名/证书、GitHub 模式、参与者、Agent 运行时）后重跑。
5. 内网试点启动标准与执行步骤见 `intranet-pilot-start-standard.md` 与 `pilot-execution-handbook.md`。
