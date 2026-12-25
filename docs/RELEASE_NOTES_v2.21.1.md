## Agent Office v2.21.1

**看见 AI 团队，把事做完。** 本地优先的多 Agent 编排工作台。

### 本次更新（自 v2.21.0 → v2.21.1）

- **轮转备份纳入归档**：`retention.archive_old_logs` 候选 = 匹配 `logPatterns` 的文件 + 其数字轮转备份 `<base>.<正整数>`（`cr-x-agent.log.1` / `.log.2` …）；`.log.0` / `.log.tmp` / `.log.bak` / `.log.1.gz` 不匹配；保留/归档/校验/删除/失败安全/dry_run 语义不变；`prune_log_dir` / `rotate_log_file` 轮转规则不变。
- **实测**：本机再归档 37 个 `.log.1`（333.5 MB → 55.8 MB tar.gz）；`code/logs` 累计 507.3 MB / 478 文件 → **63.2 MB / 120 文件**（+ 日志归档 80.1 MB，净省约 364 MB）；`docs/RETENTION.md` 更新。
- **验证**：`python3 -m unittest discover -s tests` 1261 项 OK；`bash scripts/check-web.sh` 全绿（131 测试文件 / 1661 项 Vitest、lint 0 error / 0 warning、20 套真实 bridge E2E）；`release-gate` 3/3 PASS；真机 `/data/retention` dryRun/confirm + `verify_2200.cjs` + `final_sweep.sh` 全绿。证据：`docs/evidence/workbench/v2.21.1/`。
