# 可信验证 Runner（Trusted Runner）

> 关联：`docs/development/security-hardening-round2.md`（RF-013）、`docs/development/production-deployment.md` §3.5、`scripts/trusted-runner.mjs`、`applications/relayforge-engineering/backend/src/patches/attestation.ts`

## 为什么需要它

RelayForge 的合并门禁承诺「验证可信」：一个 `PASSED` 的独立验证必须绑定补丁 head、测试报告摘要与验证运行，并且最好由**可信 Runner** 签名。

后端已有完整校验（`VERIFICATION_REQUIRE_ATTESTATION=true` 时，没有已验证证明的 `PASSED/FAILED` 一律拒绝），但此前缺少生成证明的实际组件，只能靠测试代码内联手写签名。`scripts/trusted-runner.mjs` 补齐这一环：**跑测试 → 生成 Schema 1.1 报告 → 上传为不可变工件 → Ed25519 签名 → 提交验证结果**。

生产 Compose 默认 `VERIFICATION_REQUIRE_ATTESTATION=true`（fail-closed）：未配置任何可信 Runner 公钥时，PASSED/FAILED 提交会被拒绝，直到运维完成下面的配置。

## 1. 生成 Runner 密钥

```bash
node scripts/trusted-runner.mjs keygen --out .demo/runner --issuer ci-runner
```

产出：

- `.demo/runner/runner-private.pem`（权限 0600，**保密**：放 CI secret / 受控主机，绝不提交、不打进镜像）
- `.demo/runner/runner-public.json`（issuer、公钥 base64 SPKI、可直接使用的 `VERIFICATION_TRUSTED_RUNNERS` 值）

把输出的两行配置写入 API 运行环境（生产走 `.env`/secret，例如）：

```bash
VERIFICATION_REQUIRE_ATTESTATION=true
VERIFICATION_TRUSTED_RUNNERS={"ci-runner":"<base64 DER SPKI Ed25519 public key>"}
```

> 后端对 `VERIFICATION_TRUSTED_RUNNERS` 的解析：`{"<issuer>": "<base64 DER SPKI>"}`；缺失/非法配置 = 不信任任何签发者。issuer 必须与签名 statement 的 `issuer` 完全一致。

## 2. 端到端提交（推荐）

CI 中验证某次补丁时，由**非作者**的账号（具备 `relayforge.engineering.verification.manage` 与 `merge.approve` 权限的复核人）执行：

```bash
node scripts/trusted-runner.mjs run \
  --api http://localhost:3000/api/v1 \
  --email reviewer@example.com --password "$REVIEWER_PASSWORD" \
  --project <projectId> --patch <patchId> --run <verificationRunId> \
  --head-sha <40位补丁 headSHA> \
  --repository wx4766/relayforge --workflow relayforge-ci --run-id "$CI_RUN_ID" \
  --key /run/secrets/runner-private.pem --issuer ci-runner \
  --suite "unit+integration" --cmd "pnpm vitest run tests/unit" \
  --vitest-json test-results/results.json
```

行为：

1. 执行 `--cmd`（退出码 0 → `passed`，非 0 → `failed`）；若给出 `--vitest-json`，从 Vitest JSON 报告读取 `total/passed/failed/skipped`，否则记 1 条用例。也可跳过执行，直接 `--report <Schema 1.1 报告文件>`。
2. 生成 Schema 1.1 测试报告（绑定 `verificationRunId` + `patchHeadSha`，`environment` 只含 `os` / `runtime`）。
3. 以 `relayforge.engineering.test-report` 工件类型走「创建票据 → 预签名 PUT → finalize」，最终摘要由服务端复核。
4. 用 Runner 私钥对闭合 statement（`schema/version/issuer/repository/workflow/runId/headSha/verificationRunId/reportSha256/issuedAt`）的 canonical JSON 做 Ed25519 签名。
5. 调用 `POST /projects/:projectId/patch-proposals/:patchId/verifications/:runId/complete`，携带 `reportArtifactId` 与 `attestation`；服务端验签并记录 `attestationIssuer` / `attestationVerifiedAt`。
6. 输出 JSON 摘要（`status`、`reportArtifactId`、`reportSha256`、`attestationVerifiedAt`）；`--out-dir` 可把报告与证明落盘归档。

注意：

- `--cmd` 在仓库根目录（或 `--cwd`）执行，使用当前进程环境；Runner 主机需有项目依赖。
- 报告必须满足 Schema 1.1 语义：`passed ≥ 1`、`failed = 0`、跳过比例 ≤ `VERIFICATION_MAX_SKIPPED_RATIO`（默认 0）；`FAILED` 需 `failed ≥ 1`。
- 证明默认 24 小时内有效（`RUNNER_ATTESTATION_DEFAULT_MAX_AGE_SECONDS`），签名后应尽快提交。
- 验证人不能是补丁作者（服务端 403）。

## 3. 只签名（离线/自建 CI）

已有 Schema 1.1 报告文件时，可只生成证明，再由流水线自行提交：

```bash
node scripts/trusted-runner.mjs sign \
  --key /run/secrets/runner-private.pem --issuer ci-runner \
  --repository wx4766/relayforge --workflow relayforge-ci --run-id 12345 \
  --head-sha <headSha> --run <verificationRunId> \
  --report /tmp/test-report.json --out /tmp/attestation.json
```

生成的 `attestation.json` 即 `complete` 请求中的 `attestation` 字段（`{...statement, signature}`）。

## 4. 密钥轮换与泄露处置

1. `keygen` 生成新密钥对 → 更新 `VERIFICATION_TRUSTED_RUNNERS`（可同时保留旧 issuer/新 issuer 双签过渡）→ 滚动重启 API/Worker。
2. 移除旧公钥 → 重启。
3. 私钥泄露：立即从 `VERIFICATION_TRUSTED_RUNNERS` 删除对应 issuer 并重启；撤销此前由该 issuer 签发的验证（相关补丁需重新验证）。

## 5. 验证清单

- 单元测试：`tests/unit/trusted-runner.test.ts`（keygen → sign → 服务端 `verifyRunnerAttestation` 通过；篡改 statement / report 摘要 / 未知 issuer 均拒绝）。
- 集成测试：`tests/integration/patches.integration.test.ts` 中 `verifies trusted-runner attestations and enforces the attestation policy`（强制策略下无证明 PASSED 被拒，带证明通过）。
- 生产配置：`docker-compose.prod.yml` 默认 `VERIFICATION_REQUIRE_ATTESTATION: ${VERIFICATION_REQUIRE_ATTESTATION:-true}`，并通过 `VERIFICATION_TRUSTED_RUNNERS` 传入公钥。
