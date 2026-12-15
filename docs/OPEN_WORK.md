# Open work — parallel lanes

Direction: distill Orca's working model, not its surface.

**one goal → a coordinator owns the run → it creates tasks and dispatches Claude/Codex workers in independent worktrees → worker events wake the coordinator → it reviews, accepts/retries and talks to the user → accepted work merges into the project.**

Keep Agent Office's differentiators: local-first, approval/evidence/handoff, zero-build UI.

**2026-12-15 定稿开发总计划：见 [docs/DEVELOPMENT_PLAN_P1_P4.md](DEVELOPMENT_PLAN_P1_P4.md)（P1 闭环做实 → P2 上生产力/单机对标 Orca → P3 全量对齐 + T3 差异化 → P4 完整产品化）；逐项差距证据见 [docs/ORCA_ORCHESTRATION_GAP.md](ORCA_ORCHESTRATION_GAP.md)。**

| Lane | Owner | Status | Scope | Acceptance |
|---|---|---|---|---|
| A. Goal → DAG (legacy board) | Claude | 1.69.0 (secondary) | Board-mode runs can turn an objective into a validated DAG; new runs default to coordinator mode | invalid deps rejected; no invented IDs; 3-task E2E; manual flow unchanged |
| B. Worktree editor | Codex | **1.69.0** | Edit and save text files in the FILES inspector | path/symlink/.git/binary/size guards; dirty-state protection; tests |
| C. Runtime tool gate | Claude | queued | Enforce `allowedTools` at the executor boundary, not only worker self-report | blocked tool never executes; ledger records blocked |
| D. Remote worker | unassigned | later | SSH host placement for workers | explicit host + token; read-only monitoring first |
| E. Mobile approvals | unassigned | later | read-only inbox / approve on phone | no agent execution on phone |
| F. Task board UI | Codex + Claude | **1.69.0** | Coordinator thread + dynamic task board + right-hand inspector | board from real orchestration data; accept/diff works; empty state |
| G. Coordinator-driven runs | Claude | **1.70.0** | Orca model: coordinator command + token, `scripts/orchctl.py`, wake queue, coordinator thread UI, dynamic tasks, follow-up after finish, retry/stop wake-ups | zero pre-made tasks; coordinator CLI loop E2E; real Claude+Codex run; no auto-scheduler in coordinator mode |

## Rules for parallel work

- One lane = one branch = one worktree. No two workers edit the same file.
- Freeze interface changes (API shape, field names) before coding.
- Every lane ships tests; a screenshot is not completion.
- Main merges only after the S1–S9 gate.
- Owner reviews before merge; workers do not push to main.
