# Event Protocol

## Contract versioning (v1)

Agent Office event surfaces are additive within `contractVersion = 1` /
`schemaVersion = 1`:

- Run SSE frames from `GET /orchestration/runs/<id>/stream` include
  `schemaVersion` and `contractVersion` at the top level of `ready`, `update`,
  and `end` JSON payloads.
- `GET /orchestration/runs/<id>/transcript` includes both fields at the top
  level while keeping `run`, `tasks`, `dispatches`, `workers`, and existing
  coordinator fields unchanged.
- `GET /events` includes both fields in the response envelope, and every
  returned event object includes them (newly written events persist them).

Example SSE frame:

```text
id: 1
event: ready
data: {"runId":"run-abc123","seq":1,"schemaVersion":1,"contractVersion":1}
```

Old clients must ignore unknown fields. Clients that need strict validation can
read `contractVersion`; see [API_CONTRACTS.md](API_CONTRACTS.md) for the
complete contract, error shape, idempotency headers, and migration rules.
Within v1, fields may only be added; a breaking rename/removal requires a new
`contractVersion`.

## Agent identity

```json
{
  "id": "ext-a1b2c3d4",
  "name": "Claude Code · Remote",
  "runtime": "deepseek",
  "provider": "deepseek",
  "model": "deepseek-chat",
  "endpoint": "https://api.deepseek.com/v1",
  "skills": ["chat", "coding", "reasoning"],
  "note": "external agent",
  "status": "online"
}
```

## Heartbeat

```http
POST /agents/<id>/heartbeat
Content-Type: application/json

{"note":"alive"}
```

An agent is online for 40 seconds after its last heartbeat (demo agents follow the demo flag).

## Event

```json
{
  "agentId": "ext-a1b2c3d4",
  "kind": "skill",
  "action": "modify hero empty state",
  "taskId": "t4",
  "skill": "react",
  "tool": "edit",
  "file": "src/components/Hero.tsx",
  "line": [1, 142],
  "add": 8,
  "del": 3,
  "note": "external agent event",
  "tokensIn": 980,
  "tokensOut": 510,
  "cost": 0.010,
  "durationMs": 2100,
  "model": "deepseek-chat",
  "provider": "deepseek"
}
```

```http
POST /events
Content-Type: application/json
```

The bridge adds `id`, `ts`, `agentName`, `runtime`, `provider` (when known) and `external: true`.
Events also carry `schemaVersion: 1` and `contractVersion: 1`; legacy stored
events receive these additive fields when read from `GET /events`.

## Mapping into Agent Office

`external.js` polls `GET /events?since=N` and calls `engine.ingestExternalEvent()`. The event is appended to `world.ledger` with:

- `external: true`
- `externalId: "ext:<bridge-event-id>"` for dedupe
- `agentName`, `runtime`
- `provider` when the event came from a model API adapter
- supplied token/cost/duration/model fields

It is then visible in:

- Live Feed (`work` message + ledger filter)
- Trace Lab (`EXT` filter, external span detail)
- task trace when `taskId` matches
- OTLP export (`agentops.external=true`, `gen_ai.agent.name`, usage attributes)

## Current boundary

External events do **not** change `task.status`, `task.progress` or checks. They are evidence/observability only. A future protocol can add explicit task commands with validation and an approval path.

## OTLP

`engine.otlp()` emits `resourceSpans[].scopeSpans[].spans[]` with:

- `gen_ai.operation.name`
- `gen_ai.agent.name` / `gen_ai.agent.id`
- `gen_ai.request.model`
- `gen_ai.usage.input_tokens` / `output_tokens` / `total_tokens` / `cost_usd`
- `gen_ai.tool.name`, `gen_ai.skill.name`
- `code.filepath`, `code.lineno`, `code.lines.added`, `code.lines.removed`
- `openinference.span.kind`
- `agentops.external`, `agentops.runtime`, `agentops.provider`, `agentops.event.kind`, `agentops.event.status`

## Assignment events

A delegated task produces normal external events:

- `handoff` — created by `POST /assignments`
- `skill` — progress updates from `PATCH /assignments/<id>`
- `complete` — completion with `result` and `evidence`
- `risk` — failure or cancellation

The browser mirrors the bridge assignment into `task.status`, `task.progress`,
`task.externalName`, `task.externalAssignmentId`, `task.externalResult` and
`task.externalEvidence`. A completed external task is marked `done` but its
unverified checks are finalized as risk/missed. See
[TASK_DELEGATION.md](TASK_DELEGATION.md).

## Company rooms and execution isolation

A one-person company creates department rooms and one room per task. A worker
message is accepted only with the assignment's execution context:

```json
{
  "agentId": "opc-product",
  "roomId": "opc-task-t1",
  "assignmentId": "asg-...",
  "executionId": "exec-...",
  "content": "Offer draft is ready."
}
```

The bridge returns 400 if the agent, room, assignment or executionId do not
match. The same worker may hold multiple assignments, but each has a distinct
`executionId` and room. `GET /stream?since=N` streams chat messages over SSE.
See [COMPANY_OS.md](COMPANY_OS.md).

## Model API adapter

`POST /providers/<id>/run` makes one model call and then emits a normal external
event:

```json
{
  "kind": "skill",
  "skill": "model-call",
  "tool": "deepseek",
  "provider": "deepseek",
  "model": "deepseek-chat",
  "tokensIn": 42,
  "tokensOut": 18,
  "durationMs": 1300
}
```

The response text is stored in `action` (truncated) and `note` (up to 500
characters). This is still observability-only: it does not claim or complete a
simulation task. See [PROVIDERS.md](PROVIDERS.md).
