# Notes

## Running the suite

- Needs Node 22, `git` and `bash` on PATH (or `--git-dir`), and a build made in place: `better-sqlite3` is resolved from
  the build under test, and one check runs `packages/cli/skills/ai-whisper-plan-execution/scripts/task-brief` beside it.
- Linux is the reference. Elsewhere `supervisor-record-not-proof` is skipped, `list-scale` measures time only, and
  processes that a real `start` or `restart` leaves behind are not swept (they are found through `/proc`).
- Nothing outside a folder made with `mkdtemp` is written; `HOME`, `TMPDIR` and the state root point into it. Variables of
  the calling shell are not passed on. No agent CLI is needed and none is started. No permission bits are used, so root
  and an ordinary user see the same.
- Two checks start real runs (`started-by-origin`, `agent-env-no-origin`) and one restarts one (`history-origin`). They
  use the variables the base code reads for this: `AI_WHISPER_CLAUDE_CMD`, `AI_WHISPER_CODEX_CMD`,
  `AUTO_RUN_TRUST_CLAUDE_JSON`, `AUTO_RUN_TRUST_CODEX_TOML`.
- The state database is created once by the build under test (`whisper workflow stats`) and copied for each check, so a
  build that adds columns still works. A build that adds a *required* column to the tables below makes checks ERROR:
  `collab`, `workflows`, `workflow_phases`, `relay_chains`, `relay_handoff`, `workflow_event_outbox`, `broker_daemon`.
- ERROR means the fixture did not come out as meant, or an existing command (`log`, `park`, `resume`, `restart`, `start`)
  failed. A build that breaks one of those commands therefore shows as ERROR, and is worth a look.
- Exit status: 0 all passed, 1 otherwise, 2 for wrong arguments or when no database could be made.
- Every check can fail on the base build, and does.

## Ambiguities in the spec

| Point | What I did |
|-------|------------|
| End time of a canceled run that never had a workflow: the rule names "its workflow's last update". | `since-end-time` expects the last event to be used. |
| "`history` lists every halt that `auto-run log` shows" against "one item per halt": `log` prints a permission halt twice, once from the run's event and once from the lifecycle. | One item is expected. A build that lists it twice fails `history-halts`. |
| Whether a turn's "own handoff entry" is the request block only, or also the event line `handoff a → b` at the same instant. | Not checked. Verdicts and phase starts at that instant must be outside the turn. |
| Whether ids of `ai-whisper` items must be stable. | Expected; they are opened with the same `--turn`. |
| `lastEntryAt` when the newest entry lies behind more data than a build wants to read. | The value is expected behind 3 MB. |
| `quiet` for a live run with no workflow yet: "`false` otherwise for a live run whose workflow could be read", and "tell busy from no such row". `null` and `false` both fit. | Not checked. |
| `quiet` and `lastEntryAt` when an agent's transcripts cannot be found at all: is a silent run quiet, or unknown? | Not checked. |
| Several ledgers: the *folder* modified last, while an append changes only the file's time. | Both times agree in the fixture. |
| Does a cursor of another turn of the same run count as "a cursor this run did not produce"? | Not checked; only a cursor of another run is. |
| Does an explicit `--since 7d` in text print the line about hidden runs? "When that default hides runs" suggests not. | Not checked. |
| `run` in `show` with a busy database: `phase` is named, the other facts follow the `list` rule. | Only `run.phase` is checked there; `list-busy` has the rest. |
| `alive` may "also consult the collab's bindings". | The fixtures have no binding rows; see `checks.md`. |
| The acceptance criteria have no number 27 or 35. | Nothing depends on it. |

## Rejected cases

- Codex subagents as activity: "which providers have them" is the builder's choice. Only that their text is never listed is checked.
- The text output of `list` and `show`, beyond the filter's last line and which runs appear: "not a contract".
- The exact cut mark, and what happens to a surrogate pair at the cut.
- `auto-run remove` with waiter records (AC25): the base command deletes the whole folder already, so it could hardly fail.
- Documentation and changelog (AC26), leftover test files (AC28): not visible from outside the program.
- The 2-second limit as such: it would fail on a busy machine. See `list-scale`.
- Unreadable files by permission: root ignores them. A folder in the ledger's place is used instead.
- That a ledger title with a note or backticks around the plan path still works: the base skill writes neither.
- A waiter whose start time cannot be read: it cannot be brought about from outside without knowing the record's form.

## Validation

- Base build: 40 FAIL, no ERROR, no PASS, about 30 s on 4 cores. Each reason names a missing field, flag or command.
- A throwaway implementation of my own, written from the spec outside `repo` and since deleted, passes all 40 in about
  40 s. It shows that the checks can pass together, not that every sound build passes.
- 37 single defects put into that implementation, one at a time: 36 were caught, 33 of them by exactly one check.
  A plan path resolved against the current folder fails four. Transcript modification time taken as activity failed three
  and `quiet: false` on a busy database failed two; `list-scale` and `show-busy` were narrowed after that, and those two
  defects were not run again. The one not caught ends a failed
  handoff at its phase run's end instead of its own `resolved_at`: the base code writes both with the same time, so the
  two give the same output on real data.
- It also passed as an ordinary user (uid 65534), and with six busy loops beside it on 4 cores (75 s).
- What the validation does not show: nothing was run on macOS.
