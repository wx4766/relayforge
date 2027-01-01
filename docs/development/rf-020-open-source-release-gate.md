# RF-020 — 开源 v0.1 发布门禁

> **日期**：2027-01-01 · **阶段**：Phase 6 · **分支**：`feat/rf-020-open-source-release-gate` → `main`
> **目标**：把 v0.1.0 已验证的社区文件、许可证、SBOM/镜像签名发布流程固化为可重复执行的自动化门禁，并交付机器可读发布清单。

---

## 1. 结论

**通过。** 已有 v0.1.0 Release 工作流（run `52990331753`）真实完成多阶段镜像推送、SPDX SBOM（547 包 / 4382 关系）与 cosign keyless 签名验签。本轮把发布契约固化为 `pnpm check:release`（纳入根 `check` 链与 CI `quality` job），发布工作流新增 `cosign verify` 发布时自检与发布清单附件，`docs/releases/v0.1.0-manifest.json` 声明版本、运行时、Domain Pack、迁移分目录与门禁集合。

---

## 2. 交付物

| 文件 | 作用 |
|---|---|
| `docs/releases/v0.1.0-manifest.json` | `ack.release/v1` 发布清单：版本 `0.1.0`、Apache-2.0、ACK Core/Runtime `0.1.0`、2 个 Domain Pack、迁移分目录计数（10 + 3 = 13）、镜像/SBOM/签名/说明指针、门禁集合 |
| `scripts/check-release.mjs` | 纯 Node CLI + 可导入 `checkReleaseGate(root)`：校验社区/合规文件、发布说明、Release 工作流（OIDC / syft SBOM / cosign sign+verify / Release 附件 / CI 门禁）、发布清单与磁盘 Manifest/迁移数量一致性、`package.json` 脚本与 lockfile |
| `tests/unit/check-release.test.ts` | CLI 正常路径 + 4 类负例（缺失 SECURITY.md、版本漂移、工作流签名缺失、迁移计数漂移），临时夹具真实复制仓库资产 |
| `package.json` | 新增 `check:release`，并入 `check` 链 |
| `.github/workflows/ci.yml` | `quality` job 新增 `pnpm check:release` |
| `.github/workflows/release.yml` | 新增 `cosign verify` 发布时自检与 `docs/releases/${{ github.ref_name }}-manifest.json` 附件 |
| `docs/releases/v0.1.0.md` | 升级说明第 4 条同步 `migrate-all.mjs`，追加 v0.1.0 之后 `main` 的 RF-018/019/020 演进基线与验证证据 |

---

## 3. 门禁清单与证据

| 门禁 | 结果 |
|---|---|
| `pnpm check:release` | `[check:release] PASSED (v0.1.0, 2 domain packs, 13 migrations, 7 community files, SBOM + cosign keyless)` |
| `tests/unit/check-release.test.ts` | 2 条通过（含 4 类漂移负例） |
| 社区与法务文件 | `LICENSE`（Apache License 2.0，202 行）、`SECURITY.md`（Private Vulnerability Reporting + 3 个工作日 SLA）、`CONTRIBUTING.md`、`CODE_OF_CONDUCT.md`、`CODEOWNERS`、`.env.example`、`examples/README.md` 全部存在且非空 |
| 发布供应链 | `.github/workflows/release.yml`：`id-token: write`、`anchore/sbom-action`（SPDX JSON）、`cosign sign` + `cosign verify`（GitHub OIDC keyless）、`softprops/action-gh-release` + SBOM/manifest 附件 |
| 发布基线 | tag `v0.1.0` → `2c6d236`，Release run `52990331753` 全通过；镜像 `ghcr.io/wx4766/relayforge:0.1.0`，SBOM `relayforge-v0.1.0-sbom.spdx.json`，cosign 验签本地实测通过 |
| `pnpm test:ci` | **87 文件 / 410 条 / 0 skipped**（较 RF-019 的 86 / 408 为 **+1 文件 / +2 条**）；覆盖率 lines **93.07%**（+0.06pp）、stmts **91.71%**、funcs **97.78%**、branches **82.79%** |
| 其余静态门禁 | `format:check`、`lint`、`typecheck`、`test:arch`、`check:secrets`、`check:authz`（139 路由）、`check:api-docs`（139 操作）、`build` 全过 |

---

## 4. 版本策略与边界

- **版本口径**：`v0.1.0` 为首个可自托管发布 tag；后续 RF-018/019/020 在 `main` 上演进而不移动既有 tag，下一次公开发布按 SemVer 升至 `v0.1.1` 或 `v0.2.0` 时，需同步更新 `docs/releases/<version>.md` 与 `v<version>-manifest.json`，`check:release` 会强制版本一致性。
- **成熟度表述**：维持 `Early Preview / Internal Pilot Candidate`，不宣称 Production Ready。
- **发布验证命令**（见 `docs/releases/v0.1.0.md`）：
  ```bash
  docker pull ghcr.io/wx4766/relayforge:0.1.0
  cosign verify ghcr.io/wx4766/relayforge:0.1.0 \
    --certificate-identity-regexp '^https://github.com/wx4766/relayforge/.github/workflows/release.yml@refs/tags/' \
    --certificate-oidc-issuer https://token.actions.githubusercontent.com
  pnpm check:release
  ```
- **不在范围**：Git 签名 tag、多架构镜像、Kubernetes Helm chart、SaaS 多租户（留待 v0.2+）。
