# v2.2.0 · 好用升级 2：工作树看板筛选/搜索 + Needs You 类型筛选 + 公网入口来源标识（任务单）

> 对标 Orca「多任务一目了然、随手过滤」；v2.0.1 部署后真实数据有 50+ 工作树卡片与 11+ Needs You 项，需要快速聚焦。
> 分支 `feature/v2.2-orca-polish-2`（基线 `dev` v2.1.0），3 个前端任务文件互不重叠，可并行。

| Task | 文件 | 执行 | 白名单 | 验收 |
|---|---|---|---|---|
| T220-1 | [T220-1_worktree_filters.md](T220-1_worktree_filters.md) | Claude | `components/worktrees/*`、`worktrees.css` | `pnpm --dir web test --run src/components/worktrees` + typecheck/lint/format + `check.sh` |
| T220-2 | [T220-2_needsyou_kind_filter.md](T220-2_needsyou_kind_filter.md) | Claude | `components/needsyou/*`、`needsyou.css` | `pnpm --dir web test --run src/components/needsyou` + typecheck/lint/format + `check.sh` |
| T220-3 | [T220-3_tunnel_provider_badge.md](T220-3_tunnel_provider_badge.md) | Claude | `components/external/*`、`api/types.ts` | `pnpm --dir web test --run src/components/external` + typecheck/lint/format + `check.sh` |

Worker 不 commit/push；测试用临时数据；不联网；不改后端 / `bridge.py`。
主线程发布：全量 unittest / check-web / release-gate（3 轮）/ 合并 dev / tag v2.2.0 / 部署 / 真实走查 / 证据与 DOGFOOD_LOG。
