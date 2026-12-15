# UI direction — task-first workspace (1.66)

## Reference

Primary: **Vibe Kanban** — kanban issues on the left/center, agent workspace on the right, inline diff and review; planning and review share one surface. The product is sunsetting, but its interaction model is the clearest of the comparable tools.

| Product | Model | Take |
|---|---|---|
| Vibe Kanban | Board + agent workspace | **Primary reference** |
| T3 Code | Thread-centric control plane | Keep the thread/worktree control, add task state |
| Nimbalyst | Session kanban + visual editors | Later, too heavy now |
| Conductor | One workspace per task | Clear, but closed source |
| Agor | Spatial canvas | Interesting, too novel for beginners |

## Direction

The primary surface is the work board, not the pixel office:

```
projects/sidebar | 待办 · 进行中 · 待验收 · 已完成 | selected task workspace
                 | task cards                    | chat / diff / tests / files / accept
```

Rules live in the UI:

- New task → choose Claude or Codex → create an isolated worktree.
- Status only moves `todo → running → review → done`.
- Review requires a diff and test output.
- Acceptance unlocks downstream tasks.
- Pixel office and Star Ring become secondary Live/visual tabs.

## Why

Orca feels flexible because it gives an open workspace with tools. The old Agent Office gave users fixed wizards and modals. The board keeps every task as an open workspace while making ownership, state and review explicit.

## Status

- Direction chosen (this document).
- Lane F in OPEN_WORK.md.
- Built in 1.69.0: `work.html` uses real orchestration data, auto-plans new runs and hands off to Workbench.
