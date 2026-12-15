# Open work — parallel lanes

Direction: distill Orca's working model, not its surface.

**one goal → a coordinator owns the run → it creates tasks and dispatches Claude/Codex workers in independent worktrees → worker events wake the coordinator → it reviews, accepts/retries and talks to the user → accepted work merges into the project.**

Keep Agent Office's differentiators: local-first, approval/evidence/handoff, zero-build UI.

**2026-12-15 定稿开发总计划（v1.71.5 后修订）：见 [docs/DEVELOPMENT_PLAN_P1_P4.md](DEVELOPMENT_PLAN_P1_P4.md)（P1 闭环做实 → P2 上生产力/单机对标 Orca → P3 全量对齐 + T3 差异化 → P4 完整产品化）；§0.1 新增入口纪律与防走偏规则，§0.2/§4 记录真实交付与 P2 剩余项；逐项差距证据见 [docs/ORCA_ORCHESTRATION_GAP.md](ORCA_ORCHESTRATION_GAP.md)。**

| Lane | Owner | Status | Scope | Acceptance |
|---|---|---|---|---|
| A. Goal → DAG (legacy board) | Claude | 1.69.0 (secondary) | Board-mode runs can turn an objective into a validated DAG; new runs default to coordinator mode | invalid deps rejected; no invented IDs; 3-task E2E; manual flow unchanged |
| B. Worktree editor | Codex | **1.69.0** | Edit and save text files in the FILES inspector | path/symlink/.git/binary/size guards; dirty-state protection; tests |
| C. Runtime tool gate | Claude | queued | Enforce `allowedTools` at the executor boundary, not only worker self-report | blocked tool never executes; ledger records blocked |
| D. Remote worker (P3-1a backend/CLI) | Codex worker | **待验收** | Paired host registry, one-time pairing/QR, pending→approved→revoked devices, 30-day scoped sessions (`read`/`supervised`/`full`), per-host project setups, `--on`/`--environment` placement, loopback LAN relay + configurable SSH command adapter, structured remote failure codes | temporary-state unit + two-bridge loopback E2E: real remote Worker, setup, events, stop proof, scope denial, revoked/offline/unreachable failures, no local fallback, recursive secret redaction in public payloads/logs; UI and cross-host gate forwarding remain separate work |
| E. Mobile approvals | unassigned | later | read-only inbox / approve on phone | no agent execution on phone |
| F. Task board UI | Codex + Claude | **1.69.0** | Coordinator thread + dynamic task board + right-hand inspector | board from real orchestration data; accept/diff works; empty state |
| G. Coordinator-driven runs | Claude | **1.70.0** | Orca model: coordinator command + token, `scripts/orchctl.py`, wake queue, coordinator thread UI, dynamic tasks, follow-up after finish, retry/stop wake-ups | zero pre-made tasks; coordinator CLI loop E2E; real Claude+Codex run; no auto-scheduler in coordinator mode |
| H. P1 coordinator reliability | Claude + Codex (dogfood) | **1.71.0** | Durable coordinator event queue + thread summary + boot recovery; request-id idempotency; finish guard + task-cancel; worker /ask long-poll + gate-create/list/resolve + board gate cards; verified stop / stop_unknown; retry attempt chain + 3-failure circuit breaker; worker-list/show; real default-worker callback channels | real Claude+Codex ask/tool/gate run; crash-recovery and ask-loop bridge tests; 352 Python tests, 44 browser pages, 3/3 S1–S9 gate |
| I. Orca-style session workspace | Claude | **1.71.1** | Three-pane session.html (runs sidebar, live transcript tool/worker/gate stream, composer/statusbar, worktree file tree); transcript endpoint; main nav + dev-session selftest | real run screenshot matches Orca-style layout; 354 Python tests, 45 browser pages, 3/3 S1–S9 gate |
| J. P2 worker follow-up/steer + task API | Claude | **1.71.4** | send follow-up/interrupt, worker-read cursor + observation, task-update/ready/brief/request-show/run-current, concurrency limit | bridge follow-up E2E; 359 Python tests, 45 browser pages, 3/3 gate |
| K. Canonical Orca workspace entry | Claude | **1.71.5** | work.html itself is the Orca-style three-pane session workspace; old kanban moved to board.html; session.html redirect; new-run modal inside workspace | screenshot of work.html + dev-session modal selftest; 359 Python tests, 45 browser pages, 3/3 gate |
| L. Coordinator chat speed + accept merge + runner heartbeat | Claude (dogfood) | **unreleased (v1.72.0 target)** | 99702f8 coordinator prompt bounds/transcript tail/poll 1.2s/待命; 3acdc3d accept auto-attempts merge into base with mergedToBase/baseMerge + clean stream-json thread fallback; 3e0df1f runner heartbeat thread prevents bridge-restart orphan of live workers | 380 Python tests OK; real dogfood runs P2-6b/P2-6c accepted and auto-merged; turn replies 6.4s |
| M. P2-6 permission modes, approval bubbling, push confirm | Claude + Codex (dogfood) | **unreleased (v1.72.0 target)** | permission_command four modes; `/approval` long-poll; gate kind/agentName/parentDispatchId/depth; push confirm=true + pushConfirmedAt; work.html permission select, gate cards, push confirmation modal | 380 Python tests; isolated real bridge+page smoke; P2-6b/P2-6c accepted and merged |
| N. P2-4 queue/steer and keep-open continuation | Codex (dogfood) | **unreleased (v1.72.0 target)** | persisted run message queue (queue/immediate/interrupt), edit/cancel/send-now, keep-open checkpoint continuation, coordinator queue recovery, orchctl queue-* commands, work.html queue panel | 664d8ed; 390 Python tests OK; browser UI checks; accepted and auto-merged into base |
| O. P2-3a model/effort, setup hook, worktree placement | Codex (dogfood) | **unreleased (v1.72.0 target)** | model/effort passed into Claude/Codex commands, setupCommand once, base-branch and existing/child worktree reuse, orchctl flags | cb65a6b; 401 Python tests OK; accepted and auto-merged into base |
| P. P2-3b readiness, agent detection, start-group, folder projects | Codex (dogfood) | **unreleased (v1.72.0 target)** | readiness probes, expanded local agent detection with capabilities, start-group batch dispatch with concurrency 4 + persisted queuedForSlot, folder-mode projects; follow-up closing folder accept status and new-agent permission constraints | 7ed9c89 + dd8353e; 416 Python tests OK; accepted and auto-merged into base |
| Q. P2-5a cross-provider handoff backend | Codex (dogfood) | **unreleased (v1.72.0 target)** | handoff.py portable handoff with 16k token budget, new instruction never truncated, omitted history preview/search/readback, provider/model switch on retry/follow-up/continue | 72c78fe; 431 Python tests OK; accepted and auto-merged into base |
| R. P2-5b handoff UI + P2-2 API completion | Codex (dogfood) | **unreleased (v1.72.0 target)** | work.html provider/model choice, handoff cards, omitted-history preview/search/locate, retry modal; task --parent, run list/current/use/show/remove --removed, --from audit; immediate new-run provider error render fix; 40-minute default worker timeout | 33c714e + 27c8ad2 + 8a4725c + d882949; 438 Python tests OK; browser test stabilized 3/3; accepted and auto-merged |
| S. P2-7 turn diff, inline review comments, whitespace/find | Codex (dogfood) | **unreleased (v1.72.0 target)** | work.html turn/uncommitted/branch/commits diff ranges, row and range review comments routed to worker/coordinator with delivery receipts, hide whitespace, find/jump, mobile drawer | c1abdfd; 443 Python tests OK; accepted and auto-merged into base |
| T. P2-8 child-agent threads & timeline | Codex (dogfood) | **v1.72.0** | work.html child thread lineage/timeline, follow-up delivery receipts, parent stop cascade with no false stopped claims, child permission cap | b10d059; 449 Python tests OK; real composite + release gate 3/3; merged into base |

## Rules for parallel work

- One lane = one branch = one worktree. No two workers edit the same file.
- Freeze interface changes (API shape, field names) before coding.
- Every lane ships tests; a screenshot is not completion.
- Main merges only after the S1–S9 gate.
- Owner reviews before merge; workers do not push to main.
