# Harmes

> Give a group of agents one shared goal — the freedom to collaborate, and a checkable record of every collaboration.

English | [中文](README.zh.md)

## Features

Harmes is a multi-agent team runtime built on top of OpenCode: every member runs in its own root OpenCode Session, claims tasks autonomously around one shared goal, communicates, verifies peers and delivers — while team state, messages, budgets and events stay inspectable.

The repository has four parts: `plugin/` (the OpenCode plugin, main implementation), `harmes/` (Python mechanism prototype), `tools/` (experiment and acceptance tooling), and `docs/` + `out/` (documentation and evidence).

### OpenCode plugin (`plugin/`)

**Teams and goals**

- Shared goal, acceptance criteria and constraints; goal changes bump the version and notify every member
- Each member has its own root OpenCode Session and inbox; a team has at most 16 members
- Initial member count follows the task count (1 task → 2 members; 2–16 tasks → one seat per task); the team grows automatically as new tasks arrive and never shrinks
- Ongoing teams (`ongoing: true`): the same members are reused across rounds, accept additional tasks, and can finish explicitly; a finished team can be handed over to a new team with `handoverFrom`

**Tasks and verification**

- Task creation, claim, release, completion, handoff, evidence-backed merge/cancel, and dependency gates
- Peer verification: nobody may verify their own task, and evidence is required
- Incremental work-record reading (`afterEventSeq`) to realign quickly after context loss
- Members share their current intent (`team_set_intent`); idle members are woken only when needed
- Team management: `team_create / team_list / team_status / team_pause / team_resume / team_cancel / team_result / team_record_acceptance`
- Independent acceptance results are recorded explicitly and persisted without changing team `reward`

**Communication**

- Direct messages, broadcasts, help requests, help offers, proposals and challenges (`finding` and challenges require evidence)
- Asynchronous delivery (`steer` / `queue`); unread tracking and read receipts (`team_observe markRead:true`)
- Notification coalescing, deduplication and rate limiting so notices never crowd out the collaboration budget

**Budgets and lifecycle**

- Per-member token delta ledger: 200,000 new tokens per member by default (cache reads are not charged to the member); shared team-wide `tokenBudget` is also supported
- Tiered reminders at 75% / 95%, critical level blocks new tasks, exhaustion triggers `budget_exhausted` and interrupts all members
- Pause / resume / cancel; member `busy / idle / offline / interrupted / resumed` events aligned with real session state
- Team state is persisted in KV; events stream over SSE with monotonic sequence numbers (`rpc.harmes.team.event`)

**Collaborative file locks**

- `team_lock_file / team_unlock_file`: path normalization, conflict reports the owner, automatic release on task completion, transfer on handoff

**Read-only team panel (experimental)**

- `plugin/gui/`: OpenCode GUI plugin (contract 1.23) with member / task / activity / acceptance / resource / team-info views and multi-level details; lets a manager add a task to an ongoing team
- `tools/panel-demo/`: offline interactive prototype (demo data only, not connected to real teams)

**Tools and RPC**

- 27 `team_*` tools: 17 member, 2 file-lock, 8 management
- 13 `harmes.team` RPC methods: `create`, `get`, `list`, `observe`, `cancel`, `setGoal`, `tell`, `pause`, `resume`, `panelScope`, `panelSnapshot`, `panelEvents`, `panelAddTask`

### Python prototype (`harmes/`)

- Standard-library mechanism simulator: shared world state, peer messaging, tasks and file leases, dynamic team size, team memory, challenge/rework, independent acceptance, retrospective, event replay
- Two repeatable scenarios and a benchmark (`run_demo.py`, `run_benchmark.py`)

### Tooling (`tools/`)

- `first-task/`: first-task contract, 6-check independent acceptor (`accept.ts`), evidence recorder (`record.ts`), fake-host dry run (`dryrun.ts`) and runbook (`RUNBOOK.md`)
- `small-tasks/`: contracts, acceptance, evidence and dry runs for two small collaboration tasks (independent exploration / private-information aggregation)
- `preflight-stub/`: model-free preflight against a real OpenCode host plus a local stub provider
- `panel-demo/`: offline panel prototype and CDP checks
- `skills/`: sync repository skills into OpenCode discovery directories

## Usage

### Requirements

- Python 3.10+
- Node 22+
- OpenCode v2.7.0 (only needed to load the plugin into a real host)

Local tests need no third-party dependencies and never call model APIs.

### Run locally

```bash
# Python prototype
python run_demo.py                          # two simulated scenarios
python run_benchmark.py                     # 2 scenarios x 4 modes benchmark
python -m unittest discover -s tests        # 26 regression tests

# OpenCode plugin (fake host, no model calls)
cd plugin && node --test test/*.test.ts && cd ..

# First-task toolchain
node --test tools/first-task/*.test.ts
node tools/first-task/dryrun.ts
node tools/first-task/accept.ts <deliverable-dir> --out acceptance.json

# Small collaboration tasks
node --test tools/small-tasks/*.test.ts
node tools/small-tasks/run.ts

# Model-free preflight against a real host (requires opencode v2.7.0 locally)
node tools/preflight-stub/run.mjs

# Panel prototype and skills sync
node tools/panel-demo/build.mjs --check
node tools/panel-demo/verify.mjs --no-shots
node tools/skills/sync.mjs --check          # add --global to also sync to ~/.config/opencode/skills
```

### Load the plugin in OpenCode

Add the plugin path to `opencode.json` in the OpenCode config directory:

```json
{ "plugins": ["file:///E:/hermes/plugin"] }
```

Start `opencode serve --hostname 127.0.0.1 --port 4096` and check `GET /api/plugin`: once `harmes.team` shows `active`, the plugin is loaded.

The GUI panel is an experimental plugin (`plugin/gui/plugin.toml`); see `docs/PANEL.md` for details.

### Work with a team

In any OpenCode session (which becomes the team manager), call `team_create`:

```json
team_create {
  "objective": "Build a ...",
  "acceptance": ["criterion one", "criterion two"],
  "tasks": [{"title": "Deliverable 1"}, {"title": "Deliverable 2"}]
}
```

1. Members receive the shared-goal brief, then call `team_create_task` / `team_claim` / `team_complete` on their own; another member calls `team_verify`;
2. The manager follows progress, evidence and usage with `team_list` / `team_status` / `team_result`;
3. After independent acceptance, call `team_record_acceptance` to record the result and evidence;
4. For ongoing teams, add tasks with `team_create {"teamID":"T","tasks":[{"title":"..."}]}` and finish the round with `team_create {"teamID":"T","finish":true}`.

### Call over RPC

```bash
curl -sS -X POST http://127.0.0.1:4096/api/rpc/harmes.team/create \
  -H 'content-type: application/json' \
  -d '{"input":{"objective":"...","acceptance":["..."],"members":[{"name":"A"},{"name":"B"}]}}'
```

The request body is `{"input": ...}` and the response is `{"output": ...}`; if the server has a password set, add `-u opencode:<password>`. Team events stream over `GET /api/event` as `rpc.harmes.team.event`. See `plugin/README.md` for full fields and error codes.
