# UI direction — Orca working model, T3 Code application, Apple design (1.70)

## Reference and what we distill

The direction is not a skin copy. We distill the working model that makes a tool fast and predictable, then dress it in an application shell that feels native.

| Product | Model | What we distill |
|---|---|---|
| **Orca** | Coordinator-owned run with workers in isolated worktrees | **Primary.** One goal → a coordinator (Claude Code) owns the run, creates tasks on demand, dispatches workers (Codex CLI), is woken by worker events, reviews diff/tests, accepts or retries, and talks to the user in a thread. No pre-generated task DAG and no auto scheduler for the default path. |
| **T3 Code** | Thread-centric control plane + worktrees + terminal/files + desktop/web/mobile | Thread is the home for a run: messages, live task cards, worktree diff/files, terminal hand-off and approvals live around the same thread; the same data works on desktop and mobile. |
| **Apple HIG** | Source-list sidebars, grouped toolbars, calm typography, one accent | **Design language.** See `docs/APPLE_UI_REDESIGN.md` for the concrete rules already shipped in 1.65. |
| Vibe Kanban | Board + agent workspace | Kept as a **secondary board mode** and task inspector for reviewing accepted/racing work; no longer the default new-run flow. |
| Nimbalyst / Conductor / Agor | Session kanban / one workspace per task / spatial canvas | Studied; too heavy or too novel for the default beginner flow. |

## Direction

The main working surface is a **coordinator thread** (`work.html`) that owns a run:

```
sidebar | run header: status · pause/resume · 合入项目          | inspector
        | 协调者线程: user ↔ coordinator messages               | selected task:
        | 动态任务流: 待办 → 进行中 → 待验收 → 已完成            | diff / tests / tools
        | composer: 给协调者发消息…                              | accept / retry / merge
```

Rules live in the product:

- New run → pick coordinator (Claude Code) and worker (Codex CLI) → the coordinator starts immediately with **zero pre-made tasks**.
- The coordinator decides the next smallest task, dispatches it in an isolated worktree, and ends its turn; worker events wake it again.
- Worker results pass diff / tests / `allowedPaths` gates; acceptance commits the work; **合入项目** integrates an accepted branch into the project.
- Tasks are created by the coordinator as needed, not planned upfront by a scheduler.
- The pixel office and Workbench remain complementary surfaces (visual office, chat/terminal/files); Workbench links to the task board with `rail-board`.

## Why we changed from 1.67

The 1.67 board auto-planned a full DAG and ran a scheduler. In real use that felt like a generic kanban board with agents, not the Orca experience the user asked for: a coordinator that dynamically decides what to do next. 1.70 keeps the board as an inspector/legacy mode and moves the default path to the Orca coordinator model.

## Status

- Direction chosen (this document).
- Coordinator runtime + CLI + thread UI shipped in 1.70.0.
- Legacy board mode and manual AI `/plan` remain available for compatibility.
