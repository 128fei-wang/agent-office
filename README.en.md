<p align="center">
  <img src="assets/brand/agent-office-logo.png" alt="Agent Office — see the team, ship the work" width="560">
</p>

# Agent Office

[中文](README.md) · [Architecture](docs/ARCHITECTURE.md) · [Brand](docs/BRAND.md) · [Star Ring](docs/STAR_RING.md) · [External agent pairing](docs/PAIRING.md) · [ClawChat migration](docs/CLAWCHAT_MIGRATION.md) · [Code workspace](docs/CODE_WORKSPACE.md) · [Model APIs](docs/PROVIDERS.md) · [AI setup](docs/AI_SETUP.md) · [Task delegation](docs/TASK_DELEGATION.md) · [One-person company](docs/COMPANY_OS.md) · [Mission Control](docs/MISSIONS.md) · [Default workflow](docs/WORKFLOW.md) · [Delivery package](docs/DELIVERY.md) · [Chat history](docs/CHAT_UI.md) · [Workbench](docs/WORKBENCH.md) · [Product strategy](docs/PRODUCT_STRATEGY.md) · [MCP deployment](docs/MCP.md) · [2026 trends](docs/TRENDS.md) · [Delivery verification](docs/VERIFICATION.md) · [Animation states](docs/ANIMATION.md) · [Usage guide](docs/GUIDE.md) · [Layout notes](docs/LAYOUT.md) · [Self-update](docs/UPGRADING.md) · [Event protocol](docs/EVENT_PROTOCOL.md) · [Roadmap](docs/ROADMAP.md)

![License: MIT](https://img.shields.io/badge/license-MIT-green.svg)
![No build step](https://img.shields.io/badge/build-none-brightgreen.svg)
![Python](https://img.shields.io/badge/python-3.9%2B-blue.svg)
![PRs welcome](https://img.shields.io/badge/PRs-welcome-ff69b4.svg)
![Version](https://img.shields.io/badge/version-1.60.0-55d6c2.svg)

> **Watch an AI team get work done.**<br>
> Who's on it · How far · What shipped.

<p align="center">
  <a href="https://128fei-wang.github.io/agent-office/docs/media/agent-office-10s.mp4?v=2">
    <img src="docs/media/agent-office-10s-poster.jpg?v=2" alt="▶ Watch the 10-second Agent Office promo with sound" width="720">
  </a>
</p>

<p align="center">
  <a href="https://128fei-wang.github.io/agent-office/docs/media/agent-office-10s.mp4?v=2">▶ Watch the 10-second promo with original music · v1.60.0</a>
</p>

A no-build, local-first pixel-art office, one-person company and mission workspace: six autonomous agents claim work, review each other, hold meetings, handle incidents and ship a product — with mission charters, real-external-agent-first recommendations, editable appointments and avatars, per-task executors, time/token evaluation, optional price tables (including DeepSeek cache/peak pricing) with real cost accounting, groups/DMs, document/image upload and recognition, boss-only approval gates, structured reports, an evidence ledger, delivery verification with file hashes and syntax checks, sandboxed Python/Node test execution and tamper-evident evidence receipts, audit view, Trace Lab, deterministic evals, external-agent pairing, a Git worktree code workspace (diff / commit / push / PR), task delegation, real-time chat, bilingual UI, self-update, a left function navigation rail, one Workbench for group/DM chat and code sessions, day/night themes and a mobile layout.

No Node and no build step at runtime; xterm.js is vendored for the Workbench terminal. The brand mark is a bundled local SVG/PNG; every character sprite and every piece of furniture is drawn in code.

![Agent Office](docs/screenshots/office.jpg)

![Agent Office Star Ring](docs/screenshots/star-ring.png)

> **Status:** early-stage open-source prototype. It is not a production observability platform or a hardened VM. Delivery verification checks file presence, placeholders and syntax/structure without executing generated apps; project tests are explicit opt-in actions inside a macOS seatbelt / Linux bubblewrap process sandbox. Evidence receipts are bridge-local HMAC evidence, not external-agent identity signatures. See the [Roadmap](docs/ROADMAP.md) for the boundaries.
>
> **First time?** You do not need to study the settings first. Run `./start.sh`, open the full app, and **Quick Start** asks one question: what should the team get done? A goal runs automatically; if no model is connected the primary button leads to setup, and **Watch the demo** is one click away. External agents are optional and advanced, not a prerequisite for creating a mission. See the [Usage guide](docs/GUIDE.md).

## Quick start

**Option 1: demo only (no install)**

Double-click `index.html` in Chrome or Safari. This is a **local simulation** only: no API key, no AI calls. Sample tasks, scripted missions and the office animation run immediately; real missions, external agents and model setup require Option 2. The page clearly labels itself **local file · demo only** instead of pretending an offline bridge is live.

**Option 2: full app (recommended)**

```bash
cd agent-office
./start.sh
# app:    http://127.0.0.1:5173
# bridge: http://127.0.0.1:8787
```

The first launch opens **Quick Start** first: type one goal and the team picks roles, splits the work and runs it, or switch to **Change code**, pick a project folder with the macOS native picker and let the detected local Claude Code or Codex edit it in an isolated worktree. No API key is required for that local-agent path. If no model and no local agent exist, the primary button leads straight to AI setup; **Watch the demo** is always one click away. The topbar **＋ Start** button reopens it later, and the older three-step guide remains available under **Guide**.

The **Workbench** (`workbench.html`) is rebuilt to match Orca’s working layout: a light three-column IDE with projects and sessions on the left, session tabs over a Chat + view split in the center, and the run’s worktree file tree on the right. Chat is a full multi-turn transcript with Markdown, `Worked for` rows and Recap blocks; Terminal is a real PTY with up to four shell tabs; the divider is draggable, and a dark theme is one click away. With no real sessions it opens a clearly labelled demo session, and the composer mirrors Orca’s two-row card (`›` + `Ask Claude Code to do anything`, with the agent name in amber, a green `~`, `...` and the shortcut line). The sidebar also lists real group/DM chats; chats and code runs share typed session tabs, and a task’s group chat and run can jump to each other from the top bar. Group chats support file attachments, quote replies, inline approve/reject for approval gates, pin/mute, message search, a `⋯` settings drawer (rename, add/remove members, create/delete groups), cross-conversation search that jumps to the original message, drag/paste upload and an emoji picker; direct chats can be created from the same modal, boss text messages can be edited (已编辑 marker) or tombstone-deleted, and messages support emoji reactions. One 工作台 entry opens all of it; the separate chat hub and QQ/WeChat chat styles are gone. Quick Start’s **Change code** opens the matching Workbench run. The `⚙` menu adjusts font size, density, default right view and the split, and `?` shows shortcuts; these preferences stay in the local browser and never touch team data.

Local agents are a first-class path: the bridge only probes Claude Code / Codex versions (`GET /system/local-agents`), never runs caller input during detection. Claude Code runs restricted with `acceptEdits`; Codex uses a workspace-write sandbox. Both still go through the isolated worktree, diff, tests and review gate; if no local agent exists, Quick Start falls back to the configured model provider.

**NVIDIA NIM** is built in as the default first-use preset (`https://integrate.api.nvidia.com/v1`, model `minimaxai/minimax-m3.1-flash`). Add your own key and it becomes the default first choice; the key is stored only in the local `~/.agent-office/providers.json`, never in the browser, logs or repo. Without a key, use the sample task and demo.

If the page says “bridge offline / Failed to fetch”, you opened a local file or the service is not running. Run `./start.sh` and open `http://127.0.0.1:5173`; the macOS AgentOffice.app launcher waits for a healthy bridge before opening the window.

Or start both processes manually:

```bash
python3 serve.py 5173
python3 bridge.py          # external agent bridge on 127.0.0.1:8787
```

## What you get

- **Person ↔ assistant confirmation gate (1.60)** — `team.html` shows people/assistant bindings, pending handoffs and confirmation-code entry. Display names must identify the assistant; pending or expired handoffs block task completion, including automatic runs; codes are one-time and expire, and handoffs expire after 24 hours by default. Every people/handoff read requires a browser session or agent identity.
- **My Team (1.58)** — create real agents from the Workbench: name, role, avatar, persona, skills, default model and auto-reply. They persist in the bridge, appear immediately in group creation and mission directories, and their persona is used when they reply. Groups support an announcement, avatar, reply mode (auto / mentions only / off) and a memory switch. Three starter templates create a dev, content or research team in one click; the whole team can be exported to JSON without secrets and imported back. The office demo hire is now explicitly labelled as a demo.
- **Six initial agents** — PM, researcher, designer, two engineers, QA. Each has a desk, energy, morale, memory, and a distinct voice. Two hot desks allow hiring up to eight.
- **Autonomous behavior** — claim task → walk to desk → work → submit for review → rework or approve → pick up the next task.
- **Collaboration** — reviews, desk visits, ad-hoc meetings, blocker-clearing sessions, pre-release risk reviews.
- **Incidents** — CEO scope changes, mismatched API fields, CDN alerts, payment outages. “Inject incident” adds another at any time.
- **Full narrative** — sprint board, goal ring, live feed, meeting notes, launch celebration, easter eggs.
- **Traceability** — every claim, skill/tool call, file and line range changed, review, rework, and blocker is inspectable.
- **Delivery package** — the mission detail assembles all agent artifacts into one download (`DELIVERY.md` + `MANIFEST.json`) with unique file count, contributing agents, entry point, duplicate-version choice and delivery warnings. Missions with no files explicitly show “not delivered” instead of a pile of loose attachments.
- **Auditability** — each task carries a definition-of-done checklist (tests, accessibility, performance, security, rollback, monitoring…). The audit view aggregates covered / at-risk / missed / unverified work and proposes follow-ups.
- **Exports** — Markdown audit report, raw JSON evidence, and a standup summary, including tasks, agents, skills, file line ranges, reviews, and omissions.
- **Two scenarios** — product launch sprint and payment incident response.
- **Four spaces** — founder suite, glass meeting room, open desks, lounge.

### Screenshots

![Quick Start · one goal to begin](docs/screenshots/quick-start.png)

![Workbench · Orca-style projects, group chats, terminal and files](docs/screenshots/workbench.png?v=1.60.0)

| Office | Trace Lab |
| --- | --- |
| ![Office](docs/screenshots/office.jpg) | ![Trace Lab](docs/screenshots/trace-lab.jpg) |
| **Audit** | **External appointment & avatar** |
| ![Audit](docs/screenshots/audit.jpg) | ![External profile](docs/screenshots/external-agent-profile.jpg) |
| **Day mode** | **Mobile** |
| ![Day mode](docs/screenshots/day-mode.jpg) | ![Mobile](docs/screenshots/mobile-day.jpg) |
| **Mission Control** | **One-person company** |
| ![Mission Control](docs/screenshots/missions.jpg) | ![Company OS](docs/screenshots/company-os.jpg) |
| **Agent recommendation & per-task executors** | **Usage evaluation** |
| ![Agent recommendation](docs/screenshots/missions-team.jpg) | ![Usage evaluation](docs/screenshots/missions-eval.jpg) |
| **Function navigation rail** | **Group / DM chat workspace** |
| ![Function rail](docs/screenshots/feature-drawer.jpg) | ![Orca-style chat](docs/screenshots/chat-orca.png) |
| **Real brand logos** | **Live mission in the office** |
| ![Brand logos](docs/screenshots/agent-logos.jpg) | ![Mission live](docs/screenshots/mission-live.jpg) |
| **AI setup in 3 steps** | **Test & enable** |
| ![AI connect](docs/screenshots/ai-connect.jpg) | ![AI test](docs/screenshots/ai-connect-test.jpg) |
| **AI settings in Tools** | **MCP deployment** |
| ![AI settings](docs/screenshots/ai-tools.jpg) | ![MCP deployment](docs/screenshots/mcp-tools.jpg) |

## Traceability and audit

This is the core product capability. The simulation is not “agents looking busy” — it leaves an inspectable evidence chain.

- **Task trace** — click any task card to open `TASK TRACE`: claims, blockers, recovery, skill calls, file edits, review submissions, rework, approval, completion.
- **Skill calls** — each work step binds a skill and a tool, e.g. `React implementation` + `edit`, `competitive analysis` + `web_search`, `E2E` + `playwright`. Agent dossiers show the skill matrix and call counts.
- **Code evidence** — engineering and QA tasks carry file paths, line ranges, add/delete counts, and a diff preview, e.g. `src/pages/Home.tsx:24-118 (+86 / −12)`. Design and research tasks show frame counts or document line ranges.
- **Definition-of-done checks** — each task carries 4–5 role-specific checks. Covered checks are ticked; uncovered high-severity checks become **at risk**, the rest become **missed** after review approval.
- **Audit view** — the `AUDIT` tab shows coverage, reviewed quality, risk/miss counts, rework, `AGENT SHIFT` per agent, and concrete follow-up actions.
- **Ledger feed** — switch `LIVE FEED` to “actions” for the global structured event stream, not just chat.
- **Agent dossier** — skill matrix, recent actions, owned tasks, touched files, rework count.
- **Exports** — `.md`, `.json`, and a standup summary. JSON retains the full ledger, task checks, and per-agent skill/file statistics.
- **Trace Lab** — press `T` or click `TRACE` for a full-screen workbench: run → task → event spans, execution timeline, event detail, token / cost / duration, replay scrubber, evals, and OTLP export.
- **Evals** — seven deterministic assertions (completion, trace completeness, code evidence, review independence, definition-of-done quality, release safety, human approval), runnable with history.
- **Human-in-the-loop** — when all tasks are done but the release gate is blocked by risk, approve an exception or send the work back; the decision is written to the ledger and changes the gate state.
- **External agents** — a local bridge supports one-time pairing, registration, heartbeats, and event ingestion; external actions, skills, tools, files, tokens, and cost flow into the ledger, feed, Trace Lab, and OTLP. The team panel shows ONLINE / OFFLINE.
- **Task delegation and writeback** — delegate a backlog task from the task drawer; external agents pull `GET /assignments` and report progress/completion through `PATCH /assignments/<id>`. The board, audit, and Trace update from the bridge.
- **Day / night** — toggle with the sun/moon button or press `D`; day mode uses warm paper panels and a daylight wash, night mode keeps the command-center palette. The choice persists in localStorage.
- **Mission Control** — create a task with a charter, description, acceptance, priority, deadline and files; auto-select and assign a team, open a group, keep every member covered, and discuss/decide technical topics without the boss.
- **Only four boss gates** — spend, final business calls, QR login and authorization. Technical architecture, tools, schedules, tests, copy and design tradeoffs are decided by the team; escalating a technical issue is rejected by the bridge.
- **No idle / no waiting** — every member gets a primary or useful standby check; every blocker report must include a solution or fallback; assignment reasons and coverage are recorded.
- **Mission chat and files** — task groups, ad-hoc groups and DMs; document/image uploads and downloads, DOCX/XLSX extraction, optional OCR/vision, structured reports and inline approvals. Tasks can be filtered by agent with live progress, accepted, sent back, blocked, edited, reassigned or batch-processed; the Boss Inbox shows mission, task, requester and time with pending/resolved history and bulk approval; conversations are searchable with AI-powered private/group replies and a typing state, missions support scheduled start, duplicate, archive, Markdown export and delete, `Cmd/Ctrl + K` opens the command palette, and mission/task/approval changes stream over local SSE in under a second. Real mode keeps the animated office, external-agent desks, real metrics, team morale and an activity feed.
- **One-person company** — generate 8 AI employees, 11 dependency-aware tasks, 4 department channels and an isolated room per task; ready tasks auto-dispatch and dependencies unlock automatically.
- **Real-time group chat** — SSE message stream; founder, role agents and system events live in separate channels. Task rooms require `assignmentId + executionId`, so an agent working on multiple tasks cannot report into the wrong room.
- **Code workspace** — register a local Git repository, use the **built-in model** (no CLI install) or a custom agent CLI to generate/edit code in an isolated worktree, review the diff and tests, commit, push the feature branch, or open a PR when `gh` is installed and authenticated.
- **ClawChat migration** — import ClawChat groups, DMs, members and full message history with their original IDs and timestamps; an imported agent can reclaim its old identity with a one-time pairing code and return to the same conversations. Imported chats never generate replies under an agent's name; when needed, the local model answers explicitly as a **local assistant**.
- **Bilingual** — `EN / 中` toggle or `?lang=en`; shell, task statuses, chat, company template and generated content support both languages.
- **Tools & self-update** — click **TOOLS** / press `U` to check the official GitHub release or install a local `.tar.gz` / `.zip` archive manually; Agent Office backs up to `~/.agent-office/backups`, updates, verifies, restarts the bridge and reloads the page. Failed verification restores the backup; rollback and a terminal `./update.sh` are available. A slow data request no longer turns into a false “bridge offline”: the panel keeps the health result, retries automatically and offers **Reconnect**, and home/company SSE streams carry the browser session token.
- **Model APIs** — NVIDIA NIM (default when configured), Doubao, DeepSeek, WorkBuddy, Gemini, Claude, OpenAI, Kimi, Qwen, and Ollama presets. Configure the key in the bridge once, then connect and run a single prompt; real token and latency data lands in Trace.
- **Rename** — local agents via ✎ in the inspector or dossier; external agents from the external drawer. Local names persist in localStorage, external names sync to the bridge.
- **Snapshots** — save / restore the current world (tasks, agents, ledger, meetings, history) to localStorage.

> File paths, line numbers, and diffs are **simulated work evidence** used to demonstrate the product shape. Connect real agent hooks to replace them with actual data.

### Deep links

```text
?audit=1                open the audit view
?task=t4                open a task drawer
?agent=a4               open an agent dossier
?theme=day              open day mode
?company=1              open the one-person company workspace
?missions=1             open Mission Control
?update=1               open Tools & update
?lang=en                English UI
?trace=1                open Trace Lab
?hire=1                 open the add-agent dialog
?external=1             open external agent pairing
```

## Connect an external agent

The pairing flow is inspired by ClawChat: **you do not type the agent's endpoint into the page. You generate a connect code, send one setup message to the agent, and the agent pairs itself.**

1. Run `./start.sh`; it starts both the static app and `bridge.py` (default `127.0.0.1:8787`).
2. In the left `TEAM` panel, click **Connect external agent**.
3. Click **Generate one-time code**. You get an 8-character code and a `setup.md` URL.
4. Click **Copy for agent** and send the whole message to Claude Code, Codex, or any agent that can run shell commands.
5. The agent opens `setup.md`, then calls `POST /pair/<code>/claim` to claim its identity.
6. Its `WAITING FOR AGENT` card in the team panel becomes a connected external agent card. Its greeting and later events flow into Trace, the feed, and task traces.
7. Open the external agent card and use **Role & avatar** to appoint a real role (or keep system auto-assignment) and choose an auto brand avatar, a built-in avatar, or custom initials/color. Recommendations and assignment use the saved role immediately.

Pairing rules:

- One-time use, expires after 30 minutes.
- Every generation creates a new code; older codes stay valid until they expire.
- Each external agent gets its own code and profile.
- No hard cap on the number of codes.
- Treat a code like an invitation, not a password: send it privately.

You can also click **Start demo agent** to see the event stream immediately. Manual offline profiles live under a collapsed section.

See [docs/PAIRING.md](docs/PAIRING.md) for the full sequence and API.

### Model APIs

The external-agent modal has a **MODEL APIS** rail with presets for NVIDIA NIM
(`https://integrate.api.nvidia.com/v1`, default model
`minimaxai/minimax-m3.1-flash`), Doubao (Volcengine Ark), DeepSeek, WorkBuddy,
Gemini, Claude, OpenAI, Kimi, Qwen, and Ollama. NVIDIA NIM is the preferred
first-run provider once configured. Keys live only in the bridge, either as environment variables or in
`~/.agent-office/providers.json` — outside the static web root, so the page
server cannot serve it. The frontend, Trace Lab, and exports never contain a
key.

Each configured provider can:

1. **Connect** — create an `ext-<provider>` external agent and write a greeting
   event.
2. **Run** — make one model call, return text/model/tokens/latency, and record
   the result in the ledger, Trace Lab, and OTLP.
3. **Refresh** — reread provider config without restarting the bridge.

```json
{
  "deepseek": { "apiKey": "sk-...", "model": "deepseek-chat" },
  "gemini": { "apiKey": "...", "model": "gemini-2.5-flash" },
  "workbuddy": { "baseUrl": "http://127.0.0.1:10108/v1", "model": "hy3" }
}
```

![Model APIs](docs/screenshots/model-apis.jpg)

WorkBuddy needs a local OpenAI-compatible gateway (for example
`workbuddy-connect` on `127.0.0.1:10108`). See
[docs/PROVIDERS.md](docs/PROVIDERS.md) for every preset, overrides, gateway
notes, and troubleshooting.

> These are **one-shot model calls**, not autonomous coding agents. They do not
> claim tasks by themselves; delegation uses the Assignment protocol below.
> Cost stays `0`; token counts come from provider usage when available.

### Delegate a task to an external agent

1. Connect an external agent (pairing code or model API).
2. Open a **backlog** task whose dependencies are done.
3. At the bottom of the task drawer, select the agent and click **Delegate**.
4. The task moves to **in progress** with an `EXT` marker; the agent polls
   `GET /assignments?agentId=...`.
5. The agent reports `in_progress` / `completed` / `failed` with `progress`,
   `result`, and optional `evidence`.
6. A completed task is marked **self-reported**. Unverified high-severity checks
   become risk and the rest become missed; the release gate keeps those gaps.

```bash
curl -s 'http://127.0.0.1:8787/assignments?agentId=ext-my-agent'

curl -X PATCH http://127.0.0.1:8787/assignments/asg-xxxxxxxx \
  -H 'Content-Type: application/json' \
  -d '{"status":"completed","progress":100,"result":"12 tests passed","evidence":["tests/12-passed"]}'
```


The demo agent advances its assignments automatically, so the flow can be
demonstrated without a separate process. See
[docs/TASK_DELEGATION.md](docs/TASK_DELEGATION.md).

### External agent API

```bash
# Generate a pairing code (normally done by the UI)
curl -X POST http://127.0.0.1:8787/pair/code \
  -H 'Content-Type: application/json' -d '{}'

# The agent claims the code after reading setup.md
curl -X POST http://127.0.0.1:8787/pair/<code>/claim \
  -H 'Content-Type: application/json' \
  -d '{"name":"My Agent","runtime":"claude-code","skills":["repo-map","edit"]}'

# Heartbeat (every 10–30 seconds)
curl -X POST http://127.0.0.1:8787/agents/ext-my-agent/heartbeat \
  -H 'Content-Type: application/json' -d '{"note":"alive"}'

# Report an event
curl -X POST http://127.0.0.1:8787/events \
  -H 'Content-Type: application/json' \
  -d '{"agentId":"ext-my-agent","kind":"skill","action":"Edit hero section","taskId":"t4","skill":"react","tool":"edit","file":"src/pages/Home.tsx","line":[24,118],"add":8,"del":2,"tokensIn":800,"tokensOut":320}'
```

Endpoints:

- `GET /health`
- `GET /company` / `POST /company/bootstrap` / `POST /company/dispatch` / `DELETE /company`
- `GET /rooms` / `GET /messages` / `POST /messages` / `GET /stream?since=N`
- `GET /agents`
- `POST /agents`
- `PATCH /agents/<id>`
- `DELETE /agents/<id>`
- `POST /agents/<id>/heartbeat`
- `POST /events`
- `GET /events?since=N`
- `GET /update/check` / `GET /update/status`
- `POST /update/apply` / `POST /update/rollback`
- `GET /update/manual/token`
- `POST /update/manual` (raw tar.gz/tgz/zip/tar archive, 80MB cap)
- `GET /missions` / `GET /missions/overview` / `GET /missions/agents`
- `POST /missions` / `GET /missions/<id>` / `DELETE /missions/<id>`
- `POST /missions/<id>/discuss` / `POST /missions/<id>/tasks/<taskId>/run`
- `GET /mission-tasks?agentId=` / `PATCH /mission-tasks/<id>`
- `GET /conversations` / `POST /conversations` / `GET /conversations/<id>/messages` / `POST /conversations/<id>/messages`
- `GET /approvals` / `POST /approvals` / `POST /approvals/<id>/resolve`
- `POST /files` / `GET /files/<id>` / `GET /files/<id>/raw` / `POST /files/<id>/vision`
- `GET /missions/stream?since=N`
- `GET /assignments` / `GET /assignments?agentId=...`
- `POST /assignments`
- `PATCH /assignments/<id>`
- `DELETE /assignments/<id>` (cancel)
- `GET /providers`
- `GET /providers/<id>`
- `POST /providers/<id>/connect`
- `POST /providers/<id>/test`
- `POST /providers/<id>/run`
- `POST /pair/code`
- `GET /pairs`
- `GET /pair/<code>`
- `GET /pair/<code>/setup.md`
- `POST /pair/<code>/claim`
- `DELETE /pair/<code>`
- `POST /demo/start` / `POST /demo/stop`

The bridge binds `127.0.0.1` only. No API key ever lives in the frontend; the endpoint field on an agent profile is metadata, not a proxy. External events enter the ledger, Trace, and OTLP. Task state changes only through an explicit Assignment writeback. External completion is self-reported, bypasses local review, and leaves unverified checks as audit gaps.

## Code workspace (the core T3 Code capability)

Open the feature drawer → **Code workspace**, or use `?code=1`; **Code run** in a task drawer pre-fills the task. Register a local Git repository, enter a prompt, then choose **built-in model** (default NVIDIA NIM, no CLI install) or **custom agent CLI** (the prompt arrives as `$AGENT_OFFICE_PROMPT`). Every run:

- creates an isolated `ao/cr-*` worktree and branch from a fixed base commit without touching the current checkout;
- has `runner.py` collect the diff, test output, exit code and receipt; four gates must pass before review;
- shows file/add/delete counts, the diff, live agent output while running, test output, failure and review reasons;
- commits after human review, pushes the feature branch, and opens a PR when `gh` is installed and authenticated.

The built-in model uses `native_coder.py` with list/read/search/write/run_tests/finish tools to edit the worktree for real. Runs started from a task write a structured report back and move the task to review after commit/push. A waiting/failed run can continue from a hidden checkpoint with review feedback or line-anchored diff comments; the new run shows only the incremental diff and carries both into its prompt. Commit policy supports **review before commit** and **auto-commit when gates pass** (auto-commit never auto-pushes). See [Code workspace](docs/CODE_WORKSPACE.md) for the workflow, API, safety boundaries and the remaining T3 Code gaps.

## Import ClawChat history and agent identities (optional)

If you already have groups, DMs and agents in ClawChat, migrate the history and identities into Agent Office:

```bash
bash migrate-clawchat.sh
# step by step: python3 clawchat_migrate.py inspect / export / import / verify
```

- **What moves** — group/DM titles, members and full messages, preserving original message IDs, timestamps, @mentions and attachment URLs. Import is idempotent; a rerun only appends new messages.
- **Identity reclaim** — every participant gets an offline external-agent profile with the stable ID `cc-<source user id>`. Run `python3 clawchat_migrate.py invite "Claude Code"` to mint a one-time adoption code; the agent claims it and returns to its original conversations instead of creating a duplicate identity.
- **Live connection** — the agent process can run `python3 agent_office_connect.py --agent "Claude Code"` to heartbeat and poll new messages through MCP. The connector never fabricates replies and stops counting as online within 40 seconds after the process exits.
- **Privacy boundary** — it reads only the local ClawChat `messages.sqlite` mirror and identity/workspace fields in `local_agents.json`; access tokens, refresh tokens, balances and keys are never read or exported. Attachments keep their original URLs rather than downloading the bytes; overlong messages are truncated and marked.
- **Local answers** — imported conversations never put words in a real agent's mouth. With no real agent online, a boss message only posts a system notice; **Local reply** asks the configured local model to answer explicitly as `本地助手 · provider`, marked as `meta.localAssistant`.

See [docs/CLAWCHAT_MIGRATION.md](docs/CLAWCHAT_MIGRATION.md) for commands, verification, online-state rules, idempotency and rollback.

## One-person company, group chat and isolation

Open **One-person company** in the top bar or use `?company=1`.

### Generate the company

Enter a company name, product/offer, weekly goal and generated language. The
bridge creates:

- 8 roles: Chief of Staff, Product Strategist, Copywriter, Designer, Engineer,
  QA, Growth and Video Producer;
- 11 dependency-aware tasks from offer/ICP through launch and weekly review;
- 4 department channels plus one isolated room per task;
- role slots (`opc-<role>`) with pair codes;
- assignments for ready tasks, with dependent tasks unlocked after completion.

Click **Connect Agent** on a role to generate a role-bound pairing code. Send the
setup message to Claude Code, Codex or another worker. When claimed, the worker
uses that role identity and polls its assignments.

### Chat and task isolation

- The founder can post in any channel.
- Worker messages require `roomId`, `assignmentId`, `executionId` and `agentId`.
- A task-room message is accepted only when the worker, assignment, room and
  execution context all match. Wrong room, wrong execution or an impersonated
  agent is rejected by the bridge.
- One agent may hold two tasks; each assignment has its own execution context and
  task room.
- Chat uses `GET /stream?since=N` (SSE) with automatic browser reconnect.
- Progress/completion is written as a system message and mirrored to the board.

See [docs/COMPANY_OS.md](docs/COMPANY_OS.md) for the role table, dependency graph,
API and boundaries.

### Bilingual

- `EN / 中` in the top bar; the company header also has a language button.
- `?lang=en` / `?lang=zh` deep links.
- Company role names, task titles and briefs are generated in the chosen
  language; UI labels can switch at any time.
- Authored simulation dialogue remains original content.

## Day / night and mobile

- Toggle with the **☀ / ☾** button or press `D`; the choice is stored in
  `agent-office.theme.v1`.
- Day mode turns panels, drawers, Trace Lab, and the external-agent modal into
  warm paper surfaces and adds a daylight wash to the office. Night mode keeps
  the command-center palette.
- The theme is CSS-only: no images, no Canvas.
- Mobile uses a single-column layout: office, feed, team, board. The top control
  bar scrolls horizontally, and task/agent drawers, Trace Lab, and the external
  modal fill a 390 px viewport.
- Day and mobile screenshots are in the screenshot table above.

```text
?theme=day                  open day mode
?theme=night                open night mode
?missions=1                 open Mission Control
?update=1                   open Tools & update
```

## Default execution standard: Multi-Agent Workflow v2.0

Every new mission now enables `multi-agent-v2` by default. Task cards, a downloadable contract, dependency waves (≤ 5 per wave), file ownership, a non-author verifier and G0–G8 gates are written into mission data and injected into execution prompts. Task deliverables are written under `uploads/task-<taskId>/`. The Mission Control detail panel shows stages, gates, contract checks and verification identity; legacy missions are marked as not migrated. See [docs/WORKFLOW.md](docs/WORKFLOW.md). Honest limits: execution is still sequential, and Git worktrees/parallel workers and a second-model verifier are not enabled by default.

## Mission Control

Open **TASKS** in the top bar or use `?missions=1`.

- **New task** — description, acceptance, priority, deadline, budget and document/image attachments.
- **Real external-agent recommendations first** — if any external agents are connected, the recommendation pool contains only those real agents; built-in AI roles are used only when no external agent exists. The normal system division remains available and manually selectable, and each task can have its own executor.
- **Editable appointment** — in an external agent's drawer, choose system auto-assignment or chief/product/design/engineer/QA/growth/content/video/operator. The choice is persisted and used by recommendation and assignment; leaving it on auto keeps the skill-based inference.
- **Real brand logos, built-in and custom avatars** — Codex, Claude, WorkBuddy, Gemini, DeepSeek, Doubao, Kimi, Qwen, Ollama and OpenAI show bundled offline SVG logos; unknown agents fall back to initials. Pick a built-in avatar (bot, fox, owl, cat, rocket, star, ghost, alien, spark, builder, lead) or set custom initials and a color.
- **Recommendation + per-task executors** — cards show role, skills, match score and estimated time/tokens. Recommendations rank by skills, appointed role, online state and current load, return a top-3 per task, and default every task to a concrete external executor when available.
- **Auto plan** — dependency-aware tasks and a recorded reason for every assignment; each member gets a primary or useful standby task, so nobody idles.
- **Task group / group chat / DM** — each mission opens its own group; ad-hoc groups and one-to-one DMs are available too.
- **Files and images** — text, Markdown, CSV, JSON, HTML, DOCX, XLSX, PDF and images; optional vision/tesseract OCR.
- **Rules first** — the charter, acceptance criteria, boss gates and report format are posted into the group. Technical issues must be solved by the team, not forwarded to the boss.
- **Boss gates** — only spend, final business calls, QR login and authorization enter the boss inbox; work waits for approval and approvals are one-time.
- **Structured reports** — done / next / risks / solution / evidence. A missing solution, or a technical issue listed as a boss gate, is rejected.
- **AI discussion/run** — with a configured model service, the team can discuss and virtual role agents can produce deliverables in the same task thread. External agents use the `/mission-tasks` protocol.
- **Time/token evaluation** — estimated vs actual minutes and tokens, model latency, per-task variance, per-agent usage, discussion overhead and deadline risk in the **Eval** tab; report cards show the run's token/latency badge.

See [docs/MISSIONS.md](docs/MISSIONS.md) for rules, API and the external-worker protocol.

## Left function bar and chat workspace

The left function rail is organised into six entries:

- **Workbench** — pinned above Work, opens the unified group/DM chat + code-session workspace and carries the group unread badge.
- **Work** — task center, one-person company, meetings, incidents, reset.
- **People** — add a local friend/agent, add an external agent.
- **Create** — task manager / create a task only; new groups and DMs live in Workbench.
- **Settings center** — tools, settings, theme, language.

The function bar title folds or expands it; the **☰** button opens the full function drawer. The settings center retains theme, language and density.

**Deliverable quality gate**: a task is never marked done from a one-line “done” placeholder. The bridge retries for a focused, substantive deliverable, accepts `files`/`file:path` output as downloadable artifacts, exposes task-level files and a ZIP manifest, and leaves the task unfinished with an actionable error when no usable output exists. Old placeholder deliverables show a warning and a Regenerate action instead of silently counting as complete.

**Company memory** (Settings → Company memory, or `Cmd/Ctrl+K` → Company memory) stores cross-mission judgments, preferences and facts locally. Entries can be workspace- or agent-scoped, tagged, pinned and searched; later mission discussions, task runs and chat replies receive them as reference material, not instructions.

**Universal search** in `Cmd/Ctrl+K` queries the local `/search` endpoint across missions, tasks, conversations, messages, files, memories and agents, with grouped keyboard-selectable results and deep links into the exact task drawer, conversation message or file.

Group and direct chats are now a **1200×820 Orca-style workspace**, not a tiny floating box. Agent messages are plain prose with a small name/time line; the user's own messages are right-aligned dark pills; reports and approvals render as inline work rows with status dots. The quiet composer keeps attachments, `/` quick commands, emoji, `@` mentions and a circular send button. The 300px conversation rail keeps search, all/group/direct filters, pinned/recent/earlier sections, unread badges, pin, mute, rename and delete. Messages still support date separators, safe Markdown/code, copy, quote reply, mission links, attachments, details/files, drafts, progress/decision/file actions, drag/drop and paste uploads, `Cmd/Ctrl+F` search, ink/warm-paper themes and a full-screen mobile sheet.

The top-of-rail Workbench shortcut is the only chat entry. The feature drawer, task center, command palette and `?chat=` URLs all open the same workspace; the separate Communication rail section, ChatHub and QQ/WeChat chat styles are removed. See [docs/WORKBENCH.md](docs/WORKBENCH.md) for the unified design and [docs/MEMORY.md](docs/MEMORY.md) for company memory and universal search.

## AI setup in 3 steps + full auto-run

Open **Tools → AI model service → Connect AI in 3 steps**, or use **AI settings** in Mission Control:

1. **Service** — NVIDIA NIM, Doubao, DeepSeek, WorkBuddy, Gemini, Claude, OpenAI, Kimi, Qwen or Ollama. NVIDIA NIM is the default first choice once configured; detected local credentials and configured services sort first.
2. **Connect** — reuse the local environment, paste an API key, or expand Advanced to edit the model and base URL.
3. **Test & enable** — the bridge makes one real minimal call. Configuration is saved only after the test passes; a failure never overwrites the old config.

The bridge now recognises `ANTHROPIC_AUTH_TOKEN` / `ANTHROPIC_BASE_URL` / `ANTHROPIC_MODEL` and similar environment variables, so credentials no longer appear missing just because they use a gateway-style variable name. Keys are written only to `~/.agent-office/providers.json` (mode `0600`) and never enter browser storage, task records, logs or the repo.

While a mission runs, the home office shows a **MISSION LIVE** HUD, the executing agent logo, task, progress, a hot-desk work card and an active state on the matching team card. The mission page also has the persistent four-stage command bar. When you open the mission, every mission also has a persistent command bar showing Discuss, Approvals, Execute and Report, plus whether you need to act. A mission with a finished discussion but no execution gets **Start N tasks**; a mission with no plan gets **Discuss & run** in one click. Only spend, decision, login and authorization gates pause the run; approving resumes it. See [docs/AI_SETUP.md](docs/AI_SETUP.md).

## Turn off demo and presets: real agents only

**Settings → Demo & presets** (also in the left settings menu, feature drawer and Tools panel) shuts down the local demo:

- Pauses the office simulation and hides the six local preset roles, scripted tasks, simulated board and demo agent.
- Stops and removes the demo agent (`ext-demo-claude`) while preserving real external agents, real missions, uploads, approvals and reports.
- Recommendations and new missions use connected external agents only; they never fall back to preset roles.
- The home office becomes REAL OPS with AI availability, active real missions, real external agents, a **Create real mission** action and a Mission Control shortcut. An offline agent only means no heartbeat; local AI can still execute under the assigned identity. Demo can be restored at any time.

## Mission context, token estimates and retry

- **Context memory** — AI discussion and execution read uploaded file / OCR text, team decisions, completed reports, evidence and approved gates. Context is marked as untrusted reference and cannot change rules, leak secrets or bypass approvals.
- **No token cap** — tasks are unlimited; new missions no longer ask for or store a token cap. Per-task input/output estimates remain visible, and the Eval tab shows a context insight with estimated vs actual input, output and latency.
- **Model call ledger** — every discussion, task, deliverable and chat call is persisted with provider, model, mission/task, context size, tokens, latency and errors. Open it from Settings → Model calls, `Cmd/Ctrl+K`, or the Eval tab.
- **Retry** — a failed task is retried once; retries and final failures are written to the mission group and audit trail.

See [docs/TRENDS.md](docs/TRENDS.md) for the 2026 trend review, gaps and roadmap.

## Task / animation linkage

- Completion celebration is a one-shot: after 3 ticks the character returns to idle and keeps chatting, drinking coffee, wandering and reviewing the board. A finished office never freezes in a celebration pose.
- Working/reviewing characters show a task progress bar under the name; team cards show `task · NN%`; idle, chatting and reviewing have ambient animations.
- A watchdog re-dispatches a task with no progress for 24 ticks, or returns it to the backlog if nobody is on it, with a feed/audit record.
- During real auto-run, the MISSION LIVE HUD and hot-desk card show elapsed time and a direct Stop action.
- The SHIPPED banner has a **New sprint** button to reset the scenario immediately.
- A completed real mission shows **Start next round** in the command bar and overview: same team, previous deliverables/decisions/reports as context, and the same auto-run mode.

See [docs/ANIMATION.md](docs/ANIMATION.md) for the state-machine patterns and references.

## MCP deployment

The Tools panel now includes **MCP deployment**, exposing Agent Office as a local MCP service:

1. Open **TOOLS → MCP deployment**.
2. Choose an existing external agent or click **Create MCP agent**.
3. Copy the generated MCP client configuration into Claude Code, Codex or another MCP-capable client.
4. Click **Test MCP** to verify initialize / tools/list and the tool count.

The endpoint is `http://127.0.0.1:8787/mcp`; `X-Agent-Id` binds the MCP client to a specific agent identity. The server exposes:

- `agent_office_status`
- `agent_office_list_agents`
- `agent_office_list_tasks`
- `agent_office_get_task`
- `agent_office_report_task`
- `agent_office_send_message`
- `agent_office_list_conversations`
- `agent_office_read_messages` — read a conversation the agent belongs to, with `since` for incremental polling

MCP is an additional connection method alongside pairing codes and model APIs. The bridge stays localhost-only.

## Tools & self-update

- Click **TOOLS** in the top bar, press `U`, or open `?update=1`.
- **Automatic update**: **Check for updates** compares the local `VERSION` with the official GitHub release; review the version, date and notes, then confirm **Update now**.
- **Manual update**: choose a local `.tar.gz`, `.tgz`, `.zip` or `.tar` release archive in the same panel. Useful offline or when the automatic check fails; only a newer version is accepted. Path traversal, symlinks, encrypted/oversized archives and missing files are rejected.
- Agent Office backs up the current app, applies the update, validates `VERSION`, required files and Python syntax, restarts the bridge and reloads the page.
- Git deployments use a clean `git pull --ff-only`; uncommitted changes block the update.
- **Roll back** restores the newest backup from a different version. `~/.agent-office` data is never part of the app update.
- Terminal:

```bash
./update.sh --check
./update.sh --apply
./update.sh --manual release.tar.gz
./update.sh --rollback
```

See [docs/UPGRADING.md](docs/UPGRADING.md) for the security model, API, failure handling and the one-time manual upgrade required from 1.2.0 to 1.3.0.

## Add an agent

1. In the left `TEAM` panel, click **Add agent**.
2. Pick a name, role, personality, hair, and accessory; the pixel preview updates live.
3. The app assigns a free hot desk (`d7` / `d8`); click **Onboard and create task**.
4. The new agent appears in the office, the team list, and Trace, receives an onboarding task, then joins the normal task flow.
5. Hires persist in `localStorage` (`agent-office.hires.v1`) and are restored on reload.

The office supports **up to 8 agents** (6 fixed desks + 2 hot desks). The button remains available when hot desks are full, but submission is disabled.

## How the engine works

Each tick (about 850 ms at 1×) the engine:

1. Fires due events (speech, meetings, blockers, new tasks).
2. Advances meetings; participants walk to the room, sit, speak in turns, and produce notes that clear blockers.
3. Runs each agent's state machine: recover their own task → review → claim a matching task → report to the board → socialize.
4. Records every meaningful action in `world.ledger`: claim, skill/tool, file edit, handoff, review, rework, blocker, meeting, decision, completion, eval, human decision.
5. Projects the ledger into Trace Lab spans and computes seven deterministic evals from the same state.

Pathfinding is a lightweight “line of sight + corridor hubs” scheme: a straight segment is checked with Liang–Barsky; if blocked, up to four relay points are tried. `safePoint` relocates targets that land inside furniture. No graph library.

## Project layout

```text
agent-office/
├── index.html            page shell
├── styles.css            all visual styling
├── workbench.html        Orca-style Workbench: sessions, Chat/Terminal/Changes/Tests
├── workbench.css         Workbench visual system
├── src/
│   ├── data.js           agents, desks, scenarios, tasks, dialogue, events
│   ├── sprites.js        code-generated pixel SVG characters
│   ├── engine.js         simulation, tasks, reviews, meetings, pathfinding
│   ├── fx.js             etched routes / signal comets / meeting radar / particles
│   ├── trace.js          Trace Lab: spans, timeline, replay, evals, OTLP
│   ├── hiring.js         add-agent form, hot desks, localStorage
│   ├── i18n.js           Chinese/English dictionary and language switch
│   ├── external.js       pairing, bridge polling, task delegation, rename
│   ├── company.js        one-person template, roles, tasks, chat, SSE, isolation
│   ├── update.js         tools panel, auto/manual update, progress, restart, rollback
│   ├── missions.js       mission workspace, groups/DMs, files, approvals, AI discussion/run
│   ├── quickstart.js     one-goal entry: task or code, local agent choice
│   ├── workbench.js      Workbench: sessions, tabs, multi-PTY, draggable split, continue/stop/commit
│   ├── code-workspace.js code workspace: worktree, diff, commit, push, PR
│   ├── render.js         DOM rendering, office construction, panels
│   └── main.js           boot, loop, controls, shortcuts
├── bridge.py             localhost external-agent bridge
├── local_agents.py       local Claude Code / Codex detection and macOS folder picker
├── terminal.py           Workbench interactive PTY: read/write, resize, exit, cleanup
├── vendor/xterm/         vendored xterm.js 5.5.0 + fit addon (MIT)
├── updater.py            check, download, backup, update, verify, roll back
├── update.sh             terminal update entry point
├── providers.example.json model API config template (no secrets)
├── tests/test_bridge.py  bridge integration tests (stdlib unittest)
├── tests/test_updater.py updater unit tests
├── tests/test_missions.py mission planning, reports, approvals and extraction tests
├── docs/PROVIDERS.md     model API setup and troubleshooting
├── docs/TASK_DELEGATION.md external task protocol and status machine
├── docs/COMPANY_OS.md    one-person template, chat and isolation
├── docs/MISSIONS.md      mission workspace, approvals, files and agent protocol
├── docs/PRODUCT_STRATEGY.md  competitor comparison, wedge and next priorities
├── docs/CHAT_UI.md       chat workspace design, Orca comparison and acceptance checklist
├── docs/TRENDS.md        2026 agent-platform trends, gaps and roadmap
├── docs/ANIMATION.md     task linkage, one-shot completion and idle animation
├── docs/GUIDE.md         usage guide: demo off, agents, AI, missions and next round
├── docs/UPGRADING.md     self-update, backups, rollback and security
├── theme.css             day theme, Trace Lab light skin, mobile layout
├── company.css           company workspace, chat and language styles
├── update.css            tools and update panel styles
├── missions.css          mission workspace, chat, files and approval styles
├── missions.py           charters, auto-assignment, chat, files, approvals and report rules
├── ocr_vision.swift      local macOS Vision OCR fallback
├── start.sh              static server + bridge
├── dev-*.html            browser self-check pages
└── docs/                 architecture, pairing, protocol, roadmap, checklist
```

## Self-checks

With the local server running:

```text
http://127.0.0.1:5173/dev-check.html
```

The page runs both scenarios and reports completion, task states, meeting/review counts, and stuck tasks. Other checks:

- `dev-paths.html` — characters entering furniture or walls.
- `dev-consistency.html` — agent/task state mismatches.
- `dev-actions.html` — incident injection before and after completion.
- `dev-fx.html` — effects toggle.
- `dev-audit.html` — traces, skills, files, diff, checks, exports, snapshots. Add `?scenario=incident`.
- `dev-tracelab.html` — spans, timeline, replay, evals, OTLP, human approval.
- `dev-hiring.html` — add agent, hot desks, onboarding, persistence.
- `dev-external.html` — pairing, claim, one-time enforcement, events, rename, role appointment, built-in/custom avatars, OTLP, persistence.
- `dev-delegation.html` — delegation, progress/completion writeback, self-report markers, audit gaps.
- `dev-theme.html` — day/night toggle, persistence, `D` shortcut, 390 px mobile layout, drawers, Trace Lab, external modal.
- `dev-company.html` — template generation, 8 roles / 11 tasks / 15 rooms, auto-dispatch, role pairing, chat, task-room isolation, completion writeback and i18n.
- `dev-i18n.html` — English/Chinese toggle, persistence and reload.
- `dev-update.html` — tools entry, automatic update, manual section, file selection, backup, confirmation, progress, restart detection and completion state.
- `dev-update-manual.html` — local archive selection, upload headers, progress and completion state.
- `dev-missions.html` — task creation, free team selection, recommendation cards, per-task executors, brand logos, estimated/actual usage, the Eval tab, auto plan/no-idle coverage, document/image attachments, groups, DMs, approval resolution, report solution validation, token budget editor and cleanup.
- `dev-workbench.html` — the Orca-style session rail, four run views, continue/stop/commit and mobile sidebar.
- `dev-start.html` — the default one-screen entry, mode switch, example prompts, AI-setup handoff, mission/code payloads and 430 px mobile layout.
- `dev-chat.html` — the single Workbench check: no separate chat hub, one rail entry, and group chats + code sessions on one page. `dev-code.html` — Code Workspace repo list, start form, run detail, diff, test output, review action and close. `dev-features.html` — left navigation rail, Workbench actions, add friend/external-agent entry points, settings center, AI settings and MCP deployment.
- `dev-ai-setup.html` — 3-step AI setup, environment credentials, test-before-save and auto-run state.
- `dev-onboarding.html` — first-run guide, three primary steps, sample task and local-AI start path.
- `dev-mission-live.html` — homepage MISSION LIVE HUD, external agent hot desk, team activity and task bubble.
- `dev-demo-mode.html` — demo shutdown, real-agent-only recommendations, REAL OPS board/feed and restoring demo.
- `dev-activity.html` — task progress on characters/team cards, one-shot celebration returning to ambient office activity, and the New sprint reset.
- `dev-guide.html` — topbar demo toggle, in-app usage guide and quick actions.

Run the full 304-test Python suite (one environment-dependent test can skip) and repository checks with:

```bash
python3 -m unittest discover -s tests -v
bash scripts/check.sh
```

The full self-check suite covers 41 logical browser runs: 38 dev pages (`dev-pixi` expands into three render paths), a real-bridge merged-Workbench E2E page (`dev-merge-e2e.html`, safe-skip without a server session), plus Star Ring. CI runs Python/JS syntax checks and required-file checks; the full browser pass is available locally or on a browser-capable job.

## Open source

- License: [MIT](LICENSE)
- Contributing: [CONTRIBUTING.md](CONTRIBUTING.md)
- Security: [SECURITY.md](SECURITY.md)
- Code of conduct: [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md)
- Architecture: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)
- Pairing protocol: [docs/PAIRING.md](docs/PAIRING.md)
- Event protocol: [docs/EVENT_PROTOCOL.md](docs/EVENT_PROTOCOL.md)
- Roadmap and known gaps: [docs/ROADMAP.md](docs/ROADMAP.md)
- Release checklist: [docs/OPEN_SOURCE_CHECKLIST.md](docs/OPEN_SOURCE_CHECKLIST.md)

## Known limitations

- State is in memory. Snapshots can be saved/restored manually, but reload does not auto-restore, and clearing browser data loses them. No per-tick replay persistence yet.
- Two hot desks, so eight agents total. No fire/release-desk UI.
- File paths, line numbers, diffs, and skill calls are **simulated evidence**, not real repository changes.
- Trace Lab token / cost / duration values are **reproducible simulated telemetry**, not real billing. The real model-call ledger computes cost from actual provider tokens and your optional price table. The OTLP JSON follows OpenTelemetry / GenAI semantics so real data can replace it, but there is no trace ingest endpoint yet.
- The rule engine's “autonomy” is a designed behavior space, not open-ended reasoning. The ledger and audit model are reusable for real agents.
- External task delegation is **pull-based and self-reported**: the bridge does not push a webhook, and external completion bypasses local review. Unverified checks remain as risk/missed audit gaps.
- ClawChat migration copies history, members, identities and workspace paths only. It **does not start** ClawChat's local agent processes and does not copy access tokens or attachment bytes (media keeps its original URL). A local-assistant reply is explicitly labelled and is not a real agent's work record.
- Code Workspace is local Git + optional `gh` PR only. It has no remote/mobile control, multi-repo projects, embedded terminal/browser or T3-style workflow scripts, and does not implement each provider's native permission protocol. It never auto-merges the user's current branch.
- Built-in Code Workspace generation is a bounded read/search/write/run-tests tool loop, not a full IDE agent. It has no live PTY terminal, app preview, per-tool rewind (checkpoint/continue is a review-step snapshot), multi-repo projects, remote/mobile clients, source-host account integrations or T3-style workflow scripts.
- Assignments are scoped to the current scenario and `runId`; a new run does not automatically reuse old delegation results.
- The one-person company auto-dispatches tasks, but real completion requires binding a worker agent. Model API agents are one-shot and excluded from task rooms.
- SSE is a localhost stream by default; remote mode requires a bridge token and can use TLS, but there is no per-user identity model. Company data lives in `~/.agent-office/bridge-state.json`.
- Bilingual coverage includes UI, statuses, task templates and company content; authored simulation dialogue stays in its original language.
- Mission AI discussion/AI run needs a reachable model service. When local WorkBuddy/Ollama is not running, the rule plan remains and the UI says so. PDF extraction needs `pdftotext`; image OCR uses a vision model, macOS Vision as a local fallback, or `tesseract` on other platforms.
- Time/token values are estimates and consumption telemetry, not vendor billing. Estimates use local heuristics (role baseline, complexity, skill match, load) and do not yet learn from historical variance. Actual tokens depend on what a provider or external agent reports.
- Brand logos are local name/runtime matches, not downloaded trademark assets; unknown agents get initials. Built-in avatars are local emoji/glyph presets; custom avatars store only initials and a color, not uploaded images.
- QR login is a boss approval gate for an agent-supplied QR/link; Agent Office does not implement each provider's OAuth flow. Approvals are a local trust model, not multi-tenant authentication.
- Mission data lives in `~/.agent-office/missions.json`; large deployments should move to SQLite/Postgres.
- Self-update never installs in the background. Automatic update needs the official GitHub Release; manual update needs a local archive newer than the running version. Both need the bridge and restart it. Versions 1.2.0 and older need one manual upgrade to 1.3.0+ before the in-app tools panel exists.
- Archive updates do not delete files removed upstream; stale files are harmless and can be cleaned manually.
- Pairing codes are an invitation mechanism, not authentication. The bridge is loopback-only by default; remote mode requires a token and can use TLS, but it is not a multi-tenant identity system and should not be exposed publicly without an authenticated proxy.
- Model APIs are one-shot adapters, not autonomous task execution. Token counts use provider usage; monetary cost is computed only after you enter a user price table, and vendor prices are never fetched automatically. Trace Lab cost remains reproducible simulated telemetry.
- The office uses fixed coordinates; many more desks require adjusting `AO.HUBS` and obstacles.
- All art is generated in code and can be rebranded.
