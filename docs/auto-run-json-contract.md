# ai-whisper auto-run JSON contract

<!-- schema-version: 1 -->

**Status:** Stable, versioned. This document lists what programs that drive
auto-runs may rely on when they run `whisper auto-run list --json`,
`whisper auto-run show --json`, `whisper auto-run start --json` and
`whisper auto-run remove --json`, and set `AI_WHISPER_ORIGIN`. Everything
not listed here may change without notice. In particular, the layout of a run's
folder under the state root is not part of this contract; read runs through
these commands. The one exception is the file that `show` names in
`sessionLog`, which a consumer may read (section 6).

Each command prints one JSON object on standard output. The top-level object
has a `schemaVersion` field, currently `1`. The entries of `runs` do not.

## 1. `whisper auto-run list --json`

Prints the runs and exits 0. With no flags that is every run:

```json
{
  "schemaVersion": 1,
  "filter": { "live": false, "since": "all" },
  "runs": [
    {
      "id": "ar_20261209170705_e2aee85c",
      "name": "project-alias",
      "type": "spec-driven-development",
      "state": "running",
      "phase": "plan-execution",
      "round": 1,
      "reason": null,
      "repoRoot": "/Users/me/Dev/ai-cortex",
      "worktree": "/Users/me/Dev/ai-cortex/.worktrees/project-alias",
      "branch": "feat/project-alias",
      "baseCommit": "36ce545…",
      "createdAt": "2026-12-09T17:07:05.000Z",
      "restarts": 0,
      "judgementResumes": 0,
      "operatorResumes": 1,
      "maxJudgementResumes": 2,
      "lastEntryAt": "2026-12-09T19:41:12.000Z",
      "turn": { "agent": "claude", "role": "implementer", "round": 1, "since": "2026-12-09T18:30:00.000Z" },
      "quiet": false,
      "progress": { "done": 60, "total": 66, "current": "61" },
      "supervisor": { "origin": "my-session", "since": "2026-12-09T19:12:00.000Z" },
      "startedBy": { "origin": "my-session" },
      "worktreePresent": true,
      "stateSince": "2026-12-09T19:10:00.000Z"
    }
  ]
}
```

### Filtering

A run is live unless its `state` is `done`, `canceled` or `setup_failed`. Both
flags narrow the ended runs only: every live run is listed, whatever its age.

- `--live` keeps an ended run only while its worktree exists
  (`worktreePresent`), however long ago it ended.
- `--since <window>` keeps an ended run only if it ended within the window. The
  window is a number of days or hours of at least 1, such as `7d` or `36h`, or
  `all`. A run ended at the workflow's last update when it is `done`, at the
  first `stop` when it is `canceled` (or the workflow's last update when it was
  canceled another way), and at the latest setup failure when it is
  `setup_failed`. An ended run whose end time cannot be read is left out by any
  window other than `all`.
- With both flags an ended run must pass both.
- Any other `--since` value is an error: nothing is printed on standard output,
  the message goes to standard error, and the exit code is 1.

`--json` applies no default: without flags it prints every run. The text output
differs: with neither flag it behaves as `--since 7d` and, when that hides runs,
ends with their number. With `--live` alone it applies no window.

`filter` holds the values applied: `live` is a boolean, and `since` is the value
as given, or `"all"` when `--since` was not passed.

### Run fields

Each run has these fields:

| Field | Type | Content |
|-------|------|---------|
| `id` | string | The run id. |
| `name` | string | The run name given at start. |
| `type` | string | The full workflow type: `spec-driven-development`, `quick-task`, `complex-bug-fixing` or `ralph-loop`. It is not the short label the text output uses (`sdd`). A run recorded by another whisper version shows the type stored in its record, so a value outside these four is possible. |
| `state` | string | The state the text output shows. One of `starting`, `running`, `limit_wait`, `parked`, `halted`, `pair_lost`, `stalled`, `setup_failed`, `done`, `canceled`. See section 4 for states not in this list. `pair_lost` and `running` are provisional when `phase` is `null`: see "Busy database" below. |
| `phase` | string or null | The name of the workflow's current phase. `null` when the workflow has not started, when its row does not exist, when it has no phase row yet (its first phase has not begun), or when the database is busy (see below). |
| `round` | number or null | The current round number of that phase. `null` in the same cases as `phase`, and also when the phase has no relay chain yet. |
| `reason` | string or null | For `parked`: the reason given at the last park. For `halted`, `pair_lost`, `stalled`, `setup_failed` and `canceled`: the detail that `whisper auto-run wait` prints on its `reason:` line when the database can be read. `null` for every other state, and when there is no reason. The text can contain newlines. When the database is busy, see below. |
| `repoRoot` | string | Absolute path of the repository the run was started in: the git top level with symbolic links resolved. For a run started inside a linked worktree, it is that worktree's root. A program that filters by path must compare resolved paths. |
| `worktree` | string | Absolute path of the run's git worktree. |
| `branch` | string | The run's git branch. |
| `baseCommit` | string | The commit the run's branch was created from. |
| `createdAt` | string | When the run was started, as an ISO 8601 timestamp. |
| `restarts` | number | How many times the run was restarted. |
| `judgementResumes` | number | How many times the run was resumed by a supervisor's judgement. |
| `operatorResumes` | number | How many times the operator resumed the run with `whisper auto-run resume`. |
| `maxJudgementResumes` | number | The run's cap on judgement resumes. |
| `lastEntryAt` | string or null | Time of the newest activity of either agent (entries of any kind the agent wrote, handbacks included, and subagent records), as ISO 8601. `null` when there is none yet, or when an agent's newest activity cannot be told: `list` reads only the end of each transcript, and see "Unreadable transcripts". |
| `turn` | object or null | The open turn: `{ "agent": "claude", "role": "implementer", "round": 1, "since": "<ISO time>" }`. `null` when no handoff is open. |
| `quiet` | boolean or null | `true` when `state` is `running`, the workflow's own status is `running` (not `paused`), a turn is open, and more than the notice idle cap (`AI_WHISPER_NOTICE_IDLE_CAP_MS`, 15 minutes by default) has passed since the turn's **quiet start**. The quiet start is the later of the turn holder's newest activity and `turn.since`; for a holder with no activity at all it is `turn.since`. Only the holder's activity counts, not the other agent's. So a holder that was silent for 30 minutes and received its handoff one minute ago is not quiet. Exactly the cap is not yet quiet. `false` otherwise for a live run whose workflow could be read. `null` when whisper cannot tell, which is neither quiet nor working. |
| `progress` | object or null | Task progress: `{ "done": 60, "total": 66, "current": "61" }`. Present whenever the run is live and its `phase` is `plan-execution`, including while it is halted, parked or has lost its pair there. `null` in every other phase and whenever it cannot be read. `done` and `total` count tasks; `current` is the id of the task in hand, a string, or `null`. |
| `supervisor` | object or null | The session waiting on the run: `{ "origin": "<string or null>", "since": "<ISO time>" }`. `null` when no live `wait` exists for the run. |
| `startedBy` | object or null | `{ "origin": "<string or null>" }` recorded by `auto-run start`. `null` for a run started by an earlier whisper version. |
| `worktreePresent` | boolean | Whether the run's worktree directory exists now. |
| `stateSince` | string or null | The time the run entered the state that `state` reports, as ISO 8601. For a `done` run it is the workflow's last update; for a `canceled` run the first `stop`, or the workflow's last update when it was canceled another way; for a `setup_failed` run the latest setup failure. For `halted`, `parked`, `pair_lost` and `limit_wait` it is the time of the event or workflow change that put the run there. For `running` it is the time of the start, resume or restart that last made it run; this includes a halted workflow resumed outside auto-run, with `whisper workflow resume` or from the dashboard. A resume counts by the time the database recorded for it, so `stateSince` can be a few milliseconds before the matching item of `show`'s `history`. A pause that ends does not change it, because a paused run already reads `running`. A resume that an earlier whisper version recorded, of a workflow that was halted while paused and before its first phase, can pass for the end of that pause. For `stalled`, which whisper works out when it reads the run, it is the time the stall rule was first met. `null` when whisper cannot tell, and whenever `state` is provisional because the database is busy. It does not change between two readings that report the same unbroken state. |

For a run that is not live, the fields from `lastEntryAt` to `stateSince` are
all `null` except `worktreePresent`, `startedBy` and `stateSince`.

Rules:

- Runs are ordered newest first, the same order as the text output.
- With no runs and no flags the output is
  `{"schemaVersion":1,"filter":{"live":false,"since":"all"},"runs":[]}`.
- The output is one line of JSON followed by a newline.
- A run whose record cannot be read is left out of `runs`, as it is in the text
  output.
- A database read error other than a busy database fails the whole command, as
  it does for the text output: standard output is empty, the message goes to
  standard error, and the exit code is 1. A busy database is retried once; if it
  is still busy, the command succeeds and the affected run is read without its
  workflow (see "Busy database").
- Two errors come from the database files themselves: `state.db` or
  `state.db-wal` is 2 GiB or larger, or the `state.db-wal` has a format version
  whisper does not know or another page size than the database.
- Check the exit code before you parse standard output.

### Busy database

The database is busy while a process holds it exclusively, or changes it so
often that no consistent copy can be read within 2 seconds. Ordinary writes do
not make it busy.

When the database is still busy after one retry, the command exits 0 and the
affected run has `phase` and `round` as `null`. Its `state` and `reason` are
derived as if the workflow did not exist:

- If the run's host is gone, a run that is done or halted reads `pair_lost` with
  reason `workflow is none`.
- If the host is alive, a run that is halted, done or stalled reads `running`
  with reason `null`.
- A run ended with `whisper auto-run stop` still reads `canceled`. A run whose
  workflow was canceled in another way reads `pair_lost` or `running`, as above.
- A parked run can stop reading `parked`.

In a run read this way, `turn`, `quiet`, `lastEntryAt`, `progress` and
`stateSince` are `null` too. They are also `null` when the workflow could be read
and only a later read of the same run was busy; `state` and `reason` are then
the real ones, and `list` still fills `phase` and `round`, while `show` does not
(see section 6). `quiet` is `false` only when the workflow was actually read.

The filters work from the same readings: while the database is busy an ended run
can read as live, so `--live` and `--since` may list it and the text footer may
count too few.

A run with `phase: null` and `state` `pair_lost` or `running` is therefore
provisional: confirm it on a later call before you act on it. `pair_lost` with
a null `phase` can also be genuine, for example when the host died before the
workflow started, so a result that repeats is to be believed.

### Unreadable transcripts

When an agent's transcript, or a folder that may hold one, exists but cannot be
read, a newer entry may be in it. That agent's newest activity is then unknown
and whisper never reports an older time in its place: `lastEntryAt` is `null`,
and so is `quiet` while that agent holds the turn, unless the turn itself is
younger than the idle cap (then `quiet` is `false`). In `show`, only that agent's
`lastEntryAt` is `null`; its `lastMessages` and the items' `entryCount` hold only
what could be read, so they may be incomplete. A transcript that does not exist
is not unreadable.

Codex keeps the sessions of all projects in one place. An unreadable Codex
session that was written while a run was live makes that run's Codex activity
unknown even when it belongs to another project, because its owner cannot be told.

## 2. `whisper auto-run start --json`

On success, prints this object in place of the three text lines and exits 0:

```json
{
  "schemaVersion": 1,
  "id": "ar_20261210010203_0a1b2c3d",
  "name": "f-ai-cortex-123",
  "type": "quick-task",
  "repoRoot": "/Users/me/Dev/ai-cortex",
  "worktree": "/Users/me/Dev/ai-cortex/.worktrees/f-ai-cortex-123",
  "branch": "factory/f-ai-cortex-123",
  "baseCommit": "4584eb0…"
}
```

| Field | Type | Content |
|-------|------|---------|
| `id` | string | The run id. It matches `id` in the `list` output. |
| `name` | string | The run name. |
| `type` | string | The full workflow type, as in `list`. |
| `repoRoot` | string | Absolute path of the repository, as in `list`. |
| `worktree` | string | Absolute path of the run's git worktree. |
| `branch` | string | The run's git branch. |
| `baseCommit` | string | The commit the branch was created from. |

On failure nothing is printed on standard output. The message goes to standard
error and the exit code is non-zero, as it is without `--json`. This includes a
`quick-task` brief that fails the scope gate: its violations are printed on
standard error. Check the exit code before you parse standard output.

A failed `start` can leave things behind. A failed host launch leaves the run
record, the worktree and the branch. A failed commit of the input file leaves
the worktree and the branch, without a record. A retry under the same name is
then refused. Look for the name in `list` before you retry. If the run is there,
end it with `whisper auto-run stop` first. Then remove the leftover worktree and
branch, or pick another name.

## 3. `--pretty`

`--pretty` is for people. With `--json`, it prints the same object indented with
tabs, one field per line, on every command that takes `--json`. The fields,
their order and their values are the same as in the compact form. A program does
not need it, but nothing breaks if it is passed.

`--pretty` without `--json` is an error: the command prints a message naming
both flags on standard error and exits non-zero. For `start`, the check happens
before anything is created. For `remove`, it happens before anything is removed.

## 4. Versioning

- `schemaVersion` is `1`.
- A field may be added to an object at any time without changing
  `schemaVersion`. A consumer ignores fields it does not know.
- Removing or renaming a field, or changing a field's type or meaning, raises
  `schemaVersion`.
- A new `state` value may be added without raising `schemaVersion`, because
  whisper may gain states. A consumer must treat a state it does not know as one
  that needs attention, not as running.

## 5. `whisper auto-run remove --json`

The call is `whisper auto-run remove <run> --expect-head <sha> --json`. `<run>`
is the run's id or name, and `<sha>` is the full commit id (40 or 64 hex
characters) that the run's branch is expected to be at. The command deletes the
run's worktree, its local branch and its run folder. It does this only for a run
that is `done` or `canceled`, only while the worktree is clean and on the run's
branch, and only while the branch is at `<sha>`.

On success, prints this object on one line and exits 0:

```json
{"schemaVersion":1,"id":"ar_20261221081225_d337958f","name":"f-piirax-36","removed":true}
```

| Field | Type | Content |
|-------|------|---------|
| `id` | string | The run id, as in the `list` output. |
| `name` | string | The run name. |
| `removed` | boolean | Always `true`. The object is printed only on success. |

The exit status tells the three outcomes apart:

| Exit status | Meaning | Standard output | Standard error |
|-------------|---------|-----------------|----------------|
| 0 | The run was removed. A removal that a repeated call finishes also exits 0. | The object above | Empty |
| 3 | Refused. Nothing was removed. | Empty | The reason, in plain words |
| 1 | Error. | Empty | The message |

Exit status 3 is a refusal that removed nothing, and it means nothing else.
Examples are an unknown run, a run that is not `done` or `canceled`, a branch
that is not at `<sha>`, and a worktree with uncommitted changes. The reason is
on standard error and nothing is printed on standard output. Check the exit
status before you parse standard output.

After exit status 1, part of the removal may have happened: the worktree may be
gone while the branch and the run folder are still there. The branch and the run
folder are removed only after the worktree, so a repeated call with the same
arguments finishes the removal. Where the message names something to do first,
do that first.

## 6. `whisper auto-run show <run> --json`

`<run>` is a run id or name. The command prints one object and exits 0:

```json
{
  "schemaVersion": 1,
  "run": { "...": "every field of this run's entry in list --json" },
  "agents": [
    {
      "agent": "claude",
      "role": "implementer",
      "alive": true,
      "exitedAt": null,
      "lastEntryAt": "2026-12-09T19:41:12.000Z",
      "lastOutputAt": "2026-12-09T19:41:40.000Z",
      "lastMessages": [{ "at": "2026-12-09T19:40:50.000Z", "text": "Task 60 is approved; …" }],
      "sessionLog": "/Users/me/.ai-whisper/auto-runs/ar_…/mount-claude.log",
      "screen": { "cols": 120, "rows": 40 }
    }
  ],
  "phases": [
    {
      "name": "plan-execution",
      "startedAt": "2026-12-09T17:43:46.238Z",
      "endedAt": null,
      "outcome": null,
      "turns": [
        {
          "id": "t-…",
          "agent": "claude",
          "role": "implementer",
          "round": 1,
          "startedAt": "2026-12-09T18:30:00.000Z",
          "endedAt": null,
          "entryCount": 1424,
          "summary": "Task 60 is approved; …"
        }
      ]
    }
  ],
  "history": [
    { "kind": "halt", "at": "…", "reason": "escalated" },
    { "kind": "judgement_resume", "at": "…", "reason": "…", "message": "…", "number": 1, "origin": null }
  ]
}
```

`run` holds the fields of section 1, under the same rules. `show` writes
nothing: it appends no event, writes and deletes no file, and copies no
transcript. Neither `list` nor `show` changes a byte of whisper's database files,
also while another process has the database open: each command reads the files
once and answers from a copy in memory. When an agent's original transcripts are
gone `show` reads the copies kept with the run.

### Agents

`agents` has one object for each agent of the pair, implementer first. These
fields are filled for an ended run too.

| Field | Type | Content |
|-------|------|---------|
| `agent` | string | `claude` or `codex`. |
| `role` | string | `implementer` or `reviewer`. |
| `alive` | boolean | `true` when the run's host is alive, the pair has been bound, and this agent has not exited since it was last bound. `false` otherwise, including before the first binding. |
| `exitedAt` | string or null | When the agent exited since the pair was last bound, or `null`. |
| `lastEntryAt` | string or null | Time of this agent's newest activity, subagent records included. The transcripts are read in full, so it can be filled where `run.lastEntryAt` is `null`. `null` when there is none, when the database is busy, or when one of the agent's transcripts cannot be read (see section 1). |
| `lastOutputAt` | string or null | Modification time of the agent's session log, or `null` when the file is missing. It shows that the terminal drew something. It is not evidence of work: an idle agent's screen also repaints. |
| `lastMessages` | array | The agent's newest messages, at most 3, newest first, each `{ "at", "text" }` with the text cut to 600 characters. Messages only: no tool calls and no handbacks. |
| `sessionLog` | string or null | Absolute path of the file holding the agent's raw terminal output, or `null` when it does not exist. The file is append-only raw terminal bytes. A consumer may read it, including only its tail. |
| `screen` | object | `{ "cols": <number>, "rows": <number> }`: the size of the terminal the agent runs in, which the bytes in `sessionLog` are drawn for. A consumer that renders them must use this size. Always present. |

### Phases and turns

`phases` is newest first, and so are each phase's `turns`.

| Field | Type | Content |
|-------|------|---------|
| `name` | string or null | The phase's name. |
| `startedAt` | string or null | When the phase started. |
| `endedAt` | string or null | When it ended. `null` for the current phase. |
| `outcome` | string or null | How it ended. `null` for the current phase. |
| `turns` | array | The items of the phase, described below. |

A run with no phase yet has one phase item with `name`, `startedAt`, `endedAt`
and `outcome` all `null`, so every entry stays reachable.

An item of `turns` is either an agent's turn, the stretch in which it holds a
handoff, or an `ai-whisper` item holding the entries between turns:

| Field | Type | Content |
|-------|------|---------|
| `id` | string | Opaque. It stays the same across calls for the same item, also after more entries are written. Pass it to `--turn`. |
| `agent` | string | `claude`, `codex` or `ai-whisper`. |
| `role` | string or null | `implementer` or `reviewer`; `null` for `ai-whisper`. |
| `round` | number or null | The round of the handoff the turn answers; `null` for `ai-whisper`. |
| `startedAt` | string | For a turn, when the handoff was created. For `ai-whisper`, the time of its first entry. |
| `endedAt` | string or null | For a turn, when the handback arrived, or, without one, when the handoff was resolved or its phase or workflow ended; `null` while it is open. For `ai-whisper`, the time of its last entry. |
| `entryCount` | number | Number of entries in the item. |
| `summary` | string or null | The last message the turn's agent wrote in the turn, cut to 300 characters. Handbacks do not count. `null` when it wrote none, and for `ai-whisper`. |

**Which item holds an entry** is decided by the entry's position in the run's
ordered timeline, the one `whisper auto-run log` prints, never by comparing
times: several entries often share a timestamp.

- A turn is one unbroken range. It starts at its handoff's first entry and ends
  at its handback. An open turn runs to the end of the timeline. A turn without
  a handback ends at the last entry earlier than its end time, but keeps its
  handoff's request. Where two turns would overlap, the later one takes the
  shared entries.
- Every other entry is in an `ai-whisper` item: before the first turn, between
  two turns or after the last. No item is empty.
- A phase begins at its `phase <name> started` entry. Entries before the first
  such entry belong to the first phase. An `ai-whisper` range that crosses a
  phase's start is split there, so the entries that close a phase stay in it. A
  turn is listed under the phase of its handoff.

So every entry is counted in exactly one item, and reading the phases, their
items and each item's entries in the order given yields the timeline exactly
reversed, entries with equal times included.

### History

`history` is newest first: one item for each halt, resume, restart, park and
usage-limit change. A halt that a restart makes on its own way to resuming the
workflow is not listed, and neither is that resume; the `restart` item stands
for both.

`limit_resumed` marks the end of a usage-limit wait. When the run's host resumed
the workflow, the item stands for that resume, which is not listed again. When
someone else had already resumed the workflow, or had paused it before the wait,
the host resumes nothing, and their resume is an item of its own.

A workflow resumed outside auto-run, with `whisper workflow resume` or from the
dashboard, is an `operator_resume` with a `null` `origin`, also when the resume
ended a pause. Its `message` is the one given with the resume, or `null` when
none was given or when an earlier whisper version recorded the resume without
it. `run.operatorResumes` counts only the resumes made with
`whisper auto-run resume`, so `history` can hold more `operator_resume` items
than that number.

Each item has `kind` and `at`, and by kind:

| `kind` | Extra fields |
|--------|--------------|
| `halt` | `reason` (the workflow's halt reason, or `null`) |
| `judgement_resume` | `reason`, `message`, `number` (counted from 1), `origin` |
| `operator_resume` | `message` (a string, or `null`), `origin` |
| `restart` | `origin` |
| `parked` | `reason`, `origin` |
| `limit_wait` | none |
| `limit_resumed` | none |
| `limit_wait_expired` | none |
| `limit_wait_abandoned` | none |

`origin` is a string or `null` (see section 7). It is `null` for an event
recorded by an earlier whisper version or by a process without an origin.

### `--turn`: one item's entries

```
whisper auto-run show <run> --turn <id> [--before <cursor>] [--limit <n>] --json
```

`show` without `--turn` never returns entries. With it, the command prints:

```json
{
  "schemaVersion": 1,
  "turnId": "t-…",
  "entries": [{ "at": "…", "actor": "claude", "kind": "message", "text": "…" }],
  "nextCursor": null
}
```

| Field | Type | Content |
|-------|------|---------|
| `turnId` | string | The id passed to `--turn`. |
| `entries` | array | The item's entries in the reverse of their timeline order: newest first. `actor` is `claude`, `codex`, `ai-whisper` or `supervisor`. `kind` is `message`, `tool`, `event` or `block` (a handoff request or a handback). `text` is cut as `whisper auto-run log` cuts it. |
| `nextCursor` | string or null | `null` when no older entry remains. Otherwise pass it as `--before` for the next older page. |

- `--limit` is the page size: a whole number from 1 to 500, 50 when not given.
- A cursor is opaque. It belongs to the run and item that produced it, and stays
  valid while the run exists. It names the oldest entry of its page, not a count,
  so it keeps its place while entries are written: an entry that reaches the
  timeline late, in a place before that entry, is on a later page, and none is
  skipped or repeated, also among entries with the same time and text. It keeps
  its place too when whisper reads a session from its copy because the original
  is gone, and when that entry itself is gone. An entry newer than the page is
  seen by reading the item again without `--before`.

### Errors and a busy database

Each of these exits 1, prints a message on standard error and nothing on
standard output:

- an unknown run;
- a database error other than a busy database, such as the two in section 1;
- `--limit` or `--before` without `--turn`;
- with `--turn`: an unknown id, a `--limit` outside 1 to 500, or a `--before`
  value that is not a cursor of that run and item;
- with `--turn`: a busy database. The message is
  `The database is busy; try again.`, so a lock is not mistaken for a missing
  turn.

Without `--turn` a busy database exits 0. Whichever of its reads was busy,
`phases` and `history` are then empty arrays (`phases` is never empty otherwise),
`phase`, `round`, `turn`, `quiet`, `lastEntryAt`, `progress` and `stateSince` of
`run` are `null`, and so is each agent's `lastEntryAt`. `run.state` and
`run.reason` are provisional, as in section 1, only when the workflow itself
could not be read. The other agent fields are filled.

Without `--json`, `show` prints the same facts as text, which is not part of
this contract.

## 7. `AI_WHISPER_ORIGIN`

A terminal host can set the environment variable `AI_WHISPER_ORIGIN` to
identify the terminal a whisper command runs in. whisper stores and returns the
value and never interprets it. It is kept only when it is 1 to 200 printable
ASCII characters; otherwise it is treated as not set.

| Recorded by | Read back as |
|-------------|--------------|
| `auto-run start` | `startedBy.origin` |
| `auto-run wait` | `supervisor.origin`, while that `wait` process is alive |
| `auto-run resume`, `restart` and `park` | `origin` of the `history` item |

When several `wait` commands are waiting on a run, `supervisor` is the one that
started last. The run's host removes the variable from the environment of the
agents it starts, so a whisper command an agent runs inside the run is not
credited to the terminal that started the run.
