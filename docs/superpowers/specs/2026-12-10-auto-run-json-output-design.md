# Auto-run JSON Output — Design

**Date:** 2026-12-10
**Status:** Approved (2026-12-10).
**Extends:** `2026-11-29-auto-run-design.md`, `2026-12-03-auto-run-workflow-types-design.md`.
**Canonical copy:** `~/.ai-pref-nsync/local-docs/ai-whisper/specs/2026-12-10-auto-run-json-output-design.md`
**Repo mirror:** `docs/superpowers/specs/2026-12-10-auto-run-json-output-design.md`

---

## Intent

`whisper auto-run list` and `whisper auto-run start` print text for a person or a supervising agent to read. A program that drives auto-runs has to parse that text, which breaks whenever a column or a line changes, or read whisper's private run files, which breaks the same way.

The first such program is desmondos, a coding factory that starts an auto-run per issue and follows it from a timer. Its runner design (`desmondos: docs/specs/2026-12-10-runner-design.md`) is built against the output defined here. This design gives both commands a `--json` flag with a stable, documented shape.

## Goals

- `whisper auto-run list --json` prints every run with the fields a program needs to decide what to do next, with no text parsing.
- `whisper auto-run start --json` prints the new run's identity as JSON.
- `--pretty`, with `--json`, prints the same JSON indented for a person to read.
- The shape is a contract: fields are added, never renamed or removed, without a version change.
- Without `--json`, both commands print exactly what they print today.

## Non-goals

- `--json` on `wait`, `log`, `park`, `resume`, `restart` or `stop`. `wait` already reports through its exit code; the others are not needed by a program yet.
- Filtering `list` by repo or state. A consumer filters the JSON.
- New states, new events or any change to how a run's state is derived.
- A change to what the supervisor skill does. It keeps reading the text.

## Anti-goals

- Any change in the text output of either command, in exit codes, or in what `start` does.
- A JSON field that exposes whisper's file layout (paths inside the run folder, host process ids).

## Approaches

- **A `--json` flag on the two commands (chosen).** Small, follows the common CLI convention, and reuses the state the text output already derives.
- A new command, for example `whisper auto-run status --json <run>`. One run per call means one process per run on every tick, and the consumer still needs `list` to find runs it lost track of after a crash.
- Document the run folder as a public format. No new code, but it freezes the internal layout, and the consumer would have to copy the state derivation in `run-state.ts`.

## Design

### `whisper auto-run list --json`

Prints one JSON object on standard output and exits 0:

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

| Field | Content |
|-------|---------|
| `id` | The run id. |
| `name` | The run name given at start. |
| `type` | The full workflow type: `spec-driven-development`, `quick-task`, `complex-bug-fixing` or `ralph-loop`. Not the short label the text output uses (`sdd`). |
| `state` | The state the text output shows, from `deriveRunState`: `starting`, `running`, `limit_wait`, `parked`, `halted`, `pair_lost`, `stalled`, `setup_failed`, `done`, `canceled`. |
| `phase` | The current phase name, or `null` when the workflow has not started. |
| `round` | The current round number, or `null`. |
| `reason` | For `parked`: the reason of the last park. For `halted`, `pair_lost`, `stalled`, `setup_failed` and `canceled`: the detail that `whisper auto-run wait` prints on its `reason:` line. Otherwise `null`. |
| `repoRoot`, `worktree`, `branch`, `baseCommit`, `createdAt` | From the run record. Paths are absolute. `createdAt` is ISO 8601. |
| `restarts` | Number of `restart` events. |
| `judgementResumes`, `operatorResumes` | Number of `judgement_resume` and `operator_resume` events. |
| `maxJudgementResumes` | The run's cap. |

- Runs are in the same order as the text output, newest first.
- With no runs the output is `{"schemaVersion":1,"runs":[]}`.
- The output is a single line of JSON followed by a newline. With `--pretty` it is the same JSON indented with tabs over several lines (see `--pretty` below).
- A run whose record cannot be read is left out of `runs`, as the text output leaves it out today. If the text output fails the whole command in that case, `--json` fails the same way. The builder checks which it is and keeps the two consistent.

### `whisper auto-run start --json`

On success, prints one JSON object on standard output, in place of the three text lines, and exits 0:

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

On failure nothing is printed on standard output. The message goes to standard error and the exit code is non-zero, both as today. This includes a brief that fails the `quick-task` scope gate: its violations are printed on standard error as today.

### `--pretty`

Asked for by the operator, so a person can read the output. `--json --pretty` prints the same object indented, one field per line, on both commands. The content is identical to the compact form: same fields, same order, same values. A program should not pass it, but nothing breaks if it does.

`--pretty` without `--json` is an error: the command prints a message naming the two flags on standard error, exits non-zero, and does nothing else. For `start` this check happens before anything is created **(my call: an error, so a typo is not silently ignored)**.

### The contract

- `schemaVersion` is `1`. A field may be added to an object at any time without changing it. Removing or renaming a field, or changing a field's type or meaning, raises it.
- A new `state` value may be added without raising the version, because whisper may gain states. A consumer must treat a state it does not know as one that needs attention, not as running.
- The contract is written down in `docs/` next to the existing `state-db-read-contract.md`, with the field table above, and the CLI README names the flag.

### Where the code goes

`runAutoRunList` in `packages/cli/src/commands/auto-run/list.ts` already builds each line from the record, the observation and `deriveRunState`. The JSON is a second rendering of the same per-run data, so both renderings come from one function that produces the per-run view. `start` already returns `runId`, `worktree` and `branch`; the JSON rendering adds the fields from the record it has just written. The flag is registered in `create-cli.ts` beside the existing options.

## Testing

- `list --json`: a run in each state gives the right `state`, `phase`, `round` and `reason`; a parked run gives the park reason; resume and restart events are counted; no runs gives the empty list; the order matches the text output.
- The text output of `list` for the same fixtures is byte for byte what it was before the change.
- `start --json`: success gives the object and no other standard output; a failing start (existing branch, spec outside the repo, a brief that fails the scope gate) gives an empty standard output, the message on standard error and a non-zero exit.
- The text output of `start` is unchanged.
- The output of both commands parses as JSON and has `schemaVersion` 1.
- `--json --pretty` on both commands: the output spans several lines and parses to the same value as the compact output for the same fixtures.
- `--pretty` without `--json` on both commands: an error on standard error, a non-zero exit, and for `start` no worktree, branch or run record created.

## Left to the builder

- The name of the shared per-run view and where it lives.
- Whether the contract doc is a new file or a section of an existing one.
- How `reason` is taken from the code that `wait` uses for its `reason:` line, without running the waiting logic.
