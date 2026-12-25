# ai-whisper auto-run JSON contract

<!-- schema-version: 1 -->

**Status:** Stable, versioned. This document lists what programs that drive
auto-runs may rely on when they run `whisper auto-run list --json`,
`whisper auto-run start --json` and `whisper auto-run remove --json`. Everything
not listed here may change without notice. In particular, the layout of a run's
folder under the state root is not part of this contract; read runs through
these commands.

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
      "state": "halted",
      "phase": "code-review",
      "round": 5,
      "reason": "max-rounds-reached (5/5)",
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
      "turn": null,
      "quiet": false,
      "progress": null,
      "supervisor": { "origin": "my-session", "since": "2026-12-09T19:42:00.000Z" },
      "startedBy": { "origin": "my-session" },
      "worktreePresent": true,
      "stateSince": "2026-12-09T19:41:30.000Z"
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
| `operatorResumes` | number | How many times the operator resumed the run. |
| `maxJudgementResumes` | number | The run's cap on judgement resumes. |
| `lastEntryAt` | string or null | Time of the newest activity of either agent (entries of any kind the agent wrote, handbacks included, and subagent records), as ISO 8601. `null` when there is none yet, or when an agent's newest activity cannot be read. |
| `turn` | object or null | The open turn: `{ "agent": "claude", "role": "implementer", "round": 1, "since": "<ISO time>" }`. `null` when no handoff is open. |
| `quiet` | boolean or null | `true` when `state` is `running`, the workflow's own status is `running` (not `paused`), a turn is open, and more than the notice idle cap (`AI_WHISPER_NOTICE_IDLE_CAP_MS`, 15 minutes by default) has passed since the turn's **quiet start**. The quiet start is the later of the turn holder's newest activity and `turn.since`; for a holder with no activity at all it is `turn.since`. Only the holder's activity counts, not the other agent's. So a holder that was silent for 30 minutes and received its handoff one minute ago is not quiet. Exactly the cap is not yet quiet. `false` otherwise for a live run whose workflow could be read. `null` when whisper cannot tell. |
| `progress` | object or null | Task progress: `{ "done": 60, "total": 66, "current": "61" }`. Present whenever the run is live and its `phase` is `plan-execution`, including while it is halted, parked or has lost its pair there. `null` in every other phase and whenever it cannot be read. |
| `supervisor` | object or null | The session waiting on the run: `{ "origin": "<string or null>", "since": "<ISO time>" }`. `null` when no live `wait` exists for the run. |
| `startedBy` | object or null | `{ "origin": "<string or null>" }` recorded by `auto-run start`. `null` for a run started by an earlier whisper version. |
| `worktreePresent` | boolean | Whether the run's worktree directory exists now. |
| `stateSince` | string or null | The time the run entered the state that `state` reports, as ISO 8601. For a `done` run it is the workflow's last update; for a `canceled` run the first `stop`, or the workflow's last update when it was canceled another way; for a `setup_failed` run the latest setup failure. For `halted`, `parked`, `pair_lost` and `limit_wait` it is the time of the event or workflow change that put the run there. For `running` it is the time of the start, resume or restart that last made it run. For `stalled`, which whisper works out when it reads the run, it is the time the stall rule was first met. `null` when whisper cannot tell, and whenever `state` is provisional because the database is busy. It does not change between two readings that report the same unbroken state. |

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
- Check the exit code before you parse standard output.

### Busy database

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
- `turn`, `quiet`, `lastEntryAt`, `progress` and `stateSince` are `null`.

A run with `phase: null` and `state` `pair_lost` or `running` is therefore
provisional: confirm it on a later call before you act on it. `pair_lost` with
a null `phase` can also be genuine, for example when the host died before the
workflow started, so a result that repeats is to be believed.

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
