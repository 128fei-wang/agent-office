<p align="center">
  <img src="assets/brand/agent-office-logo.png" alt="Agent Office: see the AI team and ship the work" width="560">
</p>

# Agent Office

**Product docs:** [中文](README.md) · [Quick start](#quick-start) · [Usage guide](docs/GUIDE.md) · [External agent pairing](docs/PAIRING.md) · [Model APIs](docs/PROVIDERS.md) · [Code workspace](docs/CODE_WORKSPACE.md) · [Multi-agent orchestration](docs/ORCHESTRATION.md) · [Mission Control](docs/MISSIONS.md) · [One-person company](docs/COMPANY_OS.md) · [Workbench](docs/WORKBENCH.md) · [MCP](docs/MCP.md) · [Delivery verification](docs/VERIFICATION.md) · [Roadmap](docs/ROADMAP.md)

**Implementation and verification:** [Architecture](docs/ARCHITECTURE.md) · [Default entry switch](docs/ENTRY_SWITCH.md) · [Session Host](docs/SESSION_HOST.md) · [Agent sessions](docs/AGENT_SESSIONS.md) · [Project config](docs/PROJECT_CONFIG.md) · [Checkpoints](docs/CHECKPOINTS.md) · [Run Goals](docs/RUN_GOALS.md) · [Data validation](docs/DATA_VALIDATION.md) · [Run event stream](docs/EVENT_STREAM.md) · [Multi-repo Task Folder](docs/MULTI_REPO.md) · [Durable Workflows](docs/WORKFLOWS.md) · [Workbench in workspace](docs/WORKBENCH_IN_WORKSPACE.md) · [GitHub Issues](docs/GITHUB_ISSUES.md) · [Web parity audit](docs/WEB_PARITY_AUDIT.md)

![License: MIT](https://img.shields.io/badge/license-MIT-green.svg)
![React 18 + TypeScript](https://img.shields.io/badge/React_18-TypeScript-149eca.svg)
![Vite 6](https://img.shields.io/badge/Vite-6-646cff.svg)
![pnpm](https://img.shields.io/badge/package_manager-pnpm-f69220.svg)
![Python](https://img.shields.io/badge/python-3.9%2B-blue.svg)
![PRs welcome](https://img.shields.io/badge/PRs-welcome-ff69b4.svg)
![Version](https://img.shields.io/badge/version-2.28.0-55d6c2.svg)

> **See the AI team. Ship the work.**<br>
> Who's on it · How far · What shipped.

<p align="center">
  <a href="https://128fei-wang.github.io/agent-office/docs/media/agent-office-10s.mp4?v=2">
    <img src="docs/media/agent-office-10s-poster.jpg?v=2" alt="Agent Office 10-second promo with sound" width="720">
  </a>
</p>

<p align="center">
  <a href="https://128fei-wang.github.io/agent-office/docs/media/agent-office-10s.mp4?v=2">Watch the 10-second promo with original music (recorded for v1.72.0)</a>
</p>

Agent Office is a local-first multi-agent orchestration workbench. A coordinator breaks down work, dispatches workers and reviews results, while workers make real changes in isolated worktrees. You can follow the session stream, answer gates and questions, review diffs, and complete the review, commit, push and PR-creation loop.

The default `/` entry is the **React 18 + TypeScript + Vite 6 + pnpm + Zustand** workspace in `web/`. `pnpm build` produces `web/dist/`; `serve.py` serves it at `/` and injects the browser session, bridge URL and version. The backend is implemented with the **Python 3.9 standard library**, including `bridge.py`, `orchestration.py`, `session_host.py`, `runner.py`, `code_workspace.py`, `health_check.py`, `checkpoints.py`, `run_stream.py`, `multi_repo.py` and related modules.

The traditional zero-build demo pages remain available, including the pixel office, Trace Lab, Mission Control, Workbench and Star Ring. They still serve as legacy entries, bookmarks, compatibility pages and local simulations. The main product, however, requires installing dependencies and building the React workspace as described below; "zero build" is no longer an accurate description of the default entry.

## Recent updates (v1.93 → v2.28.0)

- **Governance phase 3 · archive & trends (v2.28.0)**: stale pending-approval runs stop growing disk forever — their logs (7-day default) and worktrees (14-day default, excluding node_modules / dist / .git and other generated files) are packed into `archive/*.tar.gz`; originals are removed only after the archive is reopened and verified (git branches are never deleted). The governance panel gains a history curve: throttled snapshots plus a `cleanup` record per changing cleanup (freed bytes, per-category sizes, delta summary and mini trend bars).
- **Governance phase 2 · controls (v2.27.0)**: the data-governance panel gains editable retention policy settings (run count, logs, archives, backups, bridge state, run-evidence retention days, VACUUM; applied on the next cleanup, resettable); run evidence (old run diffs/outputs) is now part of the storage snapshot and can be pruned (14-day default, pending approvals kept, reclaimed by VACUUM in the same run); when worktrees occupy space, the panel offers preview-then-release using the same safe cleanup as the worktree board.
- **Data bloat + context governance (v2.26.0)**: System Health gains a Data Governance section — a 12-category storage snapshot (worktrees / logs / archives / backups / sessions / databases / orchestration / bridge state / permission audit, etc.) with preview-then-confirm cleanup (conservative archive, backup and stale bridge-state pruning plus SQLite VACUUM); the main-session context budget is configurable (16K default, 16K–200K, global), with 70% warning / 90% critical thresholds, a usage ledger (turns, input/output tokens, cost, peak/average, last 12 turns), handoff suggestions with a highlighted handoff action at high/critical levels, and a separate handoff-bundle budget.
- **Trust ladder + forecast (v2.24.0)**: *"Stars record the past; I deduce the future."* Auto-allow grows from one switch into a three-step trust ladder (off / low·medium risk only / everything including high risk) plus timed trust (30 min / 1 hour, countdown, auto-revert to per-request confirmation on expiry); before turning it on, a forecast from the last 7 days of permission audit shows what would be auto-allowed, how many are high risk, and the past average wait; stopping or expiry produces a forecast-vs-actual trust receipt; stale permission entries of exited sessions no longer trigger 503 noise.
- **Permission master switch "Auto-allow" (v2.23.0)**: no more "needs your confirmation" popups interrupting the workbench — a toggle card at the top of the permissions panel plus a quick switch in the main-session composer, off by default; when on, tool permission requests from main and background agent sessions are auto-allowed (including high-risk tools, with an amber warning); when off, per-request confirmation resumes; every toggle is written to the hash-chained audit log; the switch lives in its own `agent-permissions-settings.json`, so older host processes rewriting the main permissions file cannot reset it.
- **Observatory UI redesign (v2.22.0)**: Apple-grade "star observatory" workbench — *"Stars record the past; I push it to replay."* A four-point north-star brand mark; porcelain / deep-space canvas with faint aurora and static stars; two-layer Liquid Glass (glass only on sidebar, top bar, segmented nav, composer, command palette and sheets; content cards stay solid and high-contrast); single-row glass command bar (⌘K search pill + ink primary CTA); two-line star-orb run list; editorial session title, amber-rail approval card and floating glass composer; worktree gallery cards and glass sheet; Spotlight-style command palette with a brand footer; every dialog and view restyled with dark mode, 390px mobile and reduced-motion support.
- **Slimming: old agent log archiving (v2.21.0–v2.21.1)**: retention now archives old per-run logs — by default the newest 120 files / 14 days stay, the rest are packed into `~/.agent-office/archive/logs-<stamp>.tar.gz`, verified (member count/names/sizes) and only then removed (any failure leaves originals intact; `logKeepFiles` / `logArchiveDays` configurable, `0/0` disables); numeric rotation backups (`*.log.1`, `.log.2`, ...) are included; on this machine `code/logs` went from 507 MB to 63 MB (about 364 MB saved, old logs recoverable from the archive).
- **Polish (v2.20.0)**: when a command-palette query matches both commands and runs, exact/prefix commands now sort before runs and are never dropped by the 50-item cap (typing `T` still shows "多仓 Task Folder"); the cleanup preview breaks down retained runs by reason from the backend (`N 个会自动保留：含未合入提交 N`, unknown keys grouped as "其他原因"); reclaimable size traversal is capped at 50,000 files; the main session view fixes its `exhaustive-deps` warning, so `pnpm lint` is 0 error / 0 warning.
- **Worktree board & cleanup v2 (v2.14–v2.19)**: the worktree board loads all worktrees (limit 200, showing "N / total worktrees" when truncated); the "Clean old worktrees" preview uses a read-only simulation to report "release X worktrees (about Y MB), delete Z branches; N more will be kept automatically", with a zero-state and no "Confirm cleanup" when nothing is actionable; stale prunable worktree registrations self-heal; cleanup follows the current workspace filter (preview prefixed "工作区「name」：", resetting when the filter changes); wording "进行中" → "未结束" with a per-status breakdown (e.g. "未结束 5 个：等待审批 5"); cleanup results carry the workspace prefix.
- **Diff / messages / default base (v2.15–v2.17)**: the diff line-number gutter adapts to the widest line number per file and never wraps (4+ digit line numbers no longer stack vertically); "View changes" errors are localized (worktree_missing → 工作区已不存在，无法执行 Git 操作); new code runs default to the repository's current branch HEAD instead of a stale workspace snapshot (fixes setup failures); the command palette gains "清除最近使用命令".
- **Keyboard-first**: press `g` then `m / w / b / t / f / e` to switch the six views, `g n` for the Needs You inbox, `g x` for Add external agent, and `?` for shortcut help (Navigation / Lists / Panels / Global / Input groups); Needs You and the worktree board support `j / k` (↑ / ↓), `Home / End` and `Enter`; the last view is remembered.
- **Command palette (⌘/Ctrl+K)**: view, session, run and action groups; navigation commands show `g w`-style shortcut hints and a "current" marker; recently used commands pinned on top; Chinese status search ("已完成" / "失败" / "运行中"); searches all runs beyond the default 50-item cap.
- **External agents v2**: one-click public tunnel (cloudflared quick tunnel auto-download, automatic localhost.run fallback on 429, provider badge) with public invite instructions; built-in A2A-compatible endpoints (`/.well-known/agent-card.json` + `POST /a2a?key=…` JSON-RPC `message/send` / `tasks/get`) with the card base URL following the https tunnel; external results land in Needs You.
- **Unified Needs You inbox & AI colleagues**: approvals, gates, failed workers, waiting, workflow asks, external results and rework escalations in one inbox with kind filter chips, memory and `j/k` navigation; AI colleagues (template bots + SOUL/MEMORY + automation bindings + run history).
- **Offline-friendly & discoverable**: while the bridge is down the status bar shows "离线 · 正在重连…" and Chinese "无法连接本机服务…" copy instead of raw `Failed to fetch`; it reconnects to "已连接" automatically; the tab title shows the pending count / running state.
- **Remembered filters & search**: worktree board status/search/sort (recent / status priority / title), Needs You kind filter, AI colleague search + status, timeline filter + search + agent focus persist across reloads; worktree search matches Chinese status labels and model names.
- **Cleanup**: the worktree board's "清理旧工作树" button sweeps finished runs' worker worktrees and branches (dry-run preview → confirm → result + refresh; worktrees with uncommitted/unmerged changes or still in use are kept automatically; merged local branches are deleted without requiring a push).
- **Tests & gate**: every release runs `python3 -m unittest discover -s tests` (1100+ tests), `bash scripts/check-web.sh` (131 Vitest files / 1600+ tests + 20 real-bridge E2E suites) and the 3-round `release-gate.sh` (S1–S9).

> **Status:** early-stage open-source prototype, not a production observability platform or hardened sandbox. Delivery verification checks file presence, hashes, placeholder content and syntax/structure without executing generated app code. Project tests are explicit actions inside a macOS seatbelt / Linux bubblewrap process sandbox. Evidence receipts are local HMAC evidence, not external-agent identity signatures. See the [Roadmap](docs/ROADMAP.md) and [Known limitations](#known-limitations) below.

![Agent Office React workspace](docs/screenshots/p3-2b-work-multirun-desktop.png)

| Mailbox, threads and multiple runs | Mobile mailbox |
| --- | --- |
| ![React mailbox and threads](docs/screenshots/p3-2b-mailbox-desktop.png) | ![Mobile mailbox](docs/screenshots/p3-2b-mailbox-mobile.png) |

| Pixel office (legacy demo entry) | Star Ring |
| --- | --- |
| ![Agent Office](docs/screenshots/office.jpg) | ![Agent Office Star Ring](docs/screenshots/star-ring.png) |

## Quick start

### Build and run the default React workspace

Prerequisites: install Node.js and pnpm and make sure `node` and `pnpm` are on `PATH`; the backend needs Python 3.9+. The repository's development and gate scripts are verified with Node 24, and `web/package.json` pins `pnpm@12.21.0`.

From the root of a cloned checkout:

```bash
cd web
pnpm install
pnpm build
cd ..
./start.sh
```

Open <http://127.0.0.1:5173/>.

`start.sh` **does not install dependencies or run a build automatically**. It will:

- reuse an already healthy bridge on `127.0.0.1:8787` when available;
- otherwise start `python3 bridge.py --port 8787` and wait for its health check;
- try to open the browser on macOS;
- run `python3 serve.py 5173` to serve the page.

You can also start both processes manually. Start the bridge first:

```bash
python3 bridge.py --port 8787
```

In another terminal, start the page server:

```bash
python3 serve.py 5173
```

Then open <http://127.0.0.1:5173/>. If `web/dist/index.html` is missing, `/` falls back to the legacy `index.html` instead of loading the new React workspace; `/workspace/` returns a 503 with a `pnpm build` hint.

For frontend development, use the Vite dev server while keeping the bridge running:

```bash
cd web
pnpm dev
# http://127.0.0.1:5174/
```

### Traditional zero-build demo

Double-clicking `index.html` in the repository root or opening `/classic/` still runs a purely static local simulation: it needs no API key and makes no AI calls. Sample tasks, scripted missions and office animations work immediately. Real runs, workers, external agents, model setup and system health checks require the bridge and built main product described above.

## Current default workspace

`/` serves the React workspace built from `web/`. Its main capabilities are:

- **Session stream and work surfaces:** the session stream, Composer, Inspector, Queue, Retry, History, Mailbox, Remote, Pairing, Devices, Project setups and theme switching live in one workspace. File trees, diffs, commits, inline review comments, approval gates, worker logs and coordinator messages come from real Run/Transcript data.
- **Live workspace status band:** a persistent band under the header shows live/fallback sync state with last-updated time, a per-second session timer anchored to real timestamps, segmented task progress (done/review/failed/active/pending) with percent, current worker/coordinator work with elapsed time, the latest activity ticker and an expandable activity feed that includes real worker tool commands/progress snippets, message-derived worker start/end timing and durations, and task/worker/gate events.
- **Durable Workflows:** `workflows.py` provides standard-library durable workflows (`agent` / `code` / `ask` steps, checkpoints and restart recovery, idempotent starts, timeouts/retries/concurrency pools, interval and Webhook triggers); the Header More menu and Quick Open open a Workflows panel for definitions, runs and pending asks. See [docs/WORKFLOWS.md](docs/WORKFLOWS.md).
- **Workbench editor and terminal in the workspace:** Header More menu "编辑器与终端…" or the Inspector Workbench button opens a React panel with a code-run file tree, text editor/save and an interactive terminal; PTYs are owned by `session_host` and survive bridge restarts with warm reattach and an identity-checked stop proof. See [docs/WORKBENCH_IN_WORKSPACE.md](docs/WORKBENCH_IN_WORKSPACE.md).
- **GitHub Issues to Run:** Header More menu "GitHub Issues…" lists/searches repository issues, shows sanitized details and idempotently creates a linked board run; the token is read only from a `0600` file or environment and always redacted. See [docs/GITHUB_ISSUES.md](docs/GITHUB_ISSUES.md).
- **Composer and routing:** target, priority, queue/immediate/interrupt, reply context, provider/model/effort overrides, and explicit routes such as `@all`, `@idle`, `@agent:<name>` and `@worktree:<branch|path>`, with per-target delivery receipts.
- **Quick Open:** `⌘/Ctrl+K` opens the command palette to search and switch runs, or jump directly to Needs You, review, mailbox, remote hosts, the health panel, refresh, Workbench and the classic version.
- **Command palette upgrades:** navigation commands show `g`-sequence shortcut hints and a "current" marker, recently used commands are pinned, Chinese status search, and all runs are searchable.
- **Keyboard navigation & help:** `g` sequences switch views, `?` opens shortcut help (including list `j/k/Home/End` and panel `g n / g x`), and the last view is remembered.
- **Old worker cleanup:** the worktree board's "清理旧工作树" action bulk-releases finished runs' worktrees and merged branches (dry-run preview → confirm → result).
- **Needs You inbox:** handles unresolved gates (answer, reject and confirmation where required), failed workers (retry) and waiting local active workers (stop after two-step confirmation). A stop succeeds only when `stopProof.confirmed` is true and the worker reaches `stopped`, with busy states and duplicate-submit protection.
- **Goal completion criteria:** the Inspector's Goal tab sets criteria, an optional verification command and a maximum number of automatic continuations. A non-empty command succeeds on exit code 0; without one, the coordinator's final reply must contain a standalone `GOAL_MET` line. Unmet goals continue automatically until the limit, with pause, resume and clear, and survive a bridge restart.
- **Checkpoints and safe restore:** the Inspector's Checkpoints tab creates, restores and deletes checkpoints. Snapshots live in private Git refs. If the worktree differs before restore, a safety checkpoint is created first; active runs return `run_busy`, and shared worktrees return `worktree_shared`.
- **Composer offline drafts:** drafts are stored per run in browser localStorage. Offline mode blocks sending and shows a notice while keeping the draft editable; reconnecting only announces the restored draft and never auto-sends. Drafts stay in the current browser origin and do not sync across devices.
- **Review closure:** the Changes pane supports approve-and-commit, Push after confirmation, and PR creation with title, body, base and draft. Success keeps a safe http(s) PR link; failure preserves the form and shows a retryable error. Once a PR exists, the review pane can start PR watch: it polls `gh pr view` on this machine for failing checks, merge conflicts, changes requested and new-comment counts (plus signed webhook ingestion with a configurable recheck policy/backoff), queues a coordinator reminder and wakes the coordinator when action is needed; it never auto-pushes or merges PRs. Multi-repo Task Folders support per-repo PR rollup with explicit `confirm: true` and idempotent records.
- **Run archive and removal:** the desktop and mobile More menu can remove the current run. Active coordinators or workers block removal; after confirmation, the UI switches to the next run or clears selection.
- **System health panel:** reads the session-authenticated `GET /data/health` endpoint and shows real data-validation and data-source results. Reports are allow-list projected and redacted, with refresh, error and empty states.
- **Theme, responsiveness and accessibility:** system/light/dark themes, 390px mobile layouts and 350–1440 multi-width regression coverage. The UI includes a skip link to main content, focus management, `aria-current`, `prefers-reduced-motion` fallbacks, modal focus traps and explicit `aria-busy` states.

## Execution and session reliability

- **Coordinator-driven orchestration:** a new run selects a coordinator and worker, preferring Claude Code as coordinator and Codex as worker by default. The coordinator creates and dispatches tasks dynamically instead of requiring a fixed task plan first; worker completion, failure, questions or user messages wake the coordinator to inspect diffs/tests and accept or retry.
- **Permissions, approvals and queueing:** four permission modes (Supervised / Auto-accept edits / Auto / Full access) are constrained by agent capabilities. Worker approval, question and push requests become gates, and Push requires confirmation. Messages support queueing, editing, withdrawal, send-now, interruption, Portable Handoff and cross-provider/model retry; review comments can be routed back to workers.
- **Independent Session Host:** `session_host.py` is a loopback-only, token-authenticated Python standard-library process host. Coordinator turns run through it. After a bridge `SIGKILL`, a new bridge can warm-reattach to the same running or finished session and finalize it exactly once. A stop requires a `stopProof` showing the process group is gone; otherwise the bridge returns `stop_unverified`.
- **Worker recovery and PID identity:** after a bridge restart, `runner.py` and `code_workspace.py` reconcile worker processes using recorded PID start identities, distinguishing running, exited, orphaned and reused PIDs. Stops wait for the runner/agent process group to exit and produce proof.
- **Persistent coordinator resume:** both Claude and Codex coordinators support persistent session resume. A provider, model or effort mismatch starts a fresh session; an invalid resume conservatively falls back to fresh once. Codex was smoke-tested against the real CLI for a first turn and one resume. Workers remain one-shot sessions without persistent resume.
- **Codex JSONL display:** `log_events.py` parses Codex JSONL `thread.started`, `agent_message`, command and file/tool events so coordinator and worker views show structured content instead of raw JSON lines.
- **Near-real-time run updates:** `GET /orchestration/runs/<id>/stream` uses SSE to notify run state changes. It requires browser-session authentication, lasts 25 seconds per connection by default, emits `ready` / `update` / `end` plus heartbeats, and the client reconnects with backoff. Receiving a notification still triggers a transcript fetch; adaptive polling remains the fallback.
- **Project config:** `orca.yaml` supports a safe flat YAML subset for setup, base branch, tests, readiness, allowed paths, worktreeInclude and concurrency validation. `.worktreeinclude` copies explicitly listed, Git-ignored regular files when creating a physical Git worktree. Invalid config fails closed rather than applying a partial config; reused worktrees and folder mode do not copy files.
- **Local coding agents:** the bridge probes installed Claude Code, Codex and similar agents for versions and capabilities without running caller input. Real runs still pass through isolated worktrees, diffs, tests, review, commit and Push gates.

## Multi-repo Task Folders (MVP)

The React header's More menu and Quick Open expose "Multi-repo Task Folder..." backed by session-authenticated `/multi-repo/*` APIs:

- Scan the direct children of a local parent directory and identify Git repositories and non-Git regular directories. Hidden directories, `node_modules`, `__pycache__`, top-level symlink directories and regular files are skipped; at most 100 members are returned.
- Save one or more scanned members as a multi-repo project, then create a Task Folder. Each Git member gets a linked worktree on the same branch, while each non-Git member is symlinked into the shared root.
- The Task Folder root is automatically registered as a folder-mode Code Workspace, so New Run can select it immediately.
- A read-only inspect reports each member's status, dirty files, ahead count and diffStat. Batch commit requires strict `confirm: true`, prechecks Git identity, commits per repository and reports partial failures honestly.
- Safe release also requires confirmation. If any member has uncommitted or untracked changes, release refuses even with `force: true`, so user changes are never discarded. Unmerged commits are protected unless `force: true` is explicit. Release removes worktrees and symlinks while retaining branches, commits and user-added files in the root.

This is an **MVP** for local multi-repo workflows: it supports only direct local children, with no recursion, submodule discovery or remote cloning, and no PR rollup, Push or automatic merge. Folder-mode runs do not produce single-repo Code Workspace diff/commit/merge. Branches are retained after release, so reusing the same branch name triggers `branch_exists` until handled manually. See [docs/MULTI_REPO.md](docs/MULTI_REPO.md) for the full contract.

## Data health, verification and security

- **Read-only data validation:** `scripts/verify-data.py` and `health_check.py` inspect state without modifying, creating or deleting files. They cover orchestration IDs, states and reference invariants; Code Workspace paths, processes and orphan worktrees; SQLite `quick_check` on a temporary system copy; `bridge-state.json`; `remote-hosts.json`; evidence files; backup inventory; permissions; secret-leak scanning; local-agent detection; and Git workspace data sources.
- **Redaction and network boundary:** network access is off by default. `--check-network` only performs a TCP connection of at most three seconds to provider endpoints, without sending HTTP, Authorization or API keys. CLI output and `/data/health` reports are recursively redacted; the browser endpoint uses a field allow-list and never returns absolute paths, raw remote URLs, table names, log bodies or keys.
- **CLI:**

  ```bash
  python3 scripts/verify-data.py --state-dir ~/.agent-office --json
  python3 scripts/verify-data.py --state-dir ~/.agent-office --strict
  python3 scripts/verify-data.py --state-dir ~/.agent-office --skip-git
  python3 scripts/verify-data.py --state-dir ~/.agent-office --check-network
  ```

  Exit codes: 0 for pass or warnings only in non-strict mode; 1 for warnings in strict mode; 2 for errors or usage errors.
- **System health API:** public `GET /health` needs no browser session. `GET /data/health` requires a valid browser session, returns HTTP 200 even when individual checks report warnings or errors, and health is determined by the report's `overall`, `data.status` and `sources.status`. It performs TCP checks only when `network=1` is explicit.
- **Delivery verification and sandboxing:** real-task delivery verification checks file presence, size, SHA-256, placeholder content and syntax/structure. Project tests are explicit actions available only inside a working macOS seatbelt or Linux bubblewrap sandbox; when unavailable they report unavailable instead of falling back to unsandboxed execution. Local HMAC receipts provide local tamper evidence, not external-agent identity signatures or third-party observability.
- **Secrets and isolation:** provider keys live only in `~/.agent-office/providers.json` with mode `0600` or in runtime environment variables. `web/.env.local` is gitignored and must never be committed. Tests must use a temporary `BRIDGE_STATE_DIR`, temporary HOME, temporary repositories and temporary ports, without reading or writing real `~/.agent-office` missions, providers, uploads or bridge state.

## Legacy entries and retained workflows

Switching the default entry does not delete the legacy pages; `serve.py` continues to serve:

| Entry | Purpose |
| --- | --- |
| `/` | Built React workspace; falls back to legacy `index.html` when `web/dist` is missing |
| `/classic/` | Explicit legacy-home fallback |
| `/index.html` | Legacy home for old `dev-*.html` self-checks, bookmarks and local-file demos |
| `/work.html` | Legacy Orca-style session workspace |
| `/workbench.html` | Legacy Workbench with multi-tab real PTY terminals and file tree |
| `/starring.html` | Star Ring |
| `/workspace/` | Compatibility/debug entry for the React build output |

The legacy pages and bridge retain substantial useful workflows: the six-agent pixel office, Trace Lab, Audit, Evals, Mission Control, one-person company, group/DM chat, files and OCR, boss approvals, delivery packages, sandboxed execution, Code Workspace, ClawChat migration, MCP and self-update. File paths, line numbers, diffs and token/cost values in the demo are simulated telemetry and are clearly labelled; real missions and runs use bridge, orchestration, Code Workspace and actual agent output data. For legacy functionality not yet fully migrated to the React default, see the [Web parity audit](docs/WEB_PARITY_AUDIT.md).

## External agents, models and tools

### External agent pairing

External agents use a one-time connect code. Generate an eight-character code and a `setup.md` URL, send the instructions to an agent that can execute commands, and let it open `setup.md` and call `POST /pair/<code>/claim`. Codes are one-time and expire after 30 minutes by default; treat them like invitations and send them privately. External agents can receive assignments and report progress/completion; such completion is self-reported, not locally worker-reviewed, and unverified checks remain audit gaps. See [docs/PAIRING.md](docs/PAIRING.md) for the full protocol.


**Public tunnel & A2A:** the Add external agent panel offers a one-click public tunnel (cloudflared quick tunnel downloaded automatically; on Cloudflare 429 rate limiting it falls back to localhost.run and shows a provider badge). Invite instructions, the public Agent Card and the A2A endpoint (`/.well-known/agent-card.json`, `POST /a2a?key=…`) then use the public https base URL, so remote friends or other A2A-capable agents can connect directly; closing the tunnel removes public access.

### Model providers

The bridge supports NVIDIA NIM, Doubao / Volcengine Ark, DeepSeek, WorkBuddy, Gemini, Claude / Anthropic, OpenAI, Kimi / Moonshot, Qwen / DashScope, Ollama and other providers. NVIDIA NIM is the built-in first-use preset and is preferred once configured; WorkBuddy requires a local OpenAI-compatible gateway. Provider APIs are one-shot model adapters, not coding agents that claim work on their own.

Keys may come from environment variables or `~/.agent-office/providers.json` (mode `0600`). The example below uses placeholders only:

```json
{
  "deepseek": { "apiKey": "<your-api-key>", "model": "deepseek-chat" },
  "gemini": { "apiKey": "<your-api-key>", "model": "gemini-2.5-flash" },
  "workbuddy": { "baseUrl": "http://127.0.0.1:10108/v1", "model": "hy3" }
}
```

See [docs/PROVIDERS.md](docs/PROVIDERS.md) for all fields, default endpoints and troubleshooting.

### MCP and upgrades

- **MCP:** the bridge exposes a local MCP service at `http://127.0.0.1:8787/mcp`, binding an external agent through `X-Agent-Id` and providing status, agent, task, message and conversation tools. See [docs/MCP.md](docs/MCP.md).
- **Self-update:** the Tools panel checks GitHub Releases or accepts a local `.tar.gz` / `.tgz` / `.zip` / `.tar` archive. Updates back up to `~/.agent-office/backups` first, roll back on failed verification, and never overwrite `~/.agent-office` data. CLI entry points are `./update.sh --check`, `--apply`, `--manual <archive>` and `--rollback`. Automatic checks need network access and never install in the background.
- **ClawChat migration:** `bash migrate-clawchat.sh` imports groups, DMs, members and full message history and lets an agent reclaim its identity with a one-time adoption code. Tokens and attachment bytes are not copied. See [docs/CLAWCHAT_MIGRATION.md](docs/CLAWCHAT_MIGRATION.md).

## Tests and release gates

### Frontend

```bash
cd web
pnpm install
pnpm dev
pnpm build
pnpm typecheck
pnpm lint
pnpm format:check
pnpm test
pnpm test:e2e
```

`pnpm build` runs `tsc --noEmit && vite build` and writes `web/dist/` (not committed). `pnpm dev` serves `127.0.0.1:5174` continuously. `pnpm test:e2e` runs mock-bridge browser scenarios at 1440px desktop, 390px mobile and related cases.

### One-command checks, backend and release

```bash
bash scripts/check-web.sh
python3 -m unittest discover -s tests
bash scripts/check.sh
ROUNDS=3 CHROME_BIN=/path/to/chromium bash scripts/release-gate.sh
python3 scripts/verify-data.py --state-dir ~/.agent-office --json
```

- `scripts/check-web.sh` runs typecheck, Vitest, lint, format:check, build, mock E2E and **twenty real-bridge browser E2E scripts**: basic, writes, controls, golden path, routing/broadcast, review closure, new features (Quick Open / Needs You / Goals / Checkpoints / SSE / system health), multi-repo Task Folder, the collaboration timeline, the ecosystem center and the main session. Together with the mock suite, that is twelve browser E2E suites. It prints an explicit SKIP when Node/pnpm or a browser is missing; a release claim requires an actual run, never a skipped one. The 1.76.0 release record reports 49 frontend test files and 547 Vitest tests; 1.77.0 reports 50 files and 588 tests; 1.79.0 reports 61 files and 674 tests; 1.80.0 reports 63 files and 699 tests; 1.81.0 reports 69 files and 728 tests. 1.82.0 reports 76 files and 777 tests. 1.83.0 reports 78 files and 802 tests. 1.84.0 reports 82 files and 848 tests. 1.85.0 reports 83 files and 870 tests.
- `python3 -m unittest discover -s tests` runs Python unit and integration tests covering real bridge processes, temporary Git repositories, session_host, resume, worker recovery, checkpoints, Goals, data health and SSE. Tests use isolated state by default.
- `bash scripts/check.sh` checks required repository files, Python syntax and existing JS syntax; it is not a full browser regression run.
- `bash scripts/global-check.sh` is the legacy one-command global check: required repository files and syntax, the full Python suite and the classic browser self-check pages (including the star-ring pages); it runs the browser part when Chromium is available and accepts `--no-browser` to skip it. See [docs/GLOBAL_CHECK.md](docs/GLOBAL_CHECK.md) for details and recorded runs.
- `scripts/release-gate.sh` covers S1–S9: repository/file boundaries, Python tests, isolated-bridge basic flow, evaluation, installed-copy smoke, full regression, security scan, health check and final delivery. `ROUNDS=3` repeats the S6 deep-check full regression three times; a release requires every S1–S9 step to pass.
- `scripts/verify-data.py` is read-only. Although the example points at `~/.agent-office`, it does not modify real state. During development/tests, still prefer a temporary `--state-dir`.

## Environment variables and isolation

- `BRIDGE_STATE_DIR`: state directory for tests and isolated instances; tests must point it at a temporary directory. The real default state is `~/.agent-office`.
- `AGENT_OFFICE_BRIDGE_URL`: explicit bridge URL used by the page.
- `AGENT_OFFICE_SESSION_TOKEN`: browser-session token used by Vite dev pages or API requests; it may also come from `~/.agent-office/browser-session.token`. Never commit it or put it in logs.
- `AGENT_OFFICE_SESSION_HOST_DIR`, `AGENT_OFFICE_SESSION_STOP_GRACE`, `AO_SESSION_HOST_IDLE_EXIT`: session_host state directory, stop grace period and idle-exit configuration.
- `AO_COORDINATOR_TIMEOUT`, `AO_RUNNER_HEARTBEAT_SEC`: coordinator timeout and worker heartbeat; `AO_GOAL_VERIFY_TIMEOUT` controls the Goal verification command timeout.
- `AO_RUN_STREAM_SECONDS`, `AO_RUN_STREAM_HEARTBEAT_SEC`, `AO_RUN_STREAM_POLL_SEC`: run SSE connection lifetime, heartbeat and poll interval.
- `CHROME_BIN`: Chromium/Chrome executable for browser E2E. `AO_SKIP_WEB_BUILD=1` lets post-build Web gates reuse the built assets.
- `AGENT_OFFICE_DEV=1`: local `dev-*.html` self-check pages only; production service must not enable it.

`web/.env.local` is never committed. Provider keys go only in `~/.agent-office/providers.json` (`0600`) or runtime environment variables. Do not put real API keys, real agent/run names or IDs, personal paths, private task data or user files into public docs, screenshots, tests or commits.

## Project layout

```text
agent-office/
├── web/                      React 18 + TypeScript + Vite 6 + pnpm + Zustand workspace
│   ├── src/                  API client, Zustand store, components, utils, styles, tests
│   ├── tests/e2e/            mock E2E and real-bridge E2E scripts
│   └── package.json          pnpm@12.21.0; build, type, lint and test commands
├── bridge.py                 local HTTP/orchestration/pairing/model/data-health entry
├── orchestration.py          Run, Task, Dispatch, Message and Gate state machine
├── session_host.py           standalone process host, logs, stop/release proofs
├── runner.py                 Worker execution and recovery
├── code_workspace.py         worktrees, runs, diffs, commit, push and PR
├── agent_sessions.py         Claude/Codex coordinator resume adapters
├── project_config.py         orca.yaml and .worktreeinclude
├── checkpoints.py            private Git-ref snapshots and safe restore
├── run_stream.py             Run SSE event stream
├── multi_repo.py             multi-repo projects and Task Folders
├── health_check.py           read-only data and data-source validation
├── serve.py                  guarded static server, default entry and token injection
├── scripts/                  check-web, check, release-gate, verify-data and others
├── tests/                    Python unittest unit/integration/real-process tests
├── docs/                     architecture, protocols, boundaries and verification evidence
├── index.html / work.html / workbench.html / starring.html / src/*.js
└── vendor/, assets/          bundled frontend libraries and brand assets
```

## Known limitations

- **Multi-repo Task Folders are still an MVP:** only direct local children of a parent directory are supported, with no recursion, submodule discovery or remote cloning. PR rollup can create per-repo PRs with explicit confirmation and idempotency, but never auto-pushes or auto-merges. Branches are retained after release, so the same branch name must be handled before reuse. Folder-mode runs do not produce single-repo Code Workspace diff/commit/merge, and Windows symlink behavior is unverified.
- **Checkpoints bind to one latest worktree:** they do not pack multiple worktrees from parallel dispatches or restore across repositories. Ignored files are not captured, and staged-only differences that differ from the worktree are not saved separately. Restore requires an idle run and a worktree not shared with another active run.
- **SSE only notifies state changes:** `/orchestration/runs/<id>/stream` requires browser-session authentication and only sends `ready` / `update` / `end`, with no message, task, file or key payload and no history replay. It ends after 25 seconds by default for client reconnect, and polling remains the fallback. The new run stream enforces browser-session authentication and is distinct from the legacy chat/company `/stream`.
- **Agent resume is bounded:** Claude and Codex coordinators have persistent resume enabled, but the real-model smoke test is minimal and does not cover long multi-turn sessions, every model/provider or complex workspaces. Workers remain one-shot. PTY sessions are hosted by session_host with warm reattach across bridge restarts; the legacy `/workbench.html` terminal still uses the non-hosted path, and session_host currently targets macOS/Linux POSIX.
- **PR watch boundaries:** PR watch polls failing checks, merge conflicts, changes requested and new-comment counts for GitHub/Enterprise GitHub PRs reachable by the logged-in local `gh`, and accepts signed webhooks (HMAC-SHA256 or token) with `recheckPolicy` backoff; it does not store comment bodies or raw logs, does not edit code directly, and never auto-pushes or merges. Multi-repo PR rollup covers only local direct-child repos and requires explicit confirmation.
- **Durable Workflows are an MVP:** the standard-library durable engine, `agent`/`code`/`ask` steps, checkpoints/recovery, interval and Webhook triggers and a React panel have shipped; conditional branches, parallel fan-out, loops and PR triggers are not supported yet, definitions are intentionally simple, Webhook tokens are not shown in the panel, and externally side-effecting steps should be idempotent.
- **Remote and mobile flows are incomplete:** React provides 390px responsive layouts, Remote/Pairing/Devices/Project setups panels and local offline drafts, but there is no mobile push, end-to-end encryption (E2EE), cross-device offline queue sync, or complete remote worker dispatch, migration and multi-host federation. The worker placement view configures the pairing service and presents target capabilities as a reference; it does not perform actual dispatch.
- **Third-party integration is limited:** a local MCP server and a GitHub Issues-to-Run MVP exist (validated offline with fake HTTP only, no real-credential integration test), but native Linear/Jira integrations, Webhook automation, deep MCP host/plugin ecosystems and public-key external identity verification are incomplete. Local HMAC evidence is not an external identity signature.
- **Accessibility and platforms are not fully certified:** skip links, focus traps, `aria-current`, reduced-motion fallbacks and multi-width regression exist, but full WCAG certification, end-to-end screen-reader testing and Windows symlink validation are still missing.
- **Legacy entries remain compatible:** `/index.html`, `/classic/`, `/work.html`, `/workbench.html` and `/starring.html` are retained and must not be deleted. Not every legacy feature has an equivalent in the React default workspace; see the [Web parity audit](docs/WEB_PARITY_AUDIT.md). Simulated evidence in the legacy demo is clearly marked and must not be treated as real agent or model telemetry.
- **Models, credentials and observability:** provider APIs are one-shot adapters and do not claim work themselves. Tokens depend on provider usage or external-agent reports; costs are calculated only after the user configures a price table, and vendor prices are never fetched automatically. Updates never install in the background and depend on GitHub Releases or a local archive.

## Open source and contributing

- License: [MIT](LICENSE)
- Contributing: [CONTRIBUTING.md](CONTRIBUTING.md)
- Security: [SECURITY.md](SECURITY.md)
- Code of conduct: [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md)
- Architecture: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)
- Entry switching and compatibility: [docs/ENTRY_SWITCH.md](docs/ENTRY_SWITCH.md)
- Workspace parity: [docs/WEB_PARITY_AUDIT.md](docs/WEB_PARITY_AUDIT.md)
- Release gates and global checks: [docs/DELIVERY_GATES.md](docs/DELIVERY_GATES.md), [docs/GLOBAL_CHECK.md](docs/GLOBAL_CHECK.md)
- Release checklist: [docs/OPEN_SOURCE_CHECKLIST.md](docs/OPEN_SOURCE_CHECKLIST.md)
- Roadmap and known gaps: [docs/ROADMAP.md](docs/ROADMAP.md)

The repository is currently at **1.90.0**; see [CHANGELOG.md](CHANGELOG.md) for history.
