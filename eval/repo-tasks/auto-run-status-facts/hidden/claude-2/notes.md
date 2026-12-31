# Notes, second round

## Running the suite

- `node run-checks.mjs --cli <…>/packages/cli/dist/bin/whisper.js`; the other options are as in the brief. It runs on its own;
  `lib.mjs` is the first round's helper file with small changes.
- Needs Node 22, `git`, `bash` and `/bin/sh`. `better-sqlite3` is resolved from the build under test, and one check runs the
  skill's `task-brief` beside it. Any git version will do.
- Linux is the reference. Elsewhere `list-subagent-scale` is skipped. Nothing was run on macOS.
- No agent, broker or run host is started. The only long-running processes are `wait` calls and `sleep`, all direct children,
  killed by handle. Everything written is inside a folder made with `mkdtemp`.
- The database is made once by the build under test and copied, so added columns are fine; an added *required* column would
  give ERROR.
- ERROR means that the fixture did not come out as meant, or that `log`, `park` or another existing command failed. A build
  that breaks those shows as ERROR and is worth a look.
- About 15 to 20 s on 4 cores for a build that has the feature (measured with a stand-in), about 50 s for one that has not (waits are given 20 s to show up).
- Every check can fail on the base build, and does.

## Ambiguities in the spec, and what I did

| Point | Effect |
|-------|--------|
| Text `list --live` without `--since`: "Text output defaults to `--since 7d`" and "must pass both tests" hide an old finished run whose worktree exists; AC30 says "whatever its age", and AC32 speaks of "no flags". | Not tested. This is the contradiction most worth settling. |
| Whether `list` may use the copies in the run folder for `lastEntryAt` of a live run whose originals are gone (parked for a month). Only `show` is told to. The newest handback alone would then look like the newest activity. | Not tested, also not as "`run.lastEntryAt` equals the newest `agents[].lastEntryAt`". |
| The first restart dies between its own halt and the resume. | Tested; see the doubt in `checks.md`. |
| `wait` cannot write its record. | Tested. The sentence "Nothing else about `wait` changes: its polling, outcomes, exit codes and text are the same" decides; AC11 alone covers only cases of existing tests. |
| "Gone" originals against originals that are no longer the run's. | Tested against `auto-run log`. |
| A subagent file's modification time against the newest time in its records. | They agree in every fixture. |
| `worktreePresent` of an older run whose path a newer run of the same name uses now. | Not tested: the directory does exist. |
| `quiet` of a live run whose workflow has no row. | Not tested, as in round one. |
| A missing database *file*: no rows, as the base readers treat it, or a database error that is not a busy one? | The check uses an existing, empty database. |

## Rejected cases

- A workflow halted by its status alone with a handoff still open: `turn` would be open by the letter, but the base halts that
  way only when no handoff exists.
- A waiter whose parent never collects it (a zombie): the spec ties liveness to `isHostAlive`, which counts it as alive.
- Transcripts with more than about 120,000 entries: the base `log` loses them itself, so there is no reference.
- A database locked for a moment and then free: how long a build waits before it gives up is not fixed.
- `sessionLog` with a relative `AI_WHISPER_STATE_ROOT`: clear by the letter ("absolute path"), but nobody runs whisper so.
- Another workflow started by hand in the run's collab: which facts then belong to the run is not clear for the transcripts.
- Codex subagents as activity, nested subagents, sidechain records in a main transcript: no solid evidence, or left to the
  builder.
- Titles of ledgers with notes or quotes around the plan path: the skill's scripts accept them, but the spec does not say so.
- A cursor of one turn used with another turn; the id of an `ai-whisper` item whose first entry changes; whether a run that was
  paused for hours is quiet right after it goes on: open, or an answer nobody would call a user's expectation.
- Runs removed while `list` is reading, and half-written waiter records seen by another starting wait: only a race could show
  them. `waiters-start-together` gives the second one a chance to appear.
- An origin that is too long on `park`, `resume` and `restart`: the same rule as on `start` and `wait` in round one.

## Validation

- Base build: 20 FAIL, no ERROR (`base-results.json`). Each reason names a missing field or command.
- A throwaway stand-in, written from the spec outside `repo` and since deleted, passes all 20: also as an ordinary user
  (uid 65534) and with eight busy loops beside it on 4 cores (20 s). It shows that the checks can pass together, not that
  every sound build passes.
- 21 single defects were put into the stand-in, one at a time; each was caught, and every check caught at least one. 19 failed
  exactly one check. A waiter list kept in one file that every wait rewrites failed three (`waiters-start-together`,
  `wait-disk-full`, `remove-under-wait`), and rewriting such a file only at the end failed the last two: a build made that way
  has three real faults, but one design behind them.
- After these runs three checks were narrowed (one run left out of `turn-while-stuck`, one step out of
  `show-workflow-row-gone`, one assertion out of `remove-under-wait`). The stand-in and the base were run again, the defects
  were not.
