# ai-whisper auto-run JSON contract

<!-- schema-version: 1 -->

**Status:** Stable, versioned. This document lists what programs that drive
auto-runs may rely on when they run `whisper auto-run list --json` and
`whisper auto-run start --json`. Everything not listed here may change without
notice. In particular, the layout of a run's folder under the state root is not
part of this contract; read runs through these commands.

Both commands print one JSON object on standard output. Every object has a
`schemaVersion` field, currently `1`.

## 1. `whisper auto-run list --json`

Prints every run and exits 0:

```json
{
  "schemaVersion": 1,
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
      "maxJudgementResumes": 2
    }
  ]
}
```

Each run has these fields:

| Field | Type | Content |
|-------|------|---------|
| `id` | string | The run id. |
| `name` | string | The run name given at start. |
| `type` | string | The full workflow type: `spec-driven-development`, `quick-task`, `complex-bug-fixing` or `ralph-loop`. It is not the short label the text output uses (`sdd`). |
| `state` | string | The state the text output shows. One of `starting`, `running`, `limit_wait`, `parked`, `halted`, `pair_lost`, `stalled`, `setup_failed`, `done`, `canceled`. See section 4 for states not in this list. |
| `phase` | string or null | The name of the workflow's current phase. `null` when the workflow has not started, when its row does not exist, or when the database is still busy after one retry. |
| `round` | number or null | The current round number of that phase. `null` in the same cases as `phase`, and also when the phase has no relay chain yet. |
| `reason` | string or null | For `parked`: the reason given at the last park. For `halted`, `pair_lost`, `stalled`, `setup_failed` and `canceled`: the detail that `whisper auto-run wait` prints on its `reason:` line. `null` for every other state, and when there is no reason. The text can contain newlines. |
| `repoRoot` | string | Absolute path of the repository the run was started in. |
| `worktree` | string | Absolute path of the run's git worktree. |
| `branch` | string | The run's git branch. |
| `baseCommit` | string | The commit the run's branch was created from. |
| `createdAt` | string | When the run was started, as an ISO 8601 timestamp. |
| `restarts` | number | How many times the run was restarted. |
| `judgementResumes` | number | How many times the run was resumed by a supervisor's judgement. |
| `operatorResumes` | number | How many times the operator resumed the run. |
| `maxJudgementResumes` | number | The run's cap on judgement resumes. |

Rules:

- Runs are ordered newest first, the same order as the text output.
- With no runs the output is `{"schemaVersion":1,"runs":[]}`.
- The output is one line of JSON followed by a newline.
- A run whose record cannot be read is left out of `runs`, as it is in the text
  output.
- A database read error other than a busy database fails the whole command, as
  it does for the text output: standard output is empty, the message goes to
  standard error, and the exit code is 1. A busy database is retried once; if it
  is still busy, the affected run shows `phase` and `round` as `null` and the
  command succeeds.
- Check the exit code before you parse standard output.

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
| `repoRoot` | string | Absolute path of the repository. |
| `worktree` | string | Absolute path of the run's git worktree. |
| `branch` | string | The run's git branch. |
| `baseCommit` | string | The commit the branch was created from. |

On failure nothing is printed on standard output. The message goes to standard
error and the exit code is non-zero, as it is without `--json`. This includes a
`quick-task` brief that fails the scope gate: its violations are printed on
standard error. Check the exit code before you parse standard output.

## 3. `--pretty`

`--pretty` is for people. With `--json`, it prints the same object indented with
tabs, one field per line, on both commands. The fields, their order and their
values are the same as in the compact form. A program does not need it, but
nothing breaks if it is passed.

`--pretty` without `--json` is an error: the command prints a message naming
both flags on standard error and exits non-zero. For `start`, the check happens
before anything is created.

## 4. Versioning

- `schemaVersion` is `1`.
- A field may be added to an object at any time without changing
  `schemaVersion`. A consumer ignores fields it does not know.
- Removing or renaming a field, or changing a field's type or meaning, raises
  `schemaVersion`.
- A new `state` value may be added without raising `schemaVersion`, because
  whisper may gain states. A consumer must treat a state it does not know as one
  that needs attention, not as running.
