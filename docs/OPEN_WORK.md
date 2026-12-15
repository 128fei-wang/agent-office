# Open work — parallel lanes

Direction: distill Orca's working model, not its surface.

**one goal → a coordinator turns it into a DAG → Claude and Codex run in independent worktrees → inbox/gates → a human accepts or picks a result.**

Keep Agent Office's differentiators: local-first, approval/evidence/handoff, zero-build UI.

| Lane | Owner | Status | Scope | Acceptance |
|---|---|---|---|---|
| A. Goal → DAG | Claude | **1.69.0** | A run can turn its objective into a validated task DAG, then the existing scheduler dispatches it | invalid deps rejected; no invented IDs; 3-task E2E; manual flow unchanged |
| B. Worktree editor | Codex | **1.69.0** | Edit and save text files in the FILES inspector | path/symlink/.git/binary/size guards; dirty-state protection; tests |
| C. Runtime tool gate | Claude | queued | Enforce `allowedTools` at the executor boundary, not only worker self-report | blocked tool never executes; ledger records blocked |
| D. Remote worker | unassigned | later | SSH host placement for workers | explicit host + token; read-only monitoring first |
| E. Mobile approvals | unassigned | later | read-only inbox / approve on phone | no agent execution on phone |
| F. Task board UI | Codex + Claude | **1.69.0** | Vibe Kanban-style board + right-hand workspace; pixel office becomes a Live tab | board from real orchestration data; accept/diff works; empty state |

## Rules for parallel work

- One lane = one branch = one worktree. No two workers edit the same file.
- Freeze interface changes (API shape, field names) before coding.
- Every lane ships tests; a screenshot is not completion.
- Main merges only after the S1–S9 gate.
- Owner reviews before merge; workers do not push to main.
